import { expect, it } from "vitest";
import { migrateAiAnalysis, migrateDemoData } from "./demoMigration";
import { STATUS } from "../utils/constants";

it("migrates legacy warnings without copying them into text_ar", () => {
  const { ai_analysis } = migrateAiAnalysis({
    id: 1,
    ai_analysis: {
      anomaly_score: 0.74,
      risk_level: "High",
      warnings: ["Amount is far above usual", "Weekend purchase"],
    },
  });
  expect(ai_analysis).toEqual({
    risk_level: "high",
    reasons: [
      {
        code: "legacy_warning",
        text_en: "Amount is far above usual",
        text_ar: "",
      },
      { code: "legacy_warning", text_en: "Weekend purchase", text_ar: "" },
    ],
  });
  for (const reason of ai_analysis.reasons)
    expect(reason.text_ar).not.toBe(reason.text_en);
});

it("leaves API-shaped reasons and their Arabic text untouched", () => {
  const expense = {
    id: 2,
    ai_analysis: {
      risk_level: "medium",
      reasons: [{ code: "R01", text_en: "Round amount", text_ar: "مبلغ" }],
    },
  };
  expect(migrateAiAnalysis(expense)).toBe(expense);
});

it("preserves saved request contents while migrating legacy statuses and categories", () => {
  const original = [
    "pending_manager",
    "needs_changes",
    "pending_finance",
    "approved",
    "rejected",
  ].map((status, index) => ({
    id: index + 1,
    status,
    category: { id: index + 1, name: "Old category" },
    description: "Saved request",
    attachment_url: "stored-receipt",
    approvals: [],
  }));
  const migrated = migrateDemoData(original);
  expect(migrated.map((entry) => entry.status)).toEqual([
    STATUS.PENDING,
    STATUS.PENDING,
    STATUS.APPROVED,
    STATUS.APPROVED,
    STATUS.REJECTED,
  ]);
  expect(migrated.map((entry) => entry.category.name)).toEqual([
    "Food",
    "Office Supplies",
    "Travel",
    "IT & Telecom",
    "Equipment & Maintenance",
  ]);
  expect(
    migrated.every(
      (entry) =>
        entry.description === "Saved request" &&
        entry.attachment_url === "stored-receipt",
    ),
  ).toBe(true);
  expect(original[0].category.name).toBe("Old category");
});
