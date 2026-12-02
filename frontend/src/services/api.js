import {
  API_PAGE_SIZE,
  DECISION_STATUS,
  DECISIONS_REQUIRING_NOTE,
  DESCRIPTION_MAX_LENGTH,
  NOTE_MAX_LENGTH,
  SCAN_TIMEOUT_MS,
  SESSION_EXPIRED_EVENT,
  STORAGE_KEYS,
  validateReceipt,
} from "../utils/constants";
import { today } from "../utils/formatters";

export const API_URL = import.meta.env.VITE_API_URL || "/api";
export const USE_MOCK = false;

export class ApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const storage = globalThis.localStorage;
let token = storage?.getItem(STORAGE_KEYS.TOKEN) ?? null;

export function setToken(value) {
  if (value) {
    storage?.setItem(STORAGE_KEYS.TOKEN, value);
  } else {
    storage?.removeItem(STORAGE_KEYS.TOKEN);
  }
  token = value;
}

export const getToken = () => token;

function expireSession() {
  setToken(null);
  if (typeof globalThis.window?.dispatchEvent === "function") {
    globalThis.window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
}

export async function request(
  path,
  { method = "GET", body, raw = false, timeout = 20000 } = {},
) {
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (body && !(body instanceof FormData) && !(body instanceof URLSearchParams)) {
    headers.set("Content-Type", "application/json");
  }

  let response;
  try {
    response = await fetch(`${API_URL.replace(/\/$/, "")}${path}`, {
      method,
      headers,
      body:
        body instanceof FormData || body instanceof URLSearchParams
          ? body
          : body !== undefined
            ? JSON.stringify(body)
            : undefined,
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    throw new ApiError(
      error?.name === "TimeoutError"
        ? "The server took too long to respond. Please try again."
        : "Unable to reach the server. Check your connection and try again.",
      0,
    );
  }

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const message = Array.isArray(data.detail)
      ? data.detail
          .map((item) => `${item.loc?.at(-1) || "Request"}: ${item.msg}`)
          .join("; ")
      : data.detail || data.message || "The request could not be completed.";
    if (response.status === 401 && path !== "/auth/login") expireSession();
    throw new ApiError(message, response.status);
  }

  if (raw) return response.blob();
  if (response.status === 204) return null;
  return response.json();
}
const ROLE_ALIASES = Object.freeze({ finance_admin: "finance" });

export function normalizeProfile(profile) {
  if (!profile) return profile;
  return { ...profile, role: ROLE_ALIASES[profile.role] || profile.role };
}

export function requestLogin(username, password) {
  return request("/auth/login", {
    method: "POST",
    body: { username, password },
  });
}

function normalizeStatusParam(status) {
  if (!status) return "";
  const cleaned = String(status).trim().toLowerCase();
  return cleaned ? cleaned[0].toUpperCase() + cleaned.slice(1) : "";
}

function validateExpensePayload(payload, { partial = false } = {}) {
  if (!partial || payload.amount !== undefined) {
    if (
      payload.amount === null ||
      !Number.isFinite(Number(payload.amount)) ||
      Number(payload.amount) <= 0 ||
      !/^\d+(\.\d{1,2})?$/.test(String(payload.amount).trim())
    ) {
      throw new ApiError(
        "Enter a positive amount with no more than two decimal places.",
      );
    }
  }
  if (!partial || payload.category_id !== undefined) {
    if (
      payload.category_id === null ||
      !Number.isInteger(Number(payload.category_id)) ||
      Number(payload.category_id) <= 0
    ) {
      throw new ApiError("Choose a valid expense category.");
    }
  }
  if (!partial || payload.description !== undefined) {
    if (
      typeof payload.description !== "string" ||
      !payload.description.trim() ||
      payload.description.trim().length > DESCRIPTION_MAX_LENGTH
    ) {
      throw new ApiError("Enter a description within the character limit.");
    }
  }
  if (!partial || payload.expense_date !== undefined) {
    const dateStr = String(payload.expense_date || "");
    const parsed = new Date(`${dateStr}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) ||
      Number.isNaN(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== dateStr ||
      dateStr > today()
    ) {
      throw new ApiError(
        "Choose a valid expense date that is not in the future.",
      );
    }
  }
}

function sanitizeExpensePatch(payload = {}) {
  const allowedKeys = [
    "amount",
    "category_id",
    "description",
    "merchant_name",
    "expense_date",
  ];
  const nonNullRequired = new Set([
    "amount",
    "category_id",
    "description",
    "expense_date",
  ]);
  const patch = {};
  for (const key of allowedKeys) {
    if (payload[key] === undefined) continue;
    if (payload[key] === null && nonNullRequired.has(key)) continue;
    patch[key] =
      key === "description" && typeof payload[key] === "string"
        ? payload[key].trim()
        : payload[key];
  }
  return patch;
}

export const api = {
  async login(username, password) {
    const result = await requestLogin(username, password);
    setToken(result.access_token);
    try {
      return await api.me();
    } catch (error) {
      setToken(null);
      throw error;
    }
  },

  async register(payload) {
    return request("/auth/register", { method: "POST", body: payload });
  },

  async me() {
    return normalizeProfile(await request("/auth/me"));
  },

  logout() {
    setToken(null);
  },

  async categories() {
    return request("/categories");
  },

  async departments() {
    return request("/departments");
  },

  async listExpenses({
    page = 1,
    size = API_PAGE_SIZE,
    status = "",
    view = "department",
  } = {}) {
    if (view === "own") {
      const user = await api.me();
      const all = await api.allExpenses({ status, view: "department" });
      const own = all.filter(
        (entry) => (entry.requester?.id ?? entry.requester_id) === user.id,
      );
      return {
        items: own.slice((page - 1) * size, page * size),
        total: own.length,
        page,
        size,
      };
    }

    const query = new URLSearchParams({ page, size });
    const normalizedStatus = normalizeStatusParam(status);
    if (normalizedStatus) query.set("status", normalizedStatus);
    return request(`/expenses?${query}`);
  },

  async allExpenses(options = {}) {
    let page = 1;
    const items = [];
    let result;
    do {
      result = await api.listExpenses({
        ...options,
        page,
        size: API_PAGE_SIZE,
      });
      items.push(...(result.items || []));
      page += 1;
    } while ((result.items?.length || 0) > 0 && items.length < result.total);
    return items;
  },

  async getExpense(id) {
    return request(`/expenses/${id}`);
  },

  async createExpense(payload) {
    validateExpensePayload(payload, { partial: false });
    const body = {
      ...payload,
      amount: String(payload.amount).trim(),
      category_id: Number(payload.category_id),
      description: payload.description.trim(),
    };
    return request("/expenses", { method: "POST", body });
  },

  async updateExpense(id, payload) {
    const patch = sanitizeExpensePatch(payload);
    validateExpensePayload(patch, { partial: true });
    if (patch.amount !== undefined) patch.amount = String(patch.amount).trim();
    if (patch.category_id !== undefined) {
      patch.category_id = Number(patch.category_id);
    }
    return request(`/expenses/${id}`, { method: "PATCH", body: patch });
  },

  async deleteExpense(id) {
    return request(`/expenses/${id}`, { method: "DELETE" });
  },

  async uploadReceipt(id, file) {
    const error = validateReceipt(file);
    if (error) throw new ApiError(error);
    const body = new FormData();
    body.append("file", file);
    const updated = await request(`/expenses/${id}/attachment`, {
      method: "POST",
      body,
    });
    return {
      ...updated,
      attachment_name: updated.attachment_name || file.name,
      attachment_type: updated.attachment_type || file.type,
    };
  },

  async scanReceipt(file, { enhanced = false } = {}) {
    const error = validateReceipt(file);
    if (error) throw new ApiError(error);
    const body = new FormData();
    body.append("file", file);
    body.append("enhanced", String(Boolean(enhanced)));
    return request("/receipts/scan", {
      method: "POST",
      body,
      timeout: SCAN_TIMEOUT_MS,
    });
  },

  async receipt(expense) {
    const expenseId = expense?.id ?? expense;
    const blob = await request(`/expenses/${expenseId}/attachment`, {
      raw: true,
    });
    return {
      url: URL.createObjectURL(blob),
      type: blob.type,
      name: expense?.attachment_name || `receipt-${expenseId}`,
    };
  },

  async decide(id, decision, note = "") {
    if (!Object.hasOwn(DECISION_STATUS, decision)) {
      throw new ApiError("Invalid decision.");
    }
    const trimmed = String(note ?? "").trim();
    if (DECISIONS_REQUIRING_NOTE.includes(decision) && !trimmed) {
      throw new ApiError(
        "Add a note for the employee before submitting this decision.",
      );
    }
    if (String(note ?? "").length > NOTE_MAX_LENGTH) {
      throw new ApiError("The note exceeds the character limit.");
    }

    if (decision === "reject") {
      return request(`/expenses/${id}/reject`, {
        method: "POST",
        body: { reason: trimmed, note: trimmed },
      });
    }

    return request(`/expenses/${id}/approve`, {
      method: "POST",
      body: { note: trimmed || null },
    });
  },

  async listUsers({ skip = 0, limit = 100 } = {}) {
    const query = new URLSearchParams({ skip, limit });
    const users = await request(`/users?${query}`);
    return Array.isArray(users) ? users.map(normalizeProfile) : [];
  },

  async getUser(userId) {
    return normalizeProfile(await request(`/users/${userId}`));
  },

  async createUser(payload) {
    return normalizeProfile(
      await request("/users", { method: "POST", body: payload }),
    );
  },

  async updateUser(userId, payload) {
    return normalizeProfile(
      await request(`/users/${userId}`, { method: "PATCH", body: payload }),
    );
  },

  async deleteUser(userId) {
    return request(`/users/${userId}`, { method: "DELETE" });
  },
};
