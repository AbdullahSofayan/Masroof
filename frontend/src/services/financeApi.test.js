import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STATUS } from "../utils/constants";
import { today } from "../utils/formatters";

const storage = new Map();
vi.stubGlobal("localStorage", {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
});
vi.stubGlobal("window", new EventTarget());

const {
  financeApi,
  effectiveStatus,
  normalizeExpense,
  budgetUsage,
  normalizeAllForecast,
} = await import("./financeApi");

const [YEAR, MONTH] = today().split("-").map(Number);

function mockResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

beforeEach(() => {
  storage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("finance access & status helpers", () => {
  it("propagates 403 from backend", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      mockResponse({ detail: "Forbidden" }, 403),
    );
    await expect(
      financeApi.budgets({ year: YEAR, month: MONTH }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("normalizes expense statuses", () => {
    expect(effectiveStatus(STATUS.APPROVED)).toBe(STATUS.APPROVED);
    expect(effectiveStatus("Approved")).toBe(STATUS.APPROVED);
    expect(effectiveStatus("Rejected")).toBe(STATUS.REJECTED);
    expect(effectiveStatus("Pending")).toBe(STATUS.PENDING);
  });
});

describe("expense normalization", () => {
  it("normalizes ExpenseResponse, ai_analysis, and risk_level + risk_justification", () => {
    expect(
      normalizeExpense({
        expense_id: 4,
        amount: 250,
        category: "Food",
        description: "Lunch",
        expense_date: "2026-11-10",
        status: "Pending",
      }),
    ).toMatchObject({
      id: 4,
      category: { name: "Food" },
      amount: "250",
      status: STATUS.PENDING,
      ai: null,
      warnings: [],
    });

    const reasons = [
      { code: "R01", text_en: "Far above usual spend", text_ar: "أعلى بكثير" },
    ];
    expect(
      normalizeExpense({
        id: 2,
        amount: 10,
        category: { id: 1, name: "X" },
        expense_date: "2026-11-01",
        status: "pending",
        ai_analysis: { risk_level: "HIGH", reasons },
      }).ai,
    ).toEqual({ risk_level: "high", reasons });

    expect(
      normalizeExpense({
        id: 9,
        amount: 1,
        category: "Travel",
        expense_date: today(),
        status: "Pending",
        risk_level: "medium",
        risk_justification: reasons,
      }).ai,
    ).toEqual({ risk_level: "medium", reasons });
  });
});

describe("dashboard, anomalies, budgets, limits, and forecast", () => {
  it("fetches the company overview totals from /dashboard/finance/summary", async () => {
    const totals = { year: YEAR, month: MONTH, by_department: [], monthly: [] };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockResponse(totals));
    const result = await financeApi.summary({ year: YEAR, month: MONTH });
    expect(result).toEqual(totals);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain(
      `/dashboard/finance/summary?year=${YEAR}&month=${MONTH}`,
    );
  });

  it("fetches anomaly summary from /dashboard/finance/anomalies", async () => {
    const summary = {
      counts: { high: 1, medium: 1, low: 2, not_scored: 0 },
      by_department: [
        {
          department_id: 1,
          department_name: "Engineering",
          flagged: 2,
          total: 4,
          flagged_percent: 50.0,
        },
      ],
      top_reasons: [
        {
          code: "large_amount",
          text_en: "Large amount",
          text_ar: "مبلغ كبير",
          count: 2,
        },
      ],
    };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockResponse(summary));
    const result = await financeApi.anomalySummary({
      year: YEAR,
      month: MONTH,
    });
    expect(result).toEqual(summary);
    expect(fetchMock.mock.calls[0][0]).toContain(
      `/dashboard/finance/anomalies?year=${YEAR}&month=${MONTH}`,
    );
  });

  it("manages budgets and computes usage", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        mockResponse(
          { id: 7, department_id: 3, year: YEAR + 1, month: 2, amount: "7500.00" },
          201,
        ),
      )
      .mockResolvedValueOnce(
        mockResponse({ id: 7, department_id: 3, year: YEAR + 1, month: 2, amount: "8000.50" }),
      )
      .mockResolvedValueOnce(
        mockResponse({ budget: "8000.50", spent: "2000.50", remaining: "6000.00", percent: 25.0 }),
      )
      .mockResolvedValueOnce(mockResponse(null, 204));

    const created = await financeApi.createBudget({
      department_id: 3,
      year: YEAR + 1,
      month: 2,
      amount: "7500",
    });
    expect(created.id).toBe(7);

    const updated = await financeApi.updateBudget(7, "8000.50");
    expect(updated.amount).toBe("8000.50");

    const usage = await financeApi.budgetUsage(updated);
    expect(usage.remaining).toBe("6000.00");
    expect(budgetUsage(50, 0).percent).toBe(0);

    await financeApi.deleteBudget(7);
    expect(fetchMock.mock.calls[3][1].method).toBe("DELETE");
  });

  it("manages expense limits via /expense-limits", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        mockResponse({ id: 3, category_id: 2, max_amount: "450.00" }, 201),
      )
      .mockResolvedValueOnce(
        mockResponse({ id: 3, category_id: 2, max_amount: "500.50" }),
      )
      .mockResolvedValueOnce(mockResponse(null, 204));

    const created = await financeApi.saveLimit(2, "450");
    expect(created.max_amount).toBe("450.00");

    const patched = await financeApi.saveLimit(2, "500.5", created.id);
    expect(patched.max_amount).toBe("500.50");

    await financeApi.saveLimit(2, "", patched.id);
    expect(fetchMock.mock.calls[2][1].method).toBe("DELETE");
  });

  it("fetches /forecast and normalizes /forecast/all", async () => {
    const singleForecast = {
      department_id: 1,
      model: "linear_regression",
      generated_for_week: "2026-11-29",
      history: Array.from({ length: 8 }, (_, idx) => ({
        week_start: `2026-10-${String(4 + idx * 7).padStart(2, "0")}`,
        actual: "100.00",
      })),
      weeks: [
        { week_start: "2026-11-29", predicted: "120.00" },
        { week_start: "2026-12-06", predicted: "130.00" },
        { week_start: "2026-12-13", predicted: "140.00" },
        { week_start: "2026-12-20", predicted: "150.00" },
      ],
      baseline_last_week: "100.00",
    };

    const allForecastRaw = {
      model: "linear_regression",
      generated_for_week: "2026-11-29",
      departments: [
        {
          department_id: 2,
          department_name: "Sales",
          weeks: [{ week_start: "2026-11-29", predicted: "900.00" }],
          total_predicted: "3600.00",
        },
      ],
      company_weeks: [
        { week_start: "2026-11-29", predicted: "1000.5" },
        { week_start: "2026-12-06", predicted: 1100 },
        { week_start: "2026-12-13", predicted: "1200.00" },
        { week_start: "2026-12-20", predicted: "1300.00" },
      ],
      skipped: [{ department_id: 9, department_name: "New", reason: "x" }],
    };

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockResponse(singleForecast))
      .mockResolvedValueOnce(mockResponse(allForecastRaw));

    const deptForecast = await financeApi.forecast(1);
    expect(deptForecast.weeks).toHaveLength(4);
    expect(fetchMock.mock.calls[0][0]).toContain("/forecast?department_id=1");

    const allForecast = await financeApi.forecast(null);
    expect(allForecast.weeks[0]).toEqual({
      week_start: "2026-11-29",
      predicted: "1000.50",
    });
    expect(normalizeAllForecast({})).toMatchObject({
      weeks: [],
      departments: [],
      skipped: [],
      history: [],
    });
  });
});
