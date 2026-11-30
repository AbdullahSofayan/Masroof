"""Finance API: departments, category spending limits, monthly budgets, the AI summary, and the forecast.

Only finance admins can create or change departments, budgets, and limits.
"""
from datetime import date, timedelta
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import extract, func, select
from sqlalchemy.orm import Session

from app.core.dependencies import get_current_user, require_roles
from app.db.session import get_db
from app.models.budget import Budget
from app.models.category import Category
from app.models.department import Department
from app.models.enums import ExpenseStatus, UserRole
from app.models.expense import Expense
from app.models.expense_limit import ExpenseLimit
from app.models.user import User
from app.schemas.finance import (
    AllForecastRead,
    AnomalySummary,
    BudgetCreate,
    BudgetRead,
    BudgetUpdate,
    BudgetUsageRead,
    DepartmentCreate,
    DepartmentRead,
    DepartmentUpdate,
    ExpenseLimitCreate,
    ExpenseLimitRead,
    ExpenseLimitUpdate,
    ForecastRead,
)
from app.services.finance_service import budget_usage, completed_weeks, week_start, weekly_totals
from app.services.forecast_model import MODEL_NAME, ForecastUnavailable, get_predictor

router = APIRouter(tags=["Finance"])
_finance = require_roles(UserRole.FINANCE_ADMIN)

HISTORY_WEEKS = 8
MODEL_INPUT_WEEKS = 4
FORECAST_WEEKS = 4


class NotEnoughHistory(Exception):
    """The department has fewer than 4 completed weeks of approved spending."""


def approved_spent(db: Session, department_id: int, year: int, month: int) -> Decimal:
    """Total of approved expenses for one department in one month."""
    total = db.scalar(
        select(func.coalesce(func.sum(Expense.amount), 0)).where(
            Expense.department_id == department_id,
            Expense.status == ExpenseStatus.APPROVED,
            extract("year", Expense.expense_date) == year,
            extract("month", Expense.expense_date) == month,
        )
    )
    return Decimal(total)


def check_department_name(db: Session, name: str, department_id: int | None = None) -> None:
    """Stop with 409 if another department already uses this name."""
    query = select(Department).where(Department.name == name)
    if department_id is not None:
        query = query.where(Department.id != department_id)
    if db.scalar(query):
        raise HTTPException(status_code=409, detail="A department with this name already exists")


def check_manager(db: Session, manager_id: int, department_id: int | None = None) -> None:
    """Stop if the user is missing, is not a manager, or already manages another department."""
    user = db.get(User, manager_id)
    if user is None:
        raise HTTPException(status_code=404, detail="Manager user not found")
    if user.role != UserRole.MANAGER:
        raise HTTPException(status_code=400, detail="This user does not have the manager role")
    query = select(Department).where(Department.manager_id == manager_id)
    if department_id is not None:
        query = query.where(Department.id != department_id)
    if db.scalar(query):
        raise HTTPException(status_code=409, detail="This manager already manages another department")


def build_forecast(db: Session, department_id: int, predict, today: date) -> dict:
    """Weekly history and the 4-week prediction for one department.

    Raises NotEnoughHistory, or ValueError when the model rejects the department.
    """
    weeks = completed_weeks(today, HISTORY_WEEKS)
    this_week = week_start(today)
    model_weeks = weeks[-MODEL_INPUT_WEEKS:]

    first_day = db.scalar(
        select(func.min(Expense.expense_date)).where(
            Expense.department_id == department_id,
            Expense.status == ExpenseStatus.APPROVED,
        )
    )
    if first_day is None or week_start(first_day) > model_weeks[0]:
        raise NotEnoughHistory("Not enough history: the forecast needs 4 completed weeks of approved spending")
    history_start = week_start(first_day)

    rows = db.execute(
        select(Expense.expense_date, Expense.amount).where(
            Expense.department_id == department_id,
            Expense.status == ExpenseStatus.APPROVED,
            Expense.expense_date >= weeks[0],
            Expense.expense_date < this_week,
        )
    ).all()
    totals = weekly_totals([(row.expense_date, row.amount) for row in rows], weeks)

    predictions = predict(department_id, [float(total) for total in totals[-MODEL_INPUT_WEEKS:]])
    upcoming = [this_week + timedelta(weeks=n) for n in range(FORECAST_WEEKS)]
    return {
        "department_id": department_id,
        "model": MODEL_NAME,
        "generated_for_week": this_week,
        "history": [
            {"week_start": start, "actual": total if start >= history_start else None}
            for start, total in zip(weeks, totals)
        ],
        "weeks": [
            {"week_start": start, "predicted": Decimal(str(value))}
            for start, value in zip(upcoming, predictions)
        ],
        "baseline_last_week": totals[-1],
    }


