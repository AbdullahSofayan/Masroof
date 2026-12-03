import {
  AlertTriangle,
  CheckCircle2,
  LoaderCircle,
  RefreshCw,
  ScanLine,
  Wand2,
} from "lucide-react";
import { CONFIDENCE, CURRENCY } from "../utils/constants";

export const SCAN_FIELDS = [
  { field: "merchant_name", label: "Merchant", confidence: "merchant" },
  { field: "amount", label: "Amount", confidence: "total" },
  { field: "expense_date", label: "Date", confidence: "date" },
  { field: "category_id", label: "Category", confidence: "category" },
];

const LEVEL_TONES = {
  [CONFIDENCE.HIGH]: "border-emerald-200 bg-emerald-50 text-emerald-700",
  [CONFIDENCE.MEDIUM]: "border-amber-200 bg-amber-50 text-amber-700",
  [CONFIDENCE.LOW]: "border-rose-200 bg-rose-50 text-rose-700",
  [CONFIDENCE.NOT_FOUND]: "border-slate-200 bg-slate-50 text-slate-500",
};

/** Hint under a form field that the last scan filled (or could not fill). */
export function ScanHint({ id, level }) {
  if (!level) return null;
  const text =
    level === CONFIDENCE.NOT_FOUND
      ? "Not found on the receipt. Enter it manually."
      : level === CONFIDENCE.HIGH
        ? "Filled from your receipt (high confidence)."
        : `Filled from your receipt (${level.toLowerCase()} confidence). Check it against the receipt.`;
  const tone =
    level === CONFIDENCE.HIGH
      ? "text-emerald-700"
      : level === CONFIDENCE.NOT_FOUND
        ? "text-slate-500"
        : "text-amber-700";
  return (
    <p id={id} className={`caption mt-2 ${tone}`} data-scan-hint={level}>
      {text}
    </p>
  );
}

/**
 * scan: { status: "idle" | "scanning" | "done" | "error" | "unsupported",
 *         enhanced, result, levels, error: { message, retryable, rescannable } }
 */
export default function ReceiptScanStatus({ scan, onRetry, onEnhance }) {
  if (scan.status === "idle") return null;
  if (scan.status === "scanning")
    return (
      <div
        role="status"
        className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600"
      >
        <LoaderCircle size={16} className="animate-spin text-emerald-600" />
        {scan.enhanced
          ? "Re-scanning with enhancement. This can take a little longer…"
          : "Scanning your receipt…"}
      </div>
    );
  if (scan.status === "unsupported")
    return (
      <p
        role="status"
        className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600"
      >
        <ScanLine size={16} className="shrink-0 text-slate-400" />
        PDF receipts are attached but not scanned. Enter the details manually.
      </p>
    );
  const enhanceButton = (
    <button type="button" className="btn-secondary" onClick={onEnhance}>
      <Wand2 size={16} />
      Re-scan with enhancement
    </button>
  );
  if (scan.status === "error")
    return (
      <div
        role="alert"
        className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-sm text-amber-800"
      >
        <p className="flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <span>
            {scan.error.message} You can still enter the details manually.
          </span>
        </p>
        {(scan.error.retryable || scan.error.rescannable) && (
          <div className="mt-3 flex flex-wrap gap-2">
            {scan.error.retryable && (
              <button type="button" className="btn-secondary" onClick={onRetry}>
                <RefreshCw size={16} />
                Try again
              </button>
            )}
            {enhanceButton}
          </div>
        )}
      </div>
    );
  const { result, levels } = scan;
  return (
    <div
      role="status"
      className="mt-3 rounded-lg border border-emerald-200 bg-white px-3 py-3 text-sm text-slate-600"
    >
      <p className="flex items-start gap-2">
        <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" />
        <span>
          {scan.enhanced ? "Enhanced scan complete" : "Receipt scanned"}
          {Number.isFinite(result.processing_seconds) &&
            ` in ${result.processing_seconds.toFixed(1)} s`}
          . Review the suggested details below before submitting.
        </span>
      </p>
      <ul className="mt-3 flex flex-wrap gap-2" aria-label="Scan confidence">
        {SCAN_FIELDS.map(({ field, label }) => (
          <li
            key={field}
            data-confidence={levels[field]}
            className={`rounded-full border px-2.5 py-1 text-xs font-medium ${LEVEL_TONES[levels[field]] || LEVEL_TONES[CONFIDENCE.NOT_FOUND]}`}
          >
            {label}: {levels[field] || CONFIDENCE.NOT_FOUND}
          </li>
        ))}
      </ul>
      <p className="caption mt-3">
        The scanner does not check the currency. Confirm the amount is in{" "}
        {CURRENCY}.
      </p>
      <div className="mt-3">{enhanceButton}</div>
    </div>
  );
}
