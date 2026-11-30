import { ShieldAlert, Sparkles } from "lucide-react";

const TONES = {
  high: {
    box: "border-rose-200 bg-rose-50/70",
    icon: "text-rose-600",
  },
  medium: {
    box: "border-amber-200 bg-amber-50/70",
    icon: "text-amber-600",
  },
  low: {
    box: "border-slate-200 bg-slate-50/70",
    icon: "text-slate-500",
  },
};
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// Anomaly review for the department manager: {risk_level, reasons: [{code, text_en, text_ar}]}.
// The anomaly score stays on the backend and is never shown.
export default function RiskAlertBox({ analysis }) {
  if (!analysis) return null;
  const level = String(analysis.risk_level || "").toLowerCase();
  const tone = TONES[level] || TONES.medium;
  const reasons = (analysis.reasons || []).filter((reason) => reason?.text_en);
  return (
    <section className={`rounded-xl border p-5 ${tone.box}`}>
      <div className="flex items-center gap-2">
        <ShieldAlert size={19} className={tone.icon} />
        <h2 className="font-semibold text-slate-900">AI review insights</h2>
        <Sparkles size={15} className="ml-auto text-slate-400" />
      </div>
      <p className="my-3 text-sm">
        {level ? capitalize(level) : "Unspecified"} risk
      </p>
      {reasons.length > 0 && (
        <ul className="list-disc space-y-2 pl-5 text-sm leading-6 text-slate-700">
          {reasons.map((reason, index) => (
            <li key={`${reason.code}-${index}`}>
              <span dir="auto">{reason.text_en}</span>
              {reason.text_ar && (
                <span dir="rtl" lang="ar" className="block text-slate-500">
                  {reason.text_ar}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs leading-5 text-slate-500">
        An advisory signal to support your review. Verify the receipt before
        making a decision.
      </p>
    </section>
  );
}
