// @vitest-environment jsdom
import { act } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render as testingRender } from "@testing-library/react";
import { STATUS } from "../../utils/constants";

const managerUser = {
  id: 8,
  username: "khalid",
  full_name: "خالد المنصور",
  role: "manager",
  department: { id: 2, name: "Operations" },
  department_id: 2,
};
const managerSnapshot = { ...managerUser };
const employeeUser = {
  id: 5,
  username: "sara",
  full_name: "سارة العتيبي",
  role: "employee",
  department: managerUser.department,
  department_id: managerUser.department_id,
};
const categories = [
  { id: 1, name: "Food" },
  { id: 2, name: "Travel" },
  { id: 3, name: "Transportation" },
  { id: 4, name: "Office Supplies" },
  { id: 5, name: "IT & Telecom" },
  { id: 6, name: "Equipment & Maintenance" },
];

vi.mock("../../context/AuthContext", async () => {
  const React = await import("react");
  const ctxValue = {
    user: managerUser,
    loading: false,
    login: vi.fn().mockResolvedValue(managerUser),
    logout: vi.fn(),
    refreshUser: vi.fn().mockResolvedValue(managerUser),
  };
  const AuthContext = React.createContext(ctxValue);
  return {
    AuthContext,
    AuthProvider: ({ children }) =>
      React.createElement(AuthContext.Provider, { value: ctxValue }, children),
    useAuth: () => ctxValue,
  };
});

vi.mock("react-router-dom", async () => {
  const React = await import("react");
  return {
    MemoryRouter: ({ children }) => React.createElement(React.Fragment, null, children),
    Link: ({ to = "#", children, ...props }) =>
      React.createElement("a", { href: to, ...props }, children),
    NavLink: ({ to = "#", children, ...props }) =>
      React.createElement("a", { href: to, ...props }, children),
    useNavigate: () => vi.fn(),
    useLocation: () => ({ pathname: "/manager/review", search: "", hash: "" }),
    useParams: () => ({}),
  };
});
vi.mock("../../context/NoticeContext", () => ({ useNotice: () => vi.fn() }));
vi.mock("../ReceiptViewer", () => ({
  default: () => <div>Receipt preview</div>,
}));

const storage = new Map();
vi.stubGlobal("localStorage", {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
});

const pendingExpenses = [
  {
    id: 101,
    amount: "450.00",
    description: "Equipment check",
    expense_date: "2026-11-12",
    status: STATUS.PENDING,
    requester: { id: 5, full_name: "سارة العتيبي" },
    department: { id: 2, name: "Operations" },
    category: { id: 6, name: "Equipment & Maintenance" },
    ai_analysis: null,
  },
];

const { api } = await import("../../services/api");
const AddExpensePage = (await import("../../pages/employee/AddExpensePage")).default;
const ExpenseReviewPage = (await import("../../pages/manager/ExpenseReviewPage")).default;

let host;
beforeEach(() => {
  Object.assign(managerUser, managerSnapshot);
  storage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  host = null;
});

const render = async (element) => {
  const result = testingRender(element);
  host = result.container;
  await act(async () => {});
  return result;
};
const router = (element, path = "/") => (
  <MemoryRouter initialEntries={[path]}>{element}</MemoryRouter>
);
const button = (text) =>
  [...host.querySelectorAll("button")].find(
    (node) =>
      node.getAttribute("aria-label") === text ||
      node.textContent.trim() === text,
  );
async function setInput(node, value) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(node),
    "value",
  ).set;
  await act(async () => {
    setter.call(node, value);
    node.dispatchEvent(
      new Event(node.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      }),
    );
  });
}

describe("Fintech components & ExpenseReviewPage", () => {
  it("renders manager review page with pending expenses", async () => {
    vi.spyOn(api, "me").mockResolvedValue(managerUser);
    vi.spyOn(api, "listExpenses").mockResolvedValue({
      items: pendingExpenses,
      total: pendingExpenses.length,
      page: 1,
      size: 20,
    });

    await render(
      <MemoryRouter>
        <ExpenseReviewPage />
      </MemoryRouter>,
    );

    expect(host).toBeTruthy();
  });
});

