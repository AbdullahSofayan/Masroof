// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const sampleProfile = {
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
    user: sampleProfile,
    loading: false,
    login: vi.fn().mockResolvedValue(sampleProfile),
    logout: vi.fn(),
    refreshUser: vi.fn().mockResolvedValue(sampleProfile),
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
    useLocation: () => ({ key: "profile-key", pathname: "/profile", search: "", hash: "" }),
    useParams: () => ({}),
  };
});

const storage = new Map();
vi.stubGlobal("localStorage", {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
});

const { api } = await import("../services/api");
const { MemoryRouter } = await import("react-router-dom");
const ProfilePage = (await import("./ProfilePage")).default;

beforeEach(() => {
  storage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("ProfilePage", () => {
  it("renders profile details when authenticated", async () => {
    vi.spyOn(api, "me").mockResolvedValue(sampleProfile);

    const { container } = render(
      <MemoryRouter>
        <ProfilePage />
      </MemoryRouter>,
    );

    expect(container.textContent).toContain("سارة العتيبي");
  });
});
