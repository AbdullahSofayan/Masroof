// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("react-router-dom", async () => {
  const React = await import("react");
  return {
    Link: ({ to = "#", children, ...props }) =>
      React.createElement("a", { href: to, ...props }, children),
    useNavigate: () => vi.fn(),
  };
});

const api = vi.hoisted(() => ({
  summary: vi.fn(),
  anomalySummary: vi.fn(),
  budgets: vi.fn(),
  departments: vi.fn(),
  budgetUsage: vi.fn(),
  expenses: vi.fn(),
}));
vi.mock("../../services/financeApi", async (original) => ({
  ...(await original()),
  financeApi: api,
}));

import FinanceDashboard from "./FinanceDashboard";

afterEach(cleanup);

const status = (count, total) => ({ count, total: String(total) });

describe("Finance Overview", () => {
  it("shows the server's company totals instead of adding up one page of expenses", async () => {
    api.summary.mockResolvedValue({
      year: 2026,
      month: 12,
      all_time: {
        approved: status(70000, 348600000),
        pending: status(20000, 9000),
        rejected: status(16000, 50),
      },
      this_month: {
        approved: status(3, 1500.5),
        pending: status(1, 450),
        rejected: status(1, 999),
      },
      total_budget: "7500.00",
      spent_this_month: "1500.50",
      by_department: [
        { department_id: 2, department_name: "Sales", total: "5300.00" },
        { department_id: 1, department_name: "IT", total: "1950.50" },
      ],
      by_category: [
        { category_id: 1, category_name: "Travel", total: "1000.00" },
      ],
      monthly: [
        { year: 2026, month: 7, total: "0" },
        { year: 2026, month: 12, total: "1500.50" },
      ],
      top_employees: [
        { user_id: 2, full_name: "Omar Saleh", total: "5300.00" },
      ],
    });
    api.anomalySummary.mockResolvedValue({
      counts: { high: 0, medium: 0, low: 0, not_scored: 0 },
      by_department: [],
      top_reasons: [],
    });
    api.budgets.mockResolvedValue([]);
    api.departments.mockResolvedValue([]);

    render(<FinanceDashboard />);

    expect(await screen.findByText("Sales")).toBeTruthy();
    expect(screen.getByText("Travel")).toBeTruthy();
    expect(screen.getByText("Omar Saleh")).toBeTruthy();
    expect(document.querySelector(".hero-request-count").textContent).toMatch(
      /^106,000 requests/,
    );
    expect(document.body.textContent).toContain("20,000 requests (");
    expect(api.summary).toHaveBeenCalledWith(
      expect.objectContaining({ year: expect.any(Number) }),
    );
    expect(api.expenses).not.toHaveBeenCalled();
  });
});
