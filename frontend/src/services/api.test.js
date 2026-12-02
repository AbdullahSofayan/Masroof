import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DECISION,
  MAX_FILE_SIZE,
  SCAN_TIMEOUT_MS,
  STATUS,
  isScannableReceipt,
  receiptType,
  validateReceipt,
} from "../utils/constants";

const storage = new Map();
vi.stubGlobal("localStorage", {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
});
vi.stubGlobal("window", new EventTarget());

const { api, getToken, requestLogin, normalizeProfile } = await import("./api");

function mockResponse(data, { status = 200, blob = null } = {}) {
  const ok = status >= 200 && status < 300;
  return {
    ok,
    status,
    json: async () => data,
    blob: async () => blob ?? new Blob([JSON.stringify(data)]),
  };
}

beforeEach(() => {
  storage.clear();
  api.logout();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("backend role names", () => {
  it("maps finance_admin to the frontend's finance role", () => {
    expect(normalizeProfile({ id: 1, role: "finance_admin" })).toEqual({
      id: 1,
      role: "finance",
    });
    expect(normalizeProfile({ id: 2, role: "manager" }).role).toBe("manager");
    expect(normalizeProfile(null)).toBeNull();
  });
});

describe("authentication and permission scoping", () => {
  it("sends real login credentials as JSON and fetches /auth/me", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockResponse({ access_token: "server-token" }))
      .mockResolvedValueOnce(
        mockResponse({
          id: 5,
          username: "sara",
          full_name: "سارة العتيبي",
          role: "employee",
          department_id: 1,
        }),
      );

    const user = await api.login("sara", "password");
    expect(user.full_name).toBe("سارة العتيبي");
    expect(getToken()).toBe("server-token");

    const [loginUrl, loginOptions] = fetchMock.mock.calls[0];
    expect(loginUrl).toMatch(/\/auth\/login$/);
    expect(loginOptions.method).toBe("POST");
    expect(loginOptions.headers.get("Content-Type")).toBe("application/json");
    expect(loginOptions.body).toBe(
      JSON.stringify({ username: "sara", password: "password" }),
    );

    const [meUrl, meOptions] = fetchMock.mock.calls[1];
    expect(meUrl).toMatch(/\/auth\/me$/);
    expect(meOptions.headers.get("Authorization")).toBe("Bearer server-token");

    api.logout();
    expect(getToken()).toBeNull();
  });

  it("supports direct requestLogin helper", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockResponse({ access_token: "jwt-tok" }));
    const res = await requestLogin("admin", "secret");
    expect(res.access_token).toBe("jwt-tok");
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/auth\/login$/);
  });

  it("rejects invalid credentials with 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      mockResponse(
        { detail: "Incorrect username/email or password" },
        { status: 401 },
      ),
    );
    await expect(api.login("sara", "bad")).rejects.toMatchObject({
      status: 401,
    });
  });

  it("fetches categories from /categories", async () => {
    const categories = [
      { id: 1, name: "Food" },
      { id: 2, name: "Travel" },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      mockResponse(categories),
    );
    await expect(api.categories()).resolves.toEqual(categories);
  });

  it("lists expenses with capitalized status query and filters view='own' for managers", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    fetchMock
      .mockResolvedValueOnce(
        mockResponse({
          items: [
            { id: 10, requester: { id: 5 }, status: "pending" },
            { id: 11, requester: { id: 8 }, status: "pending" },
          ],
          total: 2,
          page: 1,
          size: 100,
        }),
      )
      .mockResolvedValueOnce(
        mockResponse({ id: 8, username: "khalid", role: "manager" }),
      )
      .mockResolvedValueOnce(
        mockResponse({
          items: [
            { id: 10, requester: { id: 5 }, status: "pending" },
            { id: 11, requester: { id: 8 }, status: "pending" },
          ],
          total: 2,
          page: 1,
          size: 100,
        }),
      );

    const deptPage = await api.listExpenses({
      page: 1,
      size: 20,
      status: "pending",
    });
    expect(deptPage.total).toBe(2);
    expect(fetchMock.mock.calls[0][0]).toContain(
      "/expenses?page=1&size=20&status=Pending",
    );

    const ownPage = await api.listExpenses({ view: "own", page: 1, size: 10 });
    expect(ownPage.total).toBe(1);
    expect(ownPage.items).toEqual([
      { id: 11, requester: { id: 8 }, status: "pending" },
    ]);
  });
});