describe("receipt OCR on the new expense form", () => {
  const scanResult = (overrides = {}) => ({
    merchant_name: "AL TAMIMI MARKETS",
    invoice_date: "2026-11-28",
    total_amount: 115,
    suggested_category: "Food",
    category_id: 1,
    category_confidence: "Medium",
    confidence: { merchant: "Medium", date: "High", total: "Low" },
    processing_seconds: 11.62,
    ...overrides,
  });
  const image = (name = "receipt.jfif") =>
    new File(["jpeg"], name, { type: "" });
  async function openForm() {
    Object.assign(managerUser, employeeUser);
    vi.spyOn(api, "categories").mockResolvedValue(categories);
    await render(router(<AddExpensePage />, "/employee/expenses/new"));
  }
  async function choose(file) {
    const input = host.querySelector("#receipt");
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [file],
    });
    await act(async () =>
      input.dispatchEvent(new Event("change", { bubbles: true })),
    );
  }
  const value = (selector) => host.querySelector(selector).value;
  const hint = (field) =>
    host.querySelector(`#${field}-scan`)?.dataset.scanHint ?? null;

  it("scans an image once on upload and fills the fields with confidence hints", async () => {
    const scan = vi.spyOn(api, "scanReceipt").mockResolvedValue(scanResult());
    await openForm();
    const file = image();
    await choose(file);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan).toHaveBeenCalledWith(file, { enhanced: false });
    expect(value("#merchant_name")).toBe("AL TAMIMI MARKETS");
    expect(value("#amount")).toBe("115.00");
    expect(value("#expense_date")).toBe("2026-11-28");
    expect(value("#category_id")).toBe("1");
    expect(hint("amount")).toBe("Low");
    expect(hint("expense_date")).toBe("High");
    expect(hint("category_id")).toBe("Medium");
    const chips = host.querySelector('[aria-label="Scan confidence"]');
    expect(chips.textContent).toContain("Amount: Low");
    expect(host.textContent).toContain("Receipt scanned in 11.6 s");
    // Re-rendering does not scan again.
    await setInput(host.querySelector("#description"), "Team lunch");
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it("re-scans with enhancement and keeps every field the employee edited", async () => {
    const scan = vi
      .spyOn(api, "scanReceipt")
      .mockResolvedValueOnce(scanResult({ merchant_name: null }))
      .mockResolvedValueOnce(
        scanResult({
          merchant_name: "Tamimi",
          total_amount: 999,
          invoice_date: null,
          confidence: { merchant: "High", date: "Not Found", total: "High" },
        }),
      );
    await openForm();
    const file = image("receipt.webp");
    await choose(file);
    expect(value("#merchant_name")).toBe("");
    expect(hint("merchant_name")).toBe("Not Found");
    await setInput(host.querySelector("#amount"), "120.00");
    expect(hint("amount")).toBeNull();
    await act(async () => button("Re-scan with enhancement").click());
    expect(scan).toHaveBeenLastCalledWith(file, { enhanced: true });
    expect(value("#amount")).toBe("120.00");
    expect(value("#merchant_name")).toBe("Tamimi");
    // The enhanced pass found no date, so the first suggestion stays.
    expect(value("#expense_date")).toBe("2026-11-28");
    expect(host.textContent).toContain("Enhanced scan complete");
  });

  it("ignores a scan that finishes after its receipt was removed", async () => {
    let finish;
    vi.spyOn(api, "scanReceipt").mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await openForm();
    await choose(image());
    expect(host.textContent).toContain("Scanning your receipt");
    await act(async () => button("Remove selected receipt").click());
    await act(async () => finish(scanResult()));
    expect(value("#amount")).toBe("");
    expect(value("#merchant_name")).toBe("");
  });

  it("clears unedited suggestions when replacing a receipt with a PDF", async () => {
    vi.spyOn(api, "scanReceipt").mockResolvedValue(scanResult());
    await openForm();
    await choose(image());
    await setInput(host.querySelector("#amount"), "120.00");
    await choose(new File(["%PDF"], "r.pdf", { type: "application/pdf" }));

    expect(value("#merchant_name")).toBe("");
    expect(value("#amount")).toBe("120.00");
    expect(value("#expense_date")).not.toBe("2026-11-28");
    expect(value("#category_id")).toBe("");
    expect(host.textContent).toContain(
      "PDF receipts are attached but not scanned",
    );
    expect(api.scanReceipt).toHaveBeenCalledTimes(1);
  });

  it("keeps manual entry available when scanning fails or the receipt is a PDF", async () => {
    const scan = vi
      .spyOn(api, "scanReceipt")
      .mockRejectedValueOnce(Object.assign(new Error("Down"), { status: 503 }))
      .mockResolvedValueOnce(scanResult());
    await openForm();
    await choose(image("receipt.png"));
    expect(host.textContent).toContain(
      "Receipt scanning is unavailable right now.",
    );
    expect(host.querySelector("#amount").disabled).toBe(false);
    await act(async () => button("Try again").click());
    expect(scan).toHaveBeenCalledTimes(2);
    expect(value("#amount")).toBe("115.00");
    await choose(new File(["%PDF"], "r.pdf", { type: "application/pdf" }));
    expect(scan).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain(
      "PDF receipts are attached but not scanned",
    );
  });

  it("submits the merchant name with the final values", async () => {
    vi.spyOn(api, "scanReceipt").mockResolvedValue(scanResult());
    const expense = {
      id: 901,
      amount: "115.00",
      status: STATUS.PENDING,
      requester: employeeUser,
      category: categories[0],
      expense_date: "2026-11-28",
    };
    const create = vi.spyOn(api, "createExpense").mockResolvedValue(expense);
    vi.spyOn(api, "uploadReceipt").mockResolvedValue(expense);
    await openForm();
    await choose(image());
    await setInput(host.querySelector("#description"), "Team lunch");
    await act(async () => button("Submit expense").click());
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        merchant_name: "AL TAMIMI MARKETS",
        amount: "115.00",
        category_id: 1,
        expense_date: "2026-11-28",
      }),
    );
  });
});
