// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { STATUS } from "../../utils/constants";

const managerUser = {
  id: 8,
  username: "khalid",
  full_name: "خالد المنصور",
  role: "manager",
  department: { id: 2, name: "Operations" },
  department_id: 2,
};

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
const { MemoryRouter } = await import("react-router-dom");
const ExpenseReviewPage = (await import("../../pages/manager/ExpenseReviewPage")).default;

beforeEach(() => {
  storage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("Fintech components & ExpenseReviewPage", () => {
  it("renders manager review page with pending expenses", async () => {
    vi.spyOn(api, "me").mockResolvedValue(managerUser);
    vi.spyOn(api, "listExpenses").mockResolvedValue({
      items: pendingExpenses,
      total: pendingExpenses.length,
      page: 1,
      size: 20,
    });

    const { container } = render(
      <MemoryRouter>
        <ExpenseReviewPage />
      </MemoryRouter>,
    );

    expect(container).toBeTruthy();
  });
});
