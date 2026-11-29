import { Info } from "lucide-react";
import { useState } from "react";
import {
  ForecastChart,
  RankedBars,
} from "../../components/finance/FinanceCharts";
import { ErrorBox, PageHeading, Spinner } from "../../components/UI";
import { financeApi } from "../../services/financeApi";
import { formatDate, formatMoney } from "../../utils/formatters";
import { useAsync } from "../../utils/useAsync";
import DepartmentSelect from "../../components/finance/DepartmentSelect";

export default function ForecastPage() {
  const [departmentId, setDepartmentId] = useState("");
  const departments = useAsync(() => financeApi.departments(), []);
  const forecast = useAsync(
    () => financeApi.forecast(departmentId || null),
    [departmentId],
  );
  if (
    (forecast.loading && !forecast.data) ||
    (departments.loading && !departments.data)
  )
    return <Spinner />;
  if (departments.error)
    return <ErrorBox message={departments.error} retry={departments.reload} />;
  const data = forecast.data;
  const allDepartments = !departmentId;
  const totalForecast = data
    ? data.weeks.reduce((sum, week) => sum + Number(week.predicted), 0)
    : 0;
  const scope = allDepartments
    ? "All departments"
    : departments.data.find((entry) => entry.id === Number(departmentId))?.name;
  const departmentRows = (data?.departments || []).map((row) => ({
    key: row.department_id,
    label: row.department_name,
    amount: Number(row.total_predicted),
  }));
  return (
    <div className="dashboard-bento">
      <PageHeading
        eyebrow="FORECAST"
        title="The next four weeks."
        description="Expected weekly spend per department, from the forecasting model. Weeks run Sunday to Saturday."
      />
      <div className="bento-grid">
        <section className="card bento-panel lg:col-span-8">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="bento-title" dir="auto">
                {scope}
              </h2>
              <p className="mt-1.5 text-[11px] text-zinc-500">
                {data?.history?.length
                  ? `Last ${data.history.length} weeks actual · next 4 weeks forecast`
                  : "Whole company · next 4 weeks forecast"}
              </p>
            </div>
            <DepartmentSelect
              departments={departments.data}
              value={departmentId}
              onChange={setDepartmentId}
            />
          </div>
          {forecast.error ? (
            <ErrorBox message={forecast.error} retry={forecast.reload} />
          ) : (
            data && <ForecastChart forecast={data} />
          )}
        </section>
        <section className="card bento-panel lg:col-span-4">
          <h2 className="bento-title mb-1">Forecast by week</h2>
          <p className="mb-4 text-[11px] text-zinc-500">
            Predicted spend, Sunday to Saturday
          </p>
          {data && !forecast.error && (
            <>
              <dl className="divide-y divide-zinc-100">
                {data.weeks.map((week, index) => (
                  <div
                    key={week.week_start}
                    className="flex items-center justify-between gap-3 py-3"
                  >
                    <dt className="text-xs text-zinc-500">
                      Week {index + 1}
                      <span className="ml-2 tabular-nums text-zinc-500">
                        {formatDate(week.week_start, { year: undefined })}
                      </span>
                    </dt>
                    <dd className="text-sm font-medium tabular-nums">
                      {formatMoney(week.predicted)}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="mt-4 rounded-2xl bg-[#F6F6F4] p-4">
                <p className="text-[11px] text-zinc-600">Next 4 weeks</p>
                <p className="mt-1 text-xl font-semibold tracking-tight tabular-nums">
                  {formatMoney(totalForecast)}
                </p>
                <p className="mt-1 text-[11px] text-zinc-600">
                  About{" "}
                  <span className="tabular-nums">
                    {formatMoney(totalForecast / 4)}
                  </span>{" "}
                  per week
                </p>
              </div>
            </>
          )}
          <p className="mt-4 flex gap-2 text-[11px] leading-5 text-zinc-500">
            <Info size={14} className="mt-0.5 shrink-0" />
            Forecasts come from a Linear Regression model trained on approved
            weekly spend. They are estimates for planning, not commitments.
          </p>
        </section>
        {allDepartments && data && !forecast.error && (
          <section className="card bento-panel lg:col-span-12">
            <h2 className="bento-title mb-1">By department</h2>
            <p className="mb-4 text-[11px] text-zinc-500">
              Predicted spend over the next 4 weeks, highest first
            </p>
            <RankedBars
              rows={departmentRows}
              emptyText="No department has enough history for a forecast yet."
            />
            {data.skipped?.length > 0 && (
              <p className="mt-4 text-[11px] leading-5 text-zinc-500">
                Not forecast ({data.skipped.length}):{" "}
                <span dir="auto">
                  {data.skipped
                    .map((entry) => entry.department_name)
                    .join(", ")}
                </span>
              </p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