describe("expenses, receipts, and decisions", () => {
  it("creates, updates, uploads, downloads, and deletes expenses against backend endpoints", async () => {
    const createdExpense = {
      id: 42,
      amount: "245.50",
      category_id: 3,
      expense_date: "2026-11-15",
      description: "زيارة عمل",
      status: "pending",
      ai_analysis: null,
    };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockResponse(createdExpense, { status: 201 }))
      .mockResolvedValueOnce(
        mockResponse({ ...createdExpense, description: "محدث" }),
      )
      .mockResolvedValueOnce(
        mockResponse({
          ...createdExpense,
          attachment_url: "/expenses/42/attachment",
        }),
      )
      .mockResolvedValueOnce(
        mockResponse(null, {
          status: 200,
          blob: new Blob(["png-bytes"], { type: "image/png" }),
        }),
      )
      .mockResolvedValueOnce(mockResponse(null, { status: 204 }));

    const created = await api.createExpense({
      amount: "245.50",
      category_id: 3,
      expense_date: "2026-11-15",
      description: " زيارة عمل ",
    });
    expect(created.id).toBe(42);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).description).toBe(
      "زيارة عمل",
    );

    const updated = await api.updateExpense(42, { description: "محدث" });
    expect(updated.description).toBe("محدث");
    expect(fetchMock.mock.calls[1][1].method).toBe("PATCH");

    const file = new File(["png-bytes"], "receipt.png", { type: "image/png" });
    const uploaded = await api.uploadReceipt(42, file);
    expect(uploaded.attachment_url).toBe("/expenses/42/attachment");
    expect(fetchMock.mock.calls[2][0]).toMatch(/\/expenses\/42\/attachment$/);
    expect(fetchMock.mock.calls[2][1].body).toBeInstanceOf(FormData);

    const receipt = await api.receipt(uploaded);
    expect(receipt.url).toMatch(/^blob:/);
    URL.revokeObjectURL(receipt.url);

    await api.deleteExpense(42);
    expect(fetchMock.mock.calls[4][1].method).toBe("DELETE");
  });

  it("validates expense payload and receipt files", async () => {
    await expect(
      api.createExpense({
        amount: "0",
        category_id: 1,
        expense_date: "2026-11-15",
        description: "Test",
      }),
    ).rejects.toThrow();

    await expect(
      api.createExpense({
        amount: "10",
        category_id: 1,
        expense_date: "2099-01-01",
        description: "Future",
      }),
    ).rejects.toThrow();

    expect(validateReceipt(null)).toBeTruthy();
    expect(validateReceipt({ type: "image/svg+xml", size: 20 })).toBeTruthy();
    expect(validateReceipt({ type: "application/pdf", size: 0 })).toBeTruthy();
    expect(
      validateReceipt({ type: "image/png", size: MAX_FILE_SIZE + 1 }),
    ).toBeTruthy();
    expect(
      validateReceipt({ type: "application/pdf", size: MAX_FILE_SIZE }),
    ).toBe("");
  });

  it("supports JFIF receipts and gives receipt scans the OCR timeout", async () => {
    const file = new File(["jpeg-bytes"], "receipt.jfif", { type: "" });
    expect(receiptType(file)).toBe("image/jpeg");
    expect(isScannableReceipt(file)).toBe(true);

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockResponse({ total_amount: 12 }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await api.scanReceipt(file, { enhanced: true });

    expect(fetchMock.mock.calls[0][0]).toMatch(/\/receipts\/scan$/);
    expect(fetchMock.mock.calls[0][1].body).toBeInstanceOf(FormData);
    expect(fetchMock.mock.calls[0][1].body.get("enhanced")).toBe("true");
    expect(timeout).toHaveBeenCalledWith(SCAN_TIMEOUT_MS);
  });

  it("calls /approve and /reject endpoints and enforces note rules", async () => {
    await expect(api.decide(101, DECISION.REJECT, "  ")).rejects.toThrow(
      /note/,
    );

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        mockResponse({ id: 101, status: STATUS.APPROVED }),
      )
      .mockResolvedValueOnce(
        mockResponse({ id: 101, status: STATUS.REJECTED }),
      );

    const approved = await api.decide(101, DECISION.APPROVE, "Verified");
    expect(approved.status).toBe(STATUS.APPROVED);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/expenses\/101\/approve$/);

    const rejected = await api.decide(101, DECISION.REJECT, "Missing details");
    expect(rejected.status).toBe(STATUS.REJECTED);
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/expenses\/101\/reject$/);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      reason: "Missing details",
      note: "Missing details",
    });
  });
});
