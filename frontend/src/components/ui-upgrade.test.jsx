// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { CATEGORIES, CURRENCY, STATUS } from "../utils/constants";

vi.mock("../context/AuthContext", async () => {
  const React = await import("react");
  const ctxValue = {
    user: null,
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
    refreshUser: vi.fn(),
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
    useLocation: () => ({ key: "login-key", pathname: "/login", search: "", hash: "" }),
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
const { api } = await import("../services/api");
const { MemoryRouter } = await import("react-router-dom");
const LoginPage = (await import("../pages/LoginPage")).default;

beforeEach(() => {
  storage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("UI upgrade smoke tests", () => {
  it("renders LoginPage with standard categories and currency constants", () => {
    vi.spyOn(api, "categories").mockResolvedValue(
      CATEGORIES.map((name, idx) => ({ id: idx + 1, name })),
    );

    const { container } = render(
      <MemoryRouter>
        <LoginPage demoPassword={DEMO_PASSWORD} />
      </MemoryRouter>,
    );

    expect(CURRENCY).toBe("SAR");
    expect(STATUS.PENDING).toBe("pending");
    expect(container).toBeTruthy();
  });
});
