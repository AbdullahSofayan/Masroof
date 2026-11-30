"""Tests for GET /dashboard/finance/summary and its month helpers.

Run from the api folder:  python -m pytest tests/test_finance_summary.py
Uses an in-memory SQLite database by default. To run against MySQL/MariaDB instead, set
MASROOF_TEST_DB_URL, e.g. mysql+pymysql://user:pass@localhost:3306/masroof_test (its tables are dropped after).
"""
import os
from datetime import date
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import app.models  # noqa: F401  (registers every table)
from app.core.dependencies import get_current_user
from app.db.session import Base, get_db
from app.models.budget import Budget
from app.models.category import Category
from app.models.department import Department
from app.models.enums import ExpenseStatus, UserRole
from app.models.expense import Expense
from app.models.user import User
from app.routes import finance
from app.services.finance_service import last_months, month_range

APPROVED, PENDING, REJECTED = ExpenseStatus.APPROVED, ExpenseStatus.PENDING, ExpenseStatus.REJECTED


def test_last_months_crosses_the_year():
    assert last_months(2026, 2, 6) == [(2025, 9), (2025, 10), (2025, 11), (2025, 12), (2026, 1), (2026, 2)]
    assert last_months(2026, 11, 1) == [(2026, 11)]


def test_month_range_december():
    assert month_range(2026, 12) == (date(2026, 12, 1), date(2027, 1, 1))
    assert month_range(2026, 2) == (date(2026, 2, 1), date(2026, 3, 1))


@pytest.fixture()
def client():
    url = os.environ.get("MASROOF_TEST_DB_URL")
    if url:
        engine = create_engine(url)
    else:
        engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, expire_on_commit=False)

    with Session() as db:
        it = Department(id=1, name="IT")
        sales = Department(id=2, name="Sales")
        empty = Department(id=3, name="Legal")  # no expenses at all
        db.add_all([it, sales, empty])
        travel = Category(id=1, name="Travel")
        food = Category(id=2, name="Food")
        db.add_all([travel, food])
        db.flush()
        people = {
            "sara": User(id=1, username="sara", email="s@x.sa", full_name="Sara", password_hash="x",
                         role=UserRole.EMPLOYEE, department_id=1),
            "omar": User(id=2, username="omar", email="o@x.sa", full_name="Omar", password_hash="x",
                         role=UserRole.EMPLOYEE, department_id=2),
            "nawaf": User(id=3, username="nawaf", email="n@x.sa", full_name="Nawaf", password_hash="x",
                          role=UserRole.FINANCE_ADMIN),
            "ali": User(id=4, username="ali", email="a@x.sa", full_name="Ali", password_hash="x",
                        role=UserRole.EMPLOYEE, department_id=1),
        }
        db.add_all(people.values())
        db.flush()

        def spend(user, department, category, amount, day, state):
            db.add(Expense(requester_id=user, department_id=department, category_id=category,
                           amount=Decimal(amount), description="t", expense_date=day, status=state, warnings=[]))

        # November 2026 (the month we ask for)
        spend(1, 1, 1, "1000.00", date(2026, 11, 3), APPROVED)
        spend(1, 1, 2, "200.50", date(2026, 11, 30), APPROVED)
        spend(2, 2, 2, "300.00", date(2026, 11, 15), APPROVED)
        spend(2, 2, 1, "450.00", date(2026, 11, 16), PENDING)
        spend(4, 1, 1, "999.00", date(2026, 11, 1), REJECTED)
        # Earlier months
        spend(2, 2, 1, "5000.00", date(2026, 6, 10), APPROVED)   # oldest month in the 6-month window
        spend(1, 1, 1, "700.00", date(2026, 9, 1), APPROVED)
        spend(4, 1, 2, "80.00", date(2026, 9, 2), PENDING)
        spend(4, 1, 1, "40.00", date(2026, 5, 31), APPROVED)     # outside the window, still all-time
        # Later month: never in November or the window
        spend(1, 1, 1, "10.00", date(2026, 12, 1), APPROVED)
        db.add_all([
            Budget(department_id=1, year=2026, month=11, amount=Decimal("5000.00")),
            Budget(department_id=2, year=2026, month=11, amount=Decimal("2500.00")),
            Budget(department_id=1, year=2026, month=10, amount=Decimal("9999.00")),
        ])
        db.commit()

    app = FastAPI()
    app.include_router(finance.router)
    role = {"value": UserRole.FINANCE_ADMIN}

    def override_db():
        with Session() as db:
            yield db

    def override_user():
        return User(id=99, username="tester", email="t@x.sa", full_name="T", password_hash="x", role=role["value"])

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_user
    with TestClient(app) as test_client:
        test_client.role = role
        yield test_client
    if url:  # USERS and DEPARTMENT point at each other, so switch FK checks off to drop them
        with engine.begin() as connection:
            connection.exec_driver_sql("SET FOREIGN_KEY_CHECKS=0")
            for table in reversed(Base.metadata.sorted_tables):
                connection.exec_driver_sql(f"DROP TABLE IF EXISTS `{table.name}`")
            connection.exec_driver_sql("SET FOREIGN_KEY_CHECKS=1")
    engine.dispose()