def load_predictor():
    """The forecasting model, or 503 when it is not installed on this server."""
    try:
        return get_predictor()
    except ForecastUnavailable as error:
        raise HTTPException(status_code=503, detail=str(error)) from error


# ---------- Departments ----------
@router.get("/departments", response_model=list[DepartmentRead])
def list_departments(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return list(db.scalars(select(Department).order_by(Department.name)).all())


@router.post("/departments", response_model=DepartmentRead, status_code=status.HTTP_201_CREATED)
def create_department(payload: DepartmentCreate, db: Session = Depends(get_db), _: User = Depends(_finance)):
    check_department_name(db, payload.name)
    if payload.manager_id is not None:
        check_manager(db, payload.manager_id)
    department = Department(name=payload.name, manager_id=payload.manager_id)
    db.add(department)
    db.commit()
    db.refresh(department)
    return department


@router.patch("/departments/{department_id}", response_model=DepartmentRead)
def update_department(
    department_id: int, payload: DepartmentUpdate, db: Session = Depends(get_db), _: User = Depends(_finance)
):
    department = db.get(Department, department_id)
    if department is None:
        raise HTTPException(status_code=404, detail="Department not found")
    changes = payload.model_dump(exclude_unset=True)
    if changes.get("name") is not None:
        check_department_name(db, changes["name"], department_id)
        department.name = changes["name"]
    if "manager_id" in changes:
        if changes["manager_id"] is not None:
            check_manager(db, changes["manager_id"], department_id)
        department.manager_id = changes["manager_id"]
    db.commit()
    db.refresh(department)
    return department


# ---------- Monthly budgets ----------
@router.get("/budgets", response_model=list[BudgetRead])
def list_budgets(
    year: int | None = Query(None, ge=2000, le=2100),
    month: int | None = Query(None, ge=1, le=12),
    db: Session = Depends(get_db),
    _: User = Depends(_finance),
):
    query = select(Budget).order_by(Budget.year, Budget.month, Budget.department_id)
    if year is not None:
        query = query.where(Budget.year == year)
    if month is not None:
        query = query.where(Budget.month == month)
    return list(db.scalars(query).all())


@router.post("/budgets", response_model=BudgetRead, status_code=status.HTTP_201_CREATED)
def create_budget(payload: BudgetCreate, db: Session = Depends(get_db), _: User = Depends(_finance)):
    if db.get(Department, payload.department_id) is None:
        raise HTTPException(status_code=404, detail="Department not found")
    duplicate = db.scalar(
        select(Budget).where(
            Budget.department_id == payload.department_id,
            Budget.year == payload.year,
            Budget.month == payload.month,
        )
    )
    if duplicate:
        raise HTTPException(status_code=409, detail="This department already has a budget for that month")
    budget = Budget(**payload.model_dump())
    db.add(budget)
    db.commit()
    db.refresh(budget)
    return budget


@router.patch("/budgets/{budget_id}", response_model=BudgetRead)
def update_budget(
    budget_id: int, payload: BudgetUpdate, db: Session = Depends(get_db), _: User = Depends(_finance)
):
    budget = db.get(Budget, budget_id)
    if budget is None:
        raise HTTPException(status_code=404, detail="Budget not found")
    budget.amount = payload.amount
    db.commit()
    db.refresh(budget)
    return budget


@router.delete("/budgets/{budget_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_budget(budget_id: int, db: Session = Depends(get_db), _: User = Depends(_finance)):
    budget = db.get(Budget, budget_id)
    if budget is None:
        raise HTTPException(status_code=404, detail="Budget not found")
    db.delete(budget)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/budgets/{budget_id}/usage", response_model=BudgetUsageRead)
def get_budget_usage(budget_id: int, db: Session = Depends(get_db), _: User = Depends(_finance)):
    budget = db.get(Budget, budget_id)
    if budget is None:
        raise HTTPException(status_code=404, detail="Budget not found")
    spent = approved_spent(db, budget.department_id, budget.year, budget.month)
    return budget_usage(spent, budget.amount)


# ---------- Category spending limits ----------
@router.get("/expense-limits", response_model=list[ExpenseLimitRead])
def list_expense_limits(db: Session = Depends(get_db), _: User = Depends(get_current_user)):
    return list(db.scalars(select(ExpenseLimit).order_by(ExpenseLimit.category_id)).all())


@router.post("/expense-limits", response_model=ExpenseLimitRead, status_code=status.HTTP_201_CREATED)
def create_expense_limit(
    payload: ExpenseLimitCreate, db: Session = Depends(get_db), _: User = Depends(_finance)
):
    if db.get(Category, payload.category_id) is None:
        raise HTTPException(status_code=404, detail="Category not found")
    duplicate = db.scalar(select(ExpenseLimit).where(ExpenseLimit.category_id == payload.category_id))
    if duplicate:
        raise HTTPException(status_code=409, detail="This category already has a limit. Edit it instead")
    limit = ExpenseLimit(**payload.model_dump())
    db.add(limit)
    db.commit()
    db.refresh(limit)
    return limit


@router.patch("/expense-limits/{limit_id}", response_model=ExpenseLimitRead)
def update_expense_limit(
    limit_id: int, payload: ExpenseLimitUpdate, db: Session = Depends(get_db), _: User = Depends(_finance)
):
    limit = db.get(ExpenseLimit, limit_id)
    if limit is None:
        raise HTTPException(status_code=404, detail="Expense limit not found")
    limit.max_amount = payload.max_amount
    db.commit()
    db.refresh(limit)
    return limit


@router.delete("/expense-limits/{limit_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_expense_limit(limit_id: int, db: Session = Depends(get_db), _: User = Depends(_finance)):
    limit = db.get(ExpenseLimit, limit_id)
    if limit is None:
        raise HTTPException(status_code=404, detail="Expense limit not found")
    db.delete(limit)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------- Finance dashboard: unusual requests (ML contract C9) ----------
@router.get("/dashboard/finance/anomalies", response_model=AnomalySummary)
def anomaly_summary(
    year: int | None = Query(None, ge=2000, le=2100),
    month: int | None = Query(None, ge=1, le=12),
    db: Session = Depends(get_db),
    _: User = Depends(_finance),
):
    """How many requests the AI marked high / medium / low in one month (this month by default)."""
    today = date.today()
    year = year or today.year
    month = month or today.month
    expenses = db.scalars(
        select(Expense).where(
            extract("year", Expense.expense_date) == year,
            extract("month", Expense.expense_date) == month,
        )
    ).all()

    counts = {"high": 0, "medium": 0, "low": 0, "not_scored": 0}
    departments = {}
    reasons = {}
    for expense in expenses:
        level = getattr(expense.risk_level, "value", expense.risk_level)
        if level is None:
            counts["not_scored"] += 1
            continue
        level = level.lower()
        counts[level] += 1

        row = departments.setdefault(
            expense.department_id,
            {
                "department_id": expense.department_id,
                "department_name": expense.department.name if expense.department else "Unassigned",
                "flagged": 0,
                "total": 0,
            },
        )
        row["total"] += 1
        if level in ("medium", "high"):
            row["flagged"] += 1
            for reason in expense.risk_justification or []:
                item = reasons.setdefault(reason["code"], {**reason, "count": 0})
                item["count"] += 1

    by_department = []
    for row in departments.values():
        row["flagged_percent"] = round(row["flagged"] / row["total"] * 100, 1)
        by_department.append(row)
    by_department.sort(key=lambda row: row["flagged_percent"], reverse=True)
    top_reasons = sorted(reasons.values(), key=lambda item: item["count"], reverse=True)[:5]
    return {"counts": counts, "by_department": by_department, "top_reasons": top_reasons}


# ---------- Spending forecast ----------
@router.get("/forecast", response_model=ForecastRead)
def department_forecast(
    department_id: int = Query(..., description="Department to forecast."),
    db: Session = Depends(get_db),
    _: User = Depends(_finance),
):
    """Predict a department's spending for the next 4 weeks from its approved weekly spending."""
    if db.get(Department, department_id) is None:
        raise HTTPException(status_code=404, detail="Department not found")
    predict = load_predictor()
    try:
        return build_forecast(db, department_id, predict, date.today())
    except NotEnoughHistory as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except FileNotFoundError as error:
        raise HTTPException(status_code=503, detail="The forecasting model file is missing on the server.") from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@router.get("/forecast/all", response_model=AllForecastRead)
def all_departments_forecast(db: Session = Depends(get_db), _: User = Depends(_finance)):
    """Predict the next 4 weeks for every department, plus the whole company week by week."""
    predict = load_predictor()
    today = date.today()
    this_week = week_start(today)
    upcoming = [this_week + timedelta(weeks=n) for n in range(FORECAST_WEEKS)]
    company = [Decimal("0")] * FORECAST_WEEKS
    departments = []
    skipped = []

    for department in db.scalars(select(Department).order_by(Department.id)).all():
        try:
            result = build_forecast(db, department.id, predict, today)
        except FileNotFoundError as error:
            raise HTTPException(status_code=503, detail="The forecasting model file is missing on the server.") from error
        except (NotEnoughHistory, ValueError) as error:
            skipped.append({"department_id": department.id, "department_name": department.name, "reason": str(error)})
            continue
        weeks = result["weeks"]
        for n, week in enumerate(weeks):
            company[n] += week["predicted"]
        departments.append(
            {
                "department_id": department.id,
                "department_name": department.name,
                "weeks": weeks,
                "total_predicted": sum((week["predicted"] for week in weeks), Decimal("0")),
            }
        )

    departments.sort(key=lambda row: row["total_predicted"], reverse=True)
    return {
        "model": MODEL_NAME,
        "generated_for_week": this_week,
        "departments": departments,
        "company_weeks": [{"week_start": start, "predicted": total} for start, total in zip(upcoming, company)],
        "skipped": skipped,
    }

# ---------- Finance dashboard: company overview totals ----------
# The Overview page used to add these up in the browser from the first page of /expenses (100 rows),
# so with the full seed (~106k expenses) its totals were wrong. The database does the sums here instead.
from app.schemas.finance import FinanceSummary  # noqa: E402
from app.services.finance_service import last_months, month_range  # noqa: E402

TOP_EMPLOYEES = 5
SUMMARY_MONTHS = 6


def status_totals(db: Session, *filters) -> dict:
    """Count and amount per status (approved / pending / rejected) for the expenses matching filters."""
    rows = db.execute(
        select(Expense.status, func.count(Expense.id), func.coalesce(func.sum(Expense.amount), 0))
        .where(*filters)
        .group_by(Expense.status)
    ).all()
    totals = {state: {"count": 0, "total": Decimal("0")} for state in ("approved", "pending", "rejected")}
    for state, count, total in rows:
        key = getattr(state, "value", state).lower()
        if key in totals:
            totals[key] = {"count": count, "total": Decimal(total)}
    return totals


@router.get("/dashboard/finance/summary", response_model=FinanceSummary)
def finance_summary(
    year: int | None = Query(None, ge=2000, le=2100),
    month: int | None = Query(None, ge=1, le=12),
    db: Session = Depends(get_db),
    _: User = Depends(_finance),
):
    """Company totals for the finance Overview, for one month (this month by default)."""
    today = date.today()
    year = year or today.year
    month = month or today.month
    month_start, month_end = month_range(year, month)
    in_month = (Expense.expense_date >= month_start, Expense.expense_date < month_end)
    approved = Expense.status == ExpenseStatus.APPROVED

    this_month = status_totals(db, *in_month)
    total_budget = db.scalar(
        select(func.coalesce(func.sum(Budget.amount), 0)).where(Budget.year == year, Budget.month == month)
    )

    by_department = db.execute(
        select(Department.id, Department.name, func.sum(Expense.amount).label("total"))
        .join(Expense, Expense.department_id == Department.id)
        .where(approved)
        .group_by(Department.id, Department.name)
        .order_by(func.sum(Expense.amount).desc())
    ).all()

    by_category = db.execute(
        select(Category.id, Category.name, func.sum(Expense.amount).label("total"))
        .join(Expense, Expense.category_id == Category.id)
        .where(approved, *in_month)
        .group_by(Category.id, Category.name)
        .order_by(func.sum(Expense.amount).desc())
    ).all()

    months = last_months(year, month, SUMMARY_MONTHS)
    first_month = month_range(*months[0])[0]
    month_year = extract("year", Expense.expense_date)
    month_number = extract("month", Expense.expense_date)
    monthly_rows = db.execute(
        select(month_year, month_number, func.sum(Expense.amount))
        .where(approved, Expense.expense_date >= first_month, Expense.expense_date < month_end)
        .group_by(month_year, month_number)
    ).all()
    monthly_totals = {(int(y), int(m)): Decimal(total) for y, m, total in monthly_rows}

    top_employees = db.execute(
        select(User.id, User.full_name, func.sum(Expense.amount).label("total"))
        .join(Expense, Expense.requester_id == User.id)
        .where(approved)
        .group_by(User.id, User.full_name)
        .order_by(func.sum(Expense.amount).desc())
        .limit(TOP_EMPLOYEES)
    ).all()

    return {
        "year": year,
        "month": month,
        "all_time": status_totals(db),
        "this_month": this_month,
        "total_budget": Decimal(total_budget),
        "spent_this_month": this_month["approved"]["total"],
        "by_department": [
            {"department_id": row.id, "department_name": row.name, "total": Decimal(row.total)} for row in by_department
        ],
        "by_category": [
            {"category_id": row.id, "category_name": row.name, "total": Decimal(row.total)} for row in by_category
        ],
        "monthly": [
            {"year": y, "month": m, "total": monthly_totals.get((y, m), Decimal("0"))} for y, m in months
        ],
        "top_employees": [
            {"user_id": row.id, "full_name": row.full_name, "total": Decimal(row.total)} for row in top_employees
        ],
    }
