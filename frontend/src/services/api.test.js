import { beforeEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import {
  CURRENCY,
  CATEGORIES,
  CONFIDENCE,
  DECISION,
  MAX_FILE_SIZE,
  STATUS,
  STORAGE_KEYS,
  isScannableReceipt,
  receiptType,
  validateReceipt,
} from "../utils/constants";
import { DEMO_PASSWORD } from "./mockData";

const storage = new Map();
vi.stubGlobal("localStorage", {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
});
vi.stubGlobal("window", new EventTarget());
const { api, getToken, readData, requestLogin, normalizeProfile } =
  await import("./api");
const login = (username = "sara") => api.login(username, DEMO_PASSWORD);
const payload = {
  amount: "245.50",
  category_id: 3,
  expense_date: "2026-11-15",
  description: "زيارة عمل إلى مقر العميل",
};

beforeEach(() => {
  storage.clear();
  api.logout();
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
  it("sends real login credentials as JSON", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "server-token" }),
    });
    try {
      await requestLogin("sara", "password");
      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toMatch(/\/auth\/login$/);
      expect(options.method).toBe("POST");
      expect(options.headers.get("Content-Type")).toBe("application/json");
      expect(options.body).toBe(
        JSON.stringify({ username: "sara", password: "password" }),
      );
    } finally {
      fetchMock.mockRestore();
    }
  });
  it("offers exactly the six standard expense categories", async () => {
    await login();
    expect((await api.categories()).map((category) => category.name)).toEqual([
      "Food",
      "Travel",
      "Transportation",
      "Office Supplies",
      "IT & Telecom",
      "Equipment & Maintenance",
    ]);
    expect(new Set(readData().map((expense) => expense.category.name))).toEqual(
      new Set(CATEGORIES),
    );
  });
  it("requires valid credentials, returns the profile, and clears the session on logout", async () => {
    await expect(api.login("sara", "incorrect")).rejects.toMatchObject({
      status: 401,
    });
    const user = await login();
    expect(user.full_name).toBe("سارة العتيبي");
    expect(getToken()).toBeTruthy();
    api.logout();
    expect(getToken()).toBeNull();
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
  });
  it("only exposes an employee’s own expenses and denies department access", async () => {
    await login();
    const result = await api.listExpenses({ view: "own", page: 1, size: 3 });
    expect(result).toMatchObject({ page: 1, size: 3 });
    expect(result.total).toBeGreaterThan(3);
    expect(result.items).toHaveLength(3);
    expect(result.items.every((expense) => expense.requester.id === 5)).toBe(
      true,
    );
    await expect(api.getExpense(102)).rejects.toMatchObject({ status: 403 });
    await expect(
      api.listExpenses({ view: "department" }),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("keeps managers’ employee view personal while showing their department queue", async () => {
    await login("khalid");
    const own = await api.allExpenses({ view: "own" });
    expect(own.every((entry) => entry.requester.id === 8)).toBe(true);
    const queue = await api.listExpenses({ status: STATUS.PENDING });
    expect(
      queue.items.every(
        (entry) => entry.status === STATUS.PENDING && entry.department.id === 2,
      ),
    ).toBe(true);
    expect(queue.total).toBe(7);
    await expect(
      api.updateExpense(101, { description: "Manager edit" }),
    ).rejects.toMatchObject({ status: 403 });
  });
  it("denies cross-department review even for a manager", async () => {
    await login("khalid");
    const expense = await api.getExpense(101);
    storage.set(
      STORAGE_KEYS.DATA,
      JSON.stringify([{ ...expense, department: { id: 9, name: "Sales" } }]),
    );
    await expect(api.decide(101, DECISION.APPROVE)).rejects.toMatchObject({
      status: 403,
    });
  });
});
describe("employee submission and receipts", () => {
  it("creates, partially updates, uploads, opens and deletes a request", async () => {
    await login();
    const created = await api.createExpense(payload);
    expect(created).toMatchObject({
      status: STATUS.PENDING,
      amount: "245.50",
      currency: CURRENCY,
      ai_analysis: null,
    });
    const edited = await api.updateExpense(created.id, {
      description: "Updated business purpose",
    });
    expect(edited.description).toBe("Updated business purpose");
    expect(edited.amount).toBe("245.50");
    const file = new File(["demo receipt"], "receipt.png", {
      type: "image/png",
    });
    const uploaded = await api.uploadReceipt(created.id, file);
    expect(uploaded.attachment_name).toBe("receipt.png");
    const receipt = await api.receipt(uploaded);
    expect(receipt.type).toBe("image/png");
    expect(receipt.url).toMatch(/^blob:/);
    URL.revokeObjectURL(receipt.url);
    await api.deleteExpense(created.id);
    await expect(api.getExpense(created.id)).rejects.toMatchObject({
      status: 404,
    });
  });
  it("rejects invalid amount, missing description and invalid dates", async () => {
    await login();
    for (const update of [
      { amount: "0" },
      { amount: "-1" },
      { amount: "NaN" },
      { amount: "1.001" },
      { description: "  " },
      { expense_date: "2099-01-01" },
      { expense_date: "2026-02-30" },
    ]) {
      await expect(
        api.createExpense({ ...payload, ...update }),
      ).rejects.toThrow();
    }
  });
  it("validates the single receipt type, nonempty content and size limit", () => {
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
  it("accepts WebP and JFIF receipts, including JFIF files the browser leaves untyped", () => {
    expect(
      validateReceipt({ name: "r.webp", type: "image/webp", size: 9 }),
    ).toBe("");
    expect(validateReceipt({ name: "r.jfif", type: "", size: 9 })).toBe("");
    expect(
      validateReceipt({ name: "r.jfif", type: "image/pjpeg", size: 9 }),
    ).toBe("");
    expect(receiptType({ name: "R.JFIF", type: "" })).toBe("image/jpeg");
    expect(isScannableReceipt({ name: "r.jfif", type: "" })).toBe(true);
    expect(isScannableReceipt({ name: "r.pdf", type: "application/pdf" })).toBe(
      false,
    );
    expect(
      validateReceipt({ name: "r.gif", type: "image/gif", size: 9 }),
    ).toBeTruthy();
  });
  it("does not allow changing or deleting approved requests", async () => {
    await login();
    await expect(api.updateExpense(105, payload)).rejects.toMatchObject({
      status: 409,
    });
    await expect(api.deleteExpense(106)).rejects.toMatchObject({ status: 409 });
  });
});
describe("receipt scanning", () => {
  const image = (name = "receipt.jfif", type = "", content = "jpeg") =>
    new File([content], name, { type });
  it("returns the documented scan shape in demo mode, with higher confidence when enhanced", async () => {
    await login();
    const first = await api.scanReceipt(image());
    expect(Object.keys(first).sort()).toEqual(
      [
        "category_confidence",
        "category_id",
        "confidence",
        "invoice_date",
        "merchant_name",
        "processing_seconds",
        "suggested_category",
        "total_amount",
      ].sort(),
    );
    expect(first.category_id).toBe(CATEGORIES.indexOf("Food") + 1);
    expect(first.confidence.total).toBe(CONFIDENCE.LOW);
    const enhanced = await api.scanReceipt(image(), { enhanced: true });
    expect(enhanced.confidence.total).toBe(CONFIDENCE.HIGH);
  });
  it("rejects PDFs, empty files and non-employees like the API", async () => {
    await login();
    await expect(
      api.scanReceipt(image("r.pdf", "application/pdf")),
    ).rejects.toMatchObject({ status: 415 });
    await expect(
      api.scanReceipt(image("r.png", "image/png", "")),
    ).rejects.toMatchObject({ status: 422 });
    await login("khalid");
    await expect(api.scanReceipt(image())).rejects.toMatchObject({
      status: 403,
    });
  });
});
describe("merchant name", () => {
  it("stores, keeps and clears the optional merchant name", async () => {
    await login();
    const created = await api.createExpense({
      ...payload,
      merchant_name: "  Al Tamimi Markets ",
    });
    expect(created.merchant_name).toBe("Al Tamimi Markets");
    const kept = await api.updateExpense(created.id, { description: "New" });
    expect(kept.merchant_name).toBe("Al Tamimi Markets");
    const cleared = await api.updateExpense(created.id, {
      merchant_name: null,
    });
    expect(cleared.merchant_name).toBeNull();
    await expect(
      api.createExpense({ ...payload, merchant_name: "x".repeat(256) }),
    ).rejects.toThrow();
  });
});
describe("manager decisions and append-only approval history", () => {
  it.each([DECISION.REJECT])(
    "requires a nonblank note for %s",
    async (decision) => {
      await login("khalid");
      await expect(api.decide(101, decision, "  ")).rejects.toThrow(/note/);
      expect((await api.getExpense(101)).status).toBe(STATUS.PENDING);
    },
  );
  it("approves once as the final decision and preserves existing history", async () => {
    await login("khalid");
    const before = await api.getExpense(101);
    const after = await api.decide(
      101,
      DECISION.APPROVE,
      "  Receipt verified.  ",
    );
    expect(after.status).toBe(STATUS.APPROVED);
    expect(after.approvals.slice(0, before.approvals.length)).toEqual(
      before.approvals,
    );
    expect(after.approvals.at(-1)).toMatchObject({
      decision: STATUS.APPROVED,
      note: "Receipt verified.",
    });
    await expect(
      api.decide(101, DECISION.REJECT, "Already reviewed"),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("allows editing while pending and makes rejection final across sessions", async () => {
    await login();
    const edited = await api.updateExpense(101, {
      description: "Updated business trip",
    });
    expect(edited.status).toBe(STATUS.PENDING);
    expect(edited.ai_analysis).toBeNull();
    await login("khalid");
    const rejected = await api.decide(
      101,
      DECISION.REJECT,
      "Duplicate request",
    );
    expect(rejected.status).toBe(STATUS.REJECTED);
    expect(rejected.approvals).toHaveLength(1);
    await login();
    await expect(api.updateExpense(101, payload)).rejects.toMatchObject({
      status: 409,
    });
    await expect(api.deleteExpense(101)).rejects.toMatchObject({ status: 409 });
  });
  it("prevents an employee from deciding and a manager from approving their own request", async () => {
    await login();
    await expect(api.decide(101, DECISION.APPROVE)).rejects.toMatchObject({
      status: 403,
    });
    await login("khalid");
    await expect(api.decide(112, DECISION.APPROVE)).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe("AI analysis (risk level + reasons)", () => {
  it("returns reasons with text_en only to the department manager and never a score", async () => {
    await login();
    const own = await api.getExpense(101);
    expect(own.ai_analysis).toBeNull();
    const ownList = await api.listExpenses({ view: "own" });
    expect(ownList.items.every((entry) => entry.ai_analysis === null)).toBe(
      true,
    );
    await login("khalid");
    const reviewed = await api.getExpense(101);
    expect(reviewed.ai_analysis.risk_level).toBe("high");
    expect(reviewed.ai_analysis).not.toHaveProperty("warnings");
    expect(reviewed.ai_analysis).not.toHaveProperty("anomaly_score");
    expect(reviewed.ai_analysis).not.toHaveProperty("score");
    expect(reviewed.ai_analysis.reasons.map((item) => item.code)).toContain(
      "possible_split_request",
    );
    for (const item of reviewed.ai_analysis.reasons)
      expect(Object.keys(item).sort()).toEqual(["code", "text_ar", "text_en"]);
  });
  it("flags both same-day requests of a possible split", async () => {
    await login("khalid");
    const { items } = await api.listExpenses({ status: STATUS.PENDING });
    const split = items.filter((entry) =>
      entry.ai_analysis?.reasons.some(
        (item) => item.code === "possible_split_request",
      ),
    );
    expect(split.map((entry) => entry.id).sort()).toEqual([101, 115]);
    expect(new Set(split.map((entry) => entry.expense_date)).size).toBe(1);
  });
  it("keeps the backend's risk order for the manager's pending queue", async () => {
    await login("khalid");
    const { items } = await api.listExpenses();
    const pending = items.filter((entry) => entry.status === STATUS.PENDING);
    expect(items.slice(0, pending.length)).toEqual(pending);
    expect(pending.map((entry) => entry.id)).toEqual([
      109, 101, 115, 103, 104, 112, 102,
    ]);
    const reviewed = items.slice(pending.length).map((entry) => entry.id);
    expect(reviewed).toEqual([...reviewed].sort((a, b) => b - a));
  });
  it("migrates saved demo data that still uses warnings and a score", async () => {
    const data = readData();
    data[0].ai_analysis = {
      anomaly_score: 0.74,
      risk_level: "High",
      warnings: ["Old warning"],
    };
    storage.set(STORAGE_KEYS.DATA, JSON.stringify(data));
    await login("khalid");
    const migrated = (await api.getExpense(data[0].id)).ai_analysis;
    expect(migrated).toEqual({
      risk_level: "high",
      reasons: [
        {
          code: "legacy_warning",
          text_en: "Old warning",
          text_ar: "",
        },
      ],
    });
    // The English warning must not be duplicated into the Arabic line.
    expect(migrated.reasons[0].text_ar).not.toBe(migrated.reasons[0].text_en);
  });
});