def money(value):
    return Decimal(str(value))


def test_summary_totals(client):
    response = client.get("/dashboard/finance/summary?year=2026&month=11")
    assert response.status_code == 200, response.text
    data = response.json()

    assert (data["year"], data["month"]) == (2026, 11)
    month = data["this_month"]
    assert month["approved"]["count"] == 3 and money(month["approved"]["total"]) == Decimal("1500.50")
    assert month["pending"]["count"] == 1 and money(month["pending"]["total"]) == Decimal("450.00")
    assert month["rejected"]["count"] == 1 and money(month["rejected"]["total"]) == Decimal("999.00")
    assert money(data["spent_this_month"]) == Decimal("1500.50")
    assert money(data["total_budget"]) == Decimal("7500.00")  # October's budget is not counted

    every = data["all_time"]
    assert every["approved"]["count"] == 7 and money(every["approved"]["total"]) == Decimal("7250.50")
    assert every["pending"]["count"] == 2 and money(every["pending"]["total"]) == Decimal("530.00")
    assert every["rejected"]["count"] == 1

    assert [(row["department_name"], money(row["total"])) for row in data["by_department"]] == [
        ("Sales", Decimal("5300.00")),
        ("IT", Decimal("1950.50")),
    ]
    assert [(row["category_name"], money(row["total"])) for row in data["by_category"]] == [
        ("Travel", Decimal("1000.00")),
        ("Food", Decimal("500.50")),
    ]
    assert [(row["year"], row["month"], money(row["total"])) for row in data["monthly"]] == [
        (2026, 6, Decimal("5000.00")),
        (2026, 7, Decimal("0")),
        (2026, 8, Decimal("0")),
        (2026, 9, Decimal("700.00")),
        (2026, 10, Decimal("0")),
        (2026, 11, Decimal("1500.50")),
    ]
    assert [(row["full_name"], money(row["total"])) for row in data["top_employees"]] == [
        ("Omar", Decimal("5300.00")),
        ("Sara", Decimal("1910.50")),
        ("Ali", Decimal("40.00")),
    ]


def test_empty_month_returns_zeros(client):
    data = client.get("/dashboard/finance/summary?year=2025&month=1").json()
    assert data["this_month"]["approved"]["count"] == 0
    assert money(data["this_month"]["approved"]["total"]) == 0
    assert data["by_category"] == []
    assert len(data["monthly"]) == 6 and all(money(row["total"]) == 0 for row in data["monthly"])
    assert money(data["total_budget"]) == 0


def test_defaults_to_this_month(client):
    data = client.get("/dashboard/finance/summary").json()
    assert (data["year"], data["month"]) == (date.today().year, date.today().month)


def test_only_finance_admin(client):
    client.role["value"] = UserRole.MANAGER
    assert client.get("/dashboard/finance/summary").status_code == 403


def test_rejects_bad_month(client):
    assert client.get("/dashboard/finance/summary?month=13").status_code == 422
