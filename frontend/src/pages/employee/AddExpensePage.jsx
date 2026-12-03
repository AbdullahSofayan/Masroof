import {
  Check,
  FileText,
  LoaderCircle,
  Paperclip,
  Send,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import ReceiptScanStatus, {
  SCAN_FIELDS,
  ScanHint,
} from "../../components/ReceiptScanStatus";
import { BackLink, ErrorBox, PageHeading, Spinner } from "../../components/UI";
import ApprovalProgressBar from "../../components/fintech/ApprovalProgressBar";
import ReceiptScanPreview from "../../components/fintech/ReceiptScanPreview";
import { useAuth } from "../../context/AuthContext";
import { useNotice } from "../../context/NoticeContext";
import { api } from "../../services/api";
import {
  CONFIDENCE,
  CURRENCY,
  DESCRIPTION_MAX_LENGTH,
  EDITABLE_STATUSES,
  FILE_ACCEPT,
  FILE_SIZE_LABEL,
  MERCHANT_NAME_MAX_LENGTH,
  isScannableReceipt,
  validateReceipt,
} from "../../utils/constants";
import { today } from "../../utils/formatters";
import { useAsync } from "../../utils/useAsync";

function FieldError({ id, message }) {
  return (
    message && (
      <p id={id} className="field-error" role="alert">
        {message}
      </p>
    )
  );
}

const IDLE_SCAN = { status: "idle" };
const RETRYABLE_STATUSES = [0, 429, 500, 502, 503, 504];

function scanError(err) {
  const status = err.status ?? 0;
  if (status === 429)
    return {
      message: "The receipt scanner is busy.",
      retryable: true,
      rescannable: false,
    };
  if (RETRYABLE_STATUSES.includes(status))
    return {
      message: "Receipt scanning is unavailable right now.",
      retryable: true,
      rescannable: false,
    };
  // 413/415/422 and permission errors: show the API message. An unreadable image (422) may
  // still succeed with the enhanced pass; a rejected file needs replacing instead.
  return {
    message: err.message,
    retryable: false,
    rescannable: status === 422,
  };
}

// Map a POST /receipts/scan response onto form values and per-field confidence levels.
function scanSuggestions(result, categories) {
  const categoryId = categories.some(
    (category) => category.id === result.category_id,
  )
    ? String(result.category_id)
    : null;
  const values = {
    merchant_name: result.merchant_name?.trim() || null,
    amount:
      Number.isFinite(result.total_amount) && result.total_amount > 0
        ? result.total_amount.toFixed(2)
        : null,
    expense_date: result.invoice_date || null,
    category_id: categoryId,
  };
  const reported = {
    ...result.confidence,
    category: result.category_confidence,
  };
  const levels = {};
  for (const { field, confidence } of SCAN_FIELDS)
    levels[field] =
      values[field] === null
        ? CONFIDENCE.NOT_FOUND
        : reported[confidence] || CONFIDENCE.LOW;
  return { values, levels };
}

export default function AddExpensePage() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const notify = useNotice();
  const initial = useAsync(async () => {
    const [categories, expense] = await Promise.all([
      api.categories(),
      id ? api.getExpense(id) : null,
    ]);
    return { categories, expense };
  }, [id]);
  const [form, setForm] = useState({
    amount: "",
    category_id: "",
    expense_date: today(),
    merchant_name: "",
    description: "",
  });
  const [file, setFile] = useState(null);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [receiptGeneration, setReceiptGeneration] = useState(0);
  const [scan, setScan] = useState(IDLE_SCAN);
  // Fields the employee typed into (or that hold saved values); scans never overwrite them.
  const editedFields = useRef(new Set());
  // Bumped whenever the receipt changes so a late response for an old receipt is ignored.
  const scanToken = useRef(0);
  useEffect(() => () => void (scanToken.current += 1), []);
  useEffect(() => {
    const expense = initial.data?.expense;
    const next = expense
      ? {
          amount: expense.amount,
          category_id: String(expense.category.id),
          expense_date: expense.expense_date,
          merchant_name: expense.merchant_name ?? "",
          description: expense.description,
        }
      : {
          amount: "",
          category_id: "",
          expense_date: today(),
          merchant_name: "",
          description: "",
        };
    setForm(next);
    editedFields.current = new Set(
      expense ? Object.keys(next).filter((field) => next[field] !== "") : [],
    );
    scanToken.current += 1;
    setScan(IDLE_SCAN);
    setFile(null);
    setError("");
    setFieldError(null);
    setSavedId(null);
  }, [initial.data]);
  if (initial.loading) return <Spinner />;
  if (initial.error)
    return <ErrorBox message={initial.error} retry={initial.reload} />;
  const expense = initial.data.expense;
  if (
    expense &&
    (expense.requester.id !== user.id ||
      !EDITABLE_STATUSES.includes(expense.status))
  )
    return (
      <>
        <BackLink to="/employee/expenses">My expenses</BackLink>
        <ErrorBox message="This request cannot be edited. Only your pending expenses can be changed." />
      </>
    );
  const setField = (event) => {
    const { name, value } = event.target;
    editedFields.current.add(name);
    setForm((previous) => ({ ...previous, [name]: value }));
    if (fieldError?.field === name) setFieldError(null);
  };
  // Show a field's scan hint only while it still holds what the scan put there.
  const scanLevel = (field) => {
    if (scan.status !== "done") return null;
    const suggested = scan.values[field];
    const current = form[field];
    return (suggested === null ? current === "" : current === suggested)
      ? scan.levels[field]
      : null;
  };
  const hintIds = (field, ...ids) =>
    [...ids, scanLevel(field) && `${field}-scan`].filter(Boolean).join(" ") ||
    undefined;

  function clearScanSuggestions() {
    setForm((previous) => {
      const next = { ...previous };
      for (const { field } of SCAN_FIELDS) {
        if (editedFields.current.has(field)) continue;
        next[field] = field === "expense_date" ? today() : "";
      }
      return next;
    });
  }

  async function runScan(receipt, { enhanced = false } = {}) {
    const token = ++scanToken.current;
    setScan({ status: "scanning", enhanced });
    try {
      const result = await api.scanReceipt(receipt, { enhanced });
      if (token !== scanToken.current) return;
      const { values, levels } = scanSuggestions(
        result,
        initial.data.categories,
      );
      setForm((previous) => {
        const next = { ...previous };
        for (const { field } of SCAN_FIELDS) {
          if (editedFields.current.has(field)) continue;
          // An enhanced rescan keeps an earlier suggestion it could not improve on.
          if (values[field] !== null) next[field] = values[field];
          else if (!enhanced) next[field] = "";
        }
        return next;
      });
      setScan({ status: "done", enhanced, result, levels, values });
    } catch (err) {
      if (token !== scanToken.current) return;
      setScan({ status: "error", enhanced, error: scanError(err) });
    }
  }
  function clearReceipt() {
    scanToken.current += 1;
    setScan(IDLE_SCAN);
    setFile(null);
    clearScanSuggestions();
  }
  const amountError = fieldError?.field === "amount" ? fieldError.message : "";
  const descriptionError =
    fieldError?.field === "description" ? fieldError.message : "";
  const receiptError =
    fieldError?.field === "receipt" ? fieldError.message : "";

  function showFieldError(field, message) {
    setFieldError({ field, message });
    document.getElementById(field)?.focus();
  }

  function chooseReceipt(chosen) {
    if (busy) return;
    if (receiptError) setFieldError(null);
    if (!chosen) {
      clearReceipt();
      return;
    }
    setError("");
    const validation = validateReceipt(chosen);
    if (validation) {
      showFieldError("receipt", validation);
      clearReceipt();
      if (document.getElementById("receipt"))
        document.getElementById("receipt").value = "";
      return;
    }
    clearScanSuggestions();
    setFile(chosen);
    setReceiptGeneration((value) => value + 1);
    if (isScannableReceipt(chosen)) runScan(chosen);
    else {
      scanToken.current += 1;
      setScan({ status: "unsupported" });
    }
  }
  function dropReceipt(event) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    if (event.dataTransfer.files.length !== 1) {
      showFieldError("receipt", "Choose one receipt file at a time.");
      return;
    }
    chooseReceipt(event.dataTransfer.files[0]);
  }
  async function save(event) {
    event.preventDefault();
    setError("");
    setFieldError(null);
    if (!form.description.trim()) {
      showFieldError(
        "description",
        "Add a description of the business purpose.",
      );
      return;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(form.amount) || Number(form.amount) <= 0) {
      showFieldError(
        "amount",
        "Enter a positive amount with up to two decimal places.",
      );
      return;
    }
    const receiptValidation =
      file || !expense?.attachment_url ? validateReceipt(file) : "";
    if (receiptValidation) {
      showFieldError("receipt", receiptValidation);
      return;
    }
    setBusy(true);
    let currentId = id || savedId;
    try {
      const payload = {
        ...form,
        amount: Number(form.amount).toFixed(2),
        category_id: Number(form.category_id),
        description: form.description.trim(),
        merchant_name: form.merchant_name.trim() || null,
      };
      const result = currentId
        ? await api.updateExpense(currentId, payload)
        : await api.createExpense(payload);
      currentId = result.id;
      setSavedId(result.id);
      if (file) await api.uploadReceipt(result.id, file);
      notify(
        id
          ? "Your changes have been saved."
          : "Expense submitted for manager review.",
      );
      navigate(`/employee/expenses?expense=${result.id}`);
    } catch (err) {
      setError(
        `${currentId ? "Your request is saved. " : ""}${err.message}${currentId ? " You can retry here without creating a duplicate request." : ""}`,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <BackLink to="/employee/expenses">Back to my expenses</BackLink>
      <PageHeading
        eyebrow={id ? `Expense #${id}` : undefined}
        title={id ? "Update your expense" : "Submit a new expense"}
        description={
          id
            ? "Update the details and receipt while awaiting review."
            : "Add the details below. Your manager will take it from here."
        }
      />
      {expense && (
        <ApprovalProgressBar
          status={expense.status}
          approvals={expense.approvals}
          className="mb-6"
        />
      )}
      <div className="workspace-grid items-start xl:grid-cols-[minmax(0,1fr)_300px]">
        <form
          className="card bento-panel"
          onSubmit={save}
          aria-describedby={error ? "expense-submit-error" : undefined}
        >
          <fieldset disabled={busy} className="min-w-0 space-y-6">
            <div className="flex items-center gap-3 border-b border-slate-100 pb-5">
              <span className="expense-icon">
                <FileText size={20} />
              </span>
              <div>
                <h2 className="bento-title">Expense details</h2>
                <p className="caption mt-1">
                  Merchant name is optional. All other fields are required.
                </p>
              </div>
            </div>
            <ErrorBox id="expense-submit-error" message={error} />
            <div>
              <label htmlFor="receipt" className="field-label">
                Receipt attachment
              </label>
              <div
                className={
                  "upload-zone " +
                  (dragging
                    ? "border-emerald-600 ring-2 ring-emerald-500/20"
                    : "")
                }
                onDragOver={(event) => {
                  event.preventDefault();
                  if (!busy) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={dropReceipt}
              >
                <Upload size={25} className="mx-auto mb-3 text-emerald-600" />
                <p className="text-sm font-medium text-slate-700">
                  Choose a clear copy of your receipt
                </p>
                <p id="receipt-help" className="caption mt-2">
                  One JPG, PNG, JFIF, WebP, or PDF · Up to {FILE_SIZE_LABEL}.
                  Images are scanned to fill in the details.
                </p>
                <input
                  id="receipt"
                  type="file"
                  accept={FILE_ACCEPT}
                  aria-invalid={receiptError ? true : undefined}
                  aria-required={!expense?.attachment_url}
                  aria-describedby={
                    receiptError ? "receipt-help receipt-error" : "receipt-help"
                  }
                  className="mt-4 w-full max-w-xs text-xs text-slate-500 file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-50 file:px-4 file:py-2 file:font-semibold file:text-emerald-700 hover:file:bg-emerald-100"
                  onChange={(event) => chooseReceipt(event.target.files[0])}
                />
              </div>
              <FieldError id="receipt-error" message={receiptError} />
              {file && (
                <div className="mt-3">
                  <ReceiptScanPreview key={receiptGeneration} file={file} />
                </div>
              )}
              {file ? (
                <div className="mt-3 flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
                  <Paperclip size={16} />
                  <span className="min-w-0 flex-1 truncate" dir="auto">
                    {file.name}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove selected receipt"
                    onClick={() => {
                      clearReceipt();
                      document.getElementById("receipt").value = "";
                    }}
                  >
                    <X size={16} />
                  </button>
                </div>
              ) : (
                expense?.attachment_url && (
                  <p className="mt-3 flex items-center gap-2 text-xs text-slate-500">
                    <Check size={15} className="text-emerald-600" />A receipt is
                    already attached. Choose a file to replace it.
                  </p>
                )
              )}
              {file && (
                <ReceiptScanStatus
                  scan={scan}
                  onRetry={() => runScan(file, { enhanced: scan.enhanced })}
                  onEnhance={() => runScan(file, { enhanced: true })}
                />
              )}
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="merchant_name" className="field-label">
                  Merchant name{" "}
                  <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <input
                  id="merchant_name"
                  name="merchant_name"
                  className="input"
                  dir="auto"
                  autoComplete="off"
                  maxLength={MERCHANT_NAME_MAX_LENGTH}
                  aria-describedby={hintIds("merchant_name")}
                  placeholder="Where was this purchased?"
                  value={form.merchant_name}
                  onChange={setField}
                />
                <ScanHint
                  id="merchant_name-scan"
                  level={scanLevel("merchant_name")}
                />
              </div>
              <div className="min-w-0">
                <label htmlFor="category_id" className="field-label">
                  Category
                </label>
                <select
                  id="category_id"
                  name="category_id"
                  className="input"
                  dir="auto"
                  aria-describedby={hintIds("category_id")}
                  value={form.category_id}
                  onChange={setField}
                  required
                >
                  <option value="" disabled>
                    Select an expense category
                  </option>
                  {initial.data.categories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
                <ScanHint
                  id="category_id-scan"
                  level={scanLevel("category_id")}
                />
              </div>
            </div>
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="amount" className="field-label">
                  Amount ({CURRENCY})
                </label>
                <div className="relative">
                  <input
                    id="amount"
                    name="amount"
                    className="input pr-14 tabular-nums"
                    dir="auto"
                    type="number"
                    min="0.01"
                    step="0.01"
                    inputMode="decimal"
                    aria-invalid={amountError ? true : undefined}
                    aria-describedby={hintIds(
                      "amount",
                      amountError && "amount-error",
                    )}
                    placeholder="0.00"
                    value={form.amount}
                    onChange={setField}
                    required
                  />
                  <span
                    className="caption pointer-events-none absolute top-1/2 right-3 -translate-y-1/2"
                    aria-hidden="true"
                  >
                    {CURRENCY}
                  </span>
                </div>
                <FieldError id="amount-error" message={amountError} />
                <ScanHint id="amount-scan" level={scanLevel("amount")} />
              </div>
              <div className="min-w-0">
                <label htmlFor="expense_date" className="field-label">
                  Expense date
                </label>
                <input
                  id="expense_date"
                  name="expense_date"
                  className="input tabular-nums"
                  dir="auto"
                  type="date"
                  max={today()}
                  aria-describedby={hintIds("expense_date")}
                  value={form.expense_date}
                  onChange={setField}
                  required
                />
                <ScanHint
                  id="expense_date-scan"
                  level={scanLevel("expense_date")}
                />
              </div>
            </div>
            <div>
              <label htmlFor="description" className="field-label">
                Description
              </label>
              <textarea
                id="description"
                name="description"
                className="input min-h-28 resize-y leading-relaxed"
                dir="auto"
                aria-invalid={descriptionError ? true : undefined}
                aria-describedby={
                  descriptionError
                    ? "description-error description-count"
                    : "description-count"
                }
                placeholder="What was this expense for? Add a little context for your manager."
                maxLength={DESCRIPTION_MAX_LENGTH}
                value={form.description}
                onChange={setField}
                required
              />
              <FieldError id="description-error" message={descriptionError} />
              <p id="description-count" className="caption mt-2 text-right">
                {form.description.length} / {DESCRIPTION_MAX_LENGTH}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-100 pt-5">
              <Link
                to="/employee/expenses"
                className={`btn-secondary ${busy ? "pointer-events-none opacity-50" : ""}`}
              >
                Cancel
              </Link>
              <button className="btn-primary" type="submit" value="save">
                {busy ? (
                  <LoaderCircle size={16} className="animate-spin" />
                ) : (
                  <Send size={16} />
                )}
                {busy
                  ? "Saving expense…"
                  : id
                    ? "Save changes"
                    : "Submit expense"}
              </button>
            </div>
          </fieldset>
        </form>
        <aside className="card p-6">
          <span className="mb-4 flex size-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
            <Check size={22} />
          </span>
          <h2 className="font-semibold">A smooth path to approval</h2>
          <ol className="mt-5 space-y-5">
            {[
              "Attach one readable receipt. Images fill in the details.",
              "Check the details and add the business purpose.",
              "Your manager reviews the request.",
            ].map((text, index) => (
              <li
                className="flex gap-3 text-sm leading-6 text-slate-500"
                key={text}
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-medium tabular-nums text-slate-500">
                  {index + 1}
                </span>
                {text}
              </li>
            ))}
          </ol>
          <p className="mt-6 border-t border-slate-100 pt-4 text-xs leading-6 text-slate-400">
            All expenses are recorded in Saudi Riyal ({CURRENCY}). Keep the
            original receipt for your records.
          </p>
        </aside>
      </div>
    </>
  );
}
