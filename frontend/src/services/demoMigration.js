import { STATUS } from "../utils/constants";
import { demoCategories } from "./mockData";

// Preserve browser-saved requests when upgrading the original demo workflow.
export const LEGACY_DATA_KEY = "masroof.demo.v1";
const categoryIds = { 1: 1, 2: 4, 3: 2, 4: 5, 5: 6 };
export const migrateCategoryId = (id) => categoryIds[id] ?? id;
const statuses = {
  pending_manager: STATUS.PENDING,
  needs_changes: STATUS.PENDING,
  pending_finance: STATUS.APPROVED,
};

// Older demo storage kept {anomaly_score, risk_level: "High", warnings: [string]}.
// Convert it to the API shape {risk_level, reasons: [{code, text_en, text_ar}]} without the score.
export function migrateAiAnalysis(expense) {
  const analysis = expense.ai_analysis;
  if (
    !analysis ||
    (Array.isArray(analysis.reasons) &&
      !("warnings" in analysis) &&
      !("anomaly_score" in analysis))
  )
    return expense;
  const reasons = Array.isArray(analysis.reasons)
    ? analysis.reasons
    : // Legacy warnings were English-only; an empty text_ar keeps the box from showing them twice.
      (analysis.warnings || []).map((text) => ({
        code: "legacy_warning",
        text_en: text,
        text_ar: "",
      }));
  return {
    ...expense,
    ai_analysis: {
      risk_level: String(analysis.risk_level || "").toLowerCase(),
      reasons,
    },
  };
}

export function migrateDemoData(expenses) {
  return expenses.map(migrateAiAnalysis).map((expense) => {
    const status = statuses[expense.status] || expense.status;
    const approvals = (expense.approvals || []).map((entry) => ({
      ...entry,
      decision: statuses[entry.decision] || entry.decision,
    }));
    return {
      ...expense,
      status,
      category:
        demoCategories.find(
          (entry) => entry.id === migrateCategoryId(expense.category?.id),
        ) || expense.category,
      approvals,
    };
  });
}
