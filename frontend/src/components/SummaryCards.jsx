import { useState } from "react";
import { CURRENCY, STATUS, TIME_ZONE } from "../utils/constants";
import { today } from "../utils/formatters";
import CountUp from "./reactbits/CountUp";
import SpotlightCard from "./reactbits/SpotlightCard";

const calendarDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Spend hero card. Pass `expenses` to add them up here (Daily / Weekly / All time),
 * or `totals` when the server already did the sums: { "<timeframe label>": {
 * approved: { count, total }, pending: {...}, rejected: {...} } }. Each key becomes a button.
 */
const countFormat = new Intl.NumberFormat("en-US");

export default function SummaryCards({
  expenses = [],
  title = "Total spend",
  totals = null,
}) {
  const timeframes = totals
    ? Object.keys(totals)
    : ["Daily", "Weekly", "All time"];
  const [timeframe, setTimeframe] = useState(
    timeframes.includes("All time") ? "All time" : timeframes[0],
  );
  const currentDay = today();
  const weekStart = new Date(`${currentDay}T00:00:00Z`);
  weekStart.setUTCDate(weekStart.getUTCDate() - 6);
  const firstDay = weekStart.toISOString().slice(0, 10);
  const visibleExpenses =
    totals || timeframe === "All time"
      ? expenses
      : expenses.filter((expense) => {
          const value = expense.date || expense.created_at;
          if (!value) return false;
          const date = new Date(value);
          if (Number.isNaN(date.getTime())) return false;
          const day = calendarDay.format(date);
          return timeframe === "Daily"
            ? day === currentDay
            : day >= firstDay && day <= currentDay;
        });
  const sum = (items) =>
    items.reduce((total, expense) => total + (Number(expense.amount) || 0), 0);
  const byStatus = (status) => {
    if (totals) {
      const entry = totals[timeframe]?.[status];
      return {
        count: Number(entry?.count) || 0,
        amount: Number(entry?.total) || 0,
      };
    }
    const items = visibleExpenses.filter(
      (expense) => String(expense.status ?? "").toLowerCase() === status,
    );
    return { count: items.length, amount: sum(items) };
  };
  const approved = byStatus(STATUS.APPROVED);
  const pending = byStatus(STATUS.PENDING);
  const rejected = byStatus(STATUS.REJECTED);
  const requestCount = totals
    ? approved.count + pending.count + rejected.count
    : visibleExpenses.length;
  const approvedTotal = approved.amount;
  const pendingTotal = pending.amount;
  // Headline spend reflects actual spend: approved requests only.
  const total = approvedTotal;
  // Allocation bar compares approved vs pending (rejected excluded).
  const allocationTotal = approvedTotal + pendingTotal;
  const segments = [
    { label: "Approved", amount: approvedTotal, className: "bg-[#DCEACB]" },
    { label: "Pending", amount: pendingTotal, className: "bg-[#9FB699]" },
  ];
  const metrics = [
    { label: "Approved", amount: approvedTotal, count: approved.count },
    { label: "Pending", amount: pendingTotal, count: pending.count },
    { label: "Rejected", amount: rejected.amount, count: rejected.count },
    {
      label: "Approval rate",
      amount: requestCount ? (approved.count / requestCount) * 100 : 0,
      percent: true,
    },
  ];
  return (
    <SpotlightCard
      as="section"
      theme="dark"
      spotlightColor="rgba(220, 234, 203, 0.12)"
      borderGlow={0.2}
      className="spend-hero h-full"
      aria-label={title}
    >
      <div className="relative z-10 flex h-full flex-col">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base leading-snug font-semibold text-white/95">
            {title}
          </h2>
          <div
            className="hero-timeframes"
            role="group"
            aria-label="Spend timeframe"
          >
            {timeframes.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={timeframe === value}
                onClick={() => setTimeframe(value)}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
        <p className="mt-6 flex flex-wrap items-baseline gap-x-3 gap-y-1 font-medium tracking-tight tabular-nums">
          <span className="text-lg text-white/60">{CURRENCY}</span>
          <CountUp
            to={total}
            decimals={2}
            separator=","
            duration={0.9}
            trigger="load"
            className="hero-number leading-none"
          />
        </p>
        <p className="hero-request-count mt-3 text-xs leading-relaxed text-white/80">
          <span className="tabular-nums">
            {countFormat.format(requestCount)}
          </span>{" "}
          {requestCount === 1 ? "request" : "requests"} ·{" "}
          {timeframe === "All time"
            ? "Your complete expense picture"
            : timeframe === "Daily"
              ? "Today"
              : timeframe === "Weekly"
                ? "Last 7 days"
                : timeframe}
        </p>
        <div className="mt-7">
          <div
            className="hero-allocation flex h-2.5 gap-1 overflow-hidden rounded-full bg-white/10"
            aria-hidden="true"
          >
            {segments.map((segment) => (
              <span
                key={segment.label}
                className={`h-full rounded-full ${segment.className}`}
                style={{
                  width: `${allocationTotal > 0 ? (segment.amount / allocationTotal) * 100 : 0}%`,
                }}
              />
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-white/80">
            {segments.map((segment) => (
              <span
                key={segment.label}
                className="inline-flex items-center gap-1.5"
              >
                <span
                  className={`size-1.5 rounded-full ${segment.className}`}
                  aria-hidden="true"
                />
                {segment.label}
                <span className="tabular-nums text-white">
                  {allocationTotal > 0
                    ? Math.round((segment.amount / allocationTotal) * 100)
                    : 0}
                  %
                </span>
              </span>
            ))}
          </div>
          <p className="sr-only">
            Spend includes approved requests only; pending and rejected requests
            are excluded.
          </p>
        </div>
        <dl className="hero-metrics mt-auto grid gap-x-4 gap-y-4 border-t border-white/20">
          {metrics.map((metric) => (
            <div key={metric.label} className="min-w-0">
              <dt className="text-xs font-medium text-white/85">
                {metric.label}
              </dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums sm:text-base">
                {!metric.percent && (
                  <span className="mr-1 text-[11px] text-white/75">
                    {CURRENCY}
                  </span>
                )}
                <CountUp
                  to={metric.amount}
                  decimals={metric.percent ? 0 : 2}
                  separator=","
                  suffix={metric.percent ? "%" : ""}
                  duration={0.75}
                  trigger="load"
                />
              </dd>
              <dd className="mt-1 text-[11px] text-white/75">
                {metric.percent ? (
                  "of all requests"
                ) : (
                  <>
                    <span className="tabular-nums">
                      {countFormat.format(metric.count)}
                    </span>{" "}
                    {metric.count === 1 ? "request" : "requests"}
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </SpotlightCard>
  );
}
