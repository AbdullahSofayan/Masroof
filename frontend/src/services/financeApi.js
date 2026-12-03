import { STATUS } from "../utils/constants";
import { today } from "../utils/formatters";
import { ApiError, request } from "./api";

export const RISK_LEVELS = ["high", "medium", "low"];

const money = (value) => Math.round((Number(value) || 0) * 100) / 100;
const currentPeriod = () => {
  const [year, month] = today().split("-").map(Number);
  return { year, month };
};

export function effectiveStatus(status) {
  const value = String(status || "").toLowerCase();
  return Object.values(STATUS).includes(value) ? value : STATUS.PENDING;
}

export function aiView(expense) {
  if (!expense) return null;
  if (expense.ai !== undefined) return expense.ai;

  if (expense.risk_level !== undefined) {
    const level =
      typeof expense.risk_level === "string"
        ? expense.risk_level.toLowerCase()
        : expense.risk_level;
    return RISK_LEVELS.includes(level)
      ? {
          risk_level: level,
          reasons: Array.isArray(expense.risk_justification)
            ? expense.risk_justification
            : [],
        }
      : null;
  }

  const level = expense.ai_analysis?.risk_level?.toLowerCase();
  return RISK_LEVELS.includes(level)
    ? {
        risk_level: level,
        reasons: Array.isArray(expense.ai_analysis.reasons)
          ? expense.ai_analysis.reasons
          : [],
      }
    : null;
}

export function normalizeExpense(expense, departments = []) {
  const departmentId = expense.department?.id ?? expense.department_id ?? null;
  const category =
    typeof expense.category === "string"
      ? { id: expense.category_id ?? null, name: expense.category }
      : expense.category;
  return {
    ...expense,
    id: expense.id ?? expense.expense_id,
    category,
    department: expense.department || {
      id: departmentId,
      name:
        departments.find((entry) => entry.id === departmentId)?.name ||
        (departmentId ? `Department ${departmentId}` : "Unassigned"),
    },
    requester: expense.requester || {
      id: expense.requester_id ?? null,
      full_name: "—",
    },
    amount: String(expense.amount),
    status: effectiveStatus(expense.status),
    ai: aiView(expense),
    warnings: Array.isArray(expense.warnings) ? expense.warnings : [],
  };
}

export function normalizeAllForecast(data) {
  const weeks = (data?.company_weeks || []).map((week) => ({
    week_start: week.week_start,
    predicted: money(week.predicted).toFixed(2),
  }));
  return {
    department_id: null,
    model: data?.model || "linear_regression",
    generated_for_week:
      data?.generated_for_week || weeks[0]?.week_start || null,
    history: [],
    weeks,
    departments: (data?.departments || []).map((row) => ({
      department_id: row.department_id,
      department_name: row.department_name,
      total_predicted: money(row.total_predicted).toFixed(2),
      weeks: row.weeks || [],
    })),
    skipped: data?.skipped || [],
  };
}

export function budgetUsage(spent, budget) {
  const amount = money(budget);
  const used = money(spent);
  return {
    budget: amount.toFixed(2),
    spent: used.toFixed(2),
    remaining: money(amount - used).toFixed(2),
    percent: amount === 0 ? 0 : Math.round((used / amount) * 1000) / 10,
  };
}

function validateAmount(value, message, { allowZero = false } = {}) {
  if (
    !/^\d{1,10}(\.\d{1,2})?$/.test(String(value)) ||
    Number(value) < 0 ||
    (!allowZero && Number(value) === 0)
  ) {
    throw new ApiError(message);
  }
}

const asList = (result) =>
  Array.isArray(result) ? result : result?.items || [];

export const financeApi = {
  departments: async () => asList(await request("/departments")),

  categories: async () => asList(await request("/categories")),

  async expenses({ status = "" } = {}) {
    const departments = await financeApi.departments().catch(() => []);
    const list = asList(await request("/expenses")).map((entry) =>
      normalizeExpense(entry, departments),
    );
    return list
      .filter((entry) => !status || entry.status === status)
      .sort(
        (a, b) => b.expense_date.localeCompare(a.expense_date) || b.id - a.id,
      );
  },

  // Company totals for the Overview, summed by the server over every expense
  // (the expense list itself is paged, so adding it up here would miss most of it).
  async summary({ year, month } = currentPeriod()) {
    const query = new URLSearchParams({ year: String(year), month: String(month) });
    return request(`/dashboard/finance/summary?${query}`);
  },

  async anomalySummary({ year, month } = currentPeriod()) {
    const query = new URLSearchParams();
    if (year !== undefined && year !== null) query.set("year", String(year));
    if (month !== undefined && month !== null) query.set("month", String(month));
    const suffix = query.toString() ? `?${query}` : "";
    return request(`/dashboard/finance/anomalies${suffix}`);
  },

  async budgets({ year, month } = {}) {
    const query = new URLSearchParams();
    if (year !== undefined && year !== null) query.set("year", String(year));
    if (month !== undefined && month !== null) query.set("month", String(month));
    const suffix = query.toString() ? `?${query}` : "";
    return asList(await request(`/budgets${suffix}`));
  },

  async budgetUsage(budget) {
    return request(`/budgets/${budget.id}/usage`);
  },

  async createBudget(payload) {
    const body = {
      department_id: Number(payload.department_id),
      year: Number(payload.year),
      month: Number(payload.month),
      amount: String(payload.amount).trim(),
    };
    if (!Number.isInteger(body.department_id) || body.department_id <= 0) {
      throw new ApiError("Choose a department.");
    }
    if (!Number.isInteger(body.year) || body.year < 2000 || body.year > 2100) {
      throw new ApiError("Enter a valid year.");
    }
    if (!Number.isInteger(body.month) || body.month < 1 || body.month > 12) {
      throw new ApiError("Choose a month.");
    }
    validateAmount(
      body.amount,
      "Enter a budget amount of zero or more (up to 10 digits, 2 decimals).",
      { allowZero: true },
    );
    return request("/budgets", { method: "POST", body });
  },

  async updateBudget(id, amount) {
    const formatted = String(amount).trim();
    validateAmount(
      formatted,
      "Enter a budget amount of zero or more (up to 10 digits, 2 decimals).",
      { allowZero: true },
    );
    return request(`/budgets/${id}`, {
      method: "PATCH",
      body: { amount: formatted },
    });
  },

  async deleteBudget(id) {
    return request(`/budgets/${id}`, { method: "DELETE" });
  },

  async limits() {
    return asList(await request("/expense-limits"));
  },

  async saveLimit(categoryId, maxAmount, existingId = null) {
    const limit =
      maxAmount === "" || maxAmount === null || maxAmount === undefined
        ? null
        : String(maxAmount).trim();
    if (limit !== null) {
      validateAmount(
        limit,
        "Enter a limit greater than zero (up to 10 digits, 2 decimals), or leave it empty for no limit.",
      );
    }
    if (limit === null) {
      return existingId
        ? request(`/expense-limits/${existingId}`, { method: "DELETE" })
        : null;
    }
    return existingId
      ? request(`/expense-limits/${existingId}`, {
          method: "PATCH",
          body: { max_amount: limit },
        })
      : request("/expense-limits", {
          method: "POST",
          body: { category_id: Number(categoryId), max_amount: limit },
        });
  },

  async forecast(departmentId = null) {
    if (departmentId) {
      const query = new URLSearchParams({
        department_id: String(Number(departmentId)),
      });
      return request(`/forecast?${query}`);
    }
    return normalizeAllForecast(await request("/forecast/all"));
  },
};
