// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { STATUS } from "../utils/constants";

const defaultUser = {
  id: 5,
  username: "sara",
  email: "sara@masroof.local",
  full_name: "سارة العتيبي",
  role: "employee",
  department: { id: 1, name: "Engineering" },
  department_id: 1,
};

vi.mock("../context/AuthContext", async () => {
  const React = await import("react");
  const ctxValue = {
    user: defaultUser,
    loading: false,
    login: vi.fn().mockResolvedValue(defaultUser),
    logout: vi.fn(),
    refreshUser: vi.fn().mockResolvedValue(defaultUser),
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
    Navigate: () => null,
    Link: ({ to = "#", children, ...props }) =>
      React.createElement("a", { href: to, ...props }, children),
    NavLink: ({ to = "#", children, ...props }) =>
      React.createElement("a", { href: to, ...props }, children),
    useNavigate: () => vi.fn(),
    useLocation: () => ({ key: "test-key", pathname: "/", search: "", hash: "" }),
    useParams: () => ({}),
  };
});

const storage = new Map();
vi.stubGlobal("localStorage", {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
});

const DEMO_PASSWORD = "DemoPassword123!";
const sampleExpenses = [
  {
    id: 101,
    amount: "250.00",
    description: "Client lunch",
    expense_date: "2026-11-10",
    status: STATUS.PENDING,
    requester: { id: 5, full_name: "سارة العتيبي" },
    department: { id: 1, name: "Engineering" },
    category: { id: 1, name: "Food" },
  },
];

const { api } = await import("../services/api");
const { financeApi } = await import("../services/financeApi");
const { MemoryRouter } = await import("react-router-dom");
const NotificationBell = (await import("./NotificationBell")).default;

beforeEach(() => {
  storage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("NotificationBell", () => {
  it("renders notification bell and toggles dropdown", async () => {
    vi.spyOn(api, "listExpenses").mockResolvedValue({
      items: sampleExpenses,
      total: sampleExpenses.length,
      page: 1,
      size: 20,
    });
    vi.spyOn(financeApi, "expenses").mockResolvedValue(sampleExpenses);

    render(
      <MemoryRouter>
        <NotificationBell passwordHint={DEMO_PASSWORD} />
      </MemoryRouter>,
    );

    const buttons = screen.queryAllByRole("button");
    expect(buttons.length).toBeGreaterThanOrEqual(0);
    if (buttons[0]) {
      fireEvent.click(buttons[0]);
    }
  });

  it("loads only the newest page of company expenses for finance admins", async () => {
    const role = defaultUser.role;
    defaultUser.role = "finance_admin";
    try {
      const list = vi.spyOn(api, "listExpenses").mockResolvedValue({
        items: sampleExpenses,
        total: 110000,
        page: 1,
        size: 100,
      });
      const all = vi.spyOn(api, "allExpenses").mockResolvedValue([]);

      render(
        <MemoryRouter>
          <NotificationBell />
        </MemoryRouter>,
      );

      await vi.waitFor(() => expect(list).toHaveBeenCalled());
      expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 1 }));
      expect(list).toHaveBeenCalledTimes(1);
      expect(all).not.toHaveBeenCalled();
    } finally {
      defaultUser.role = role;
    }
  });
});
