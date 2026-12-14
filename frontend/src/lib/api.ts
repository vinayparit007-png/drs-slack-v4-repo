// Thin fetch wrapper. In dev, Vite proxies /api → backend so no base URL is
// needed. In production the frontend and backend are separate deployments
// (e.g. separate Railway services), so VITE_API_URL must point at the
// backend's origin — see aiService.ts for the same pattern.

const API_BASE = import.meta.env.VITE_API_URL || '';
const TOKEN_KEY = 'drs-slack-token';

/** JSON error body the backend sends on a non-2xx response. */
export interface ApiErrorBody {
  error?: string;
  message?: string;
  raw?: string;
  [key: string]: unknown;
}

/** Thrown for any non-2xx response; carries the status and parsed body. */
export class ApiError extends Error {
  readonly status: number;
  readonly data: ApiErrorBody | null;

  constructor(message: string, status: number, data: ApiErrorBody | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.data = data;
  }
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}
export function setToken(t: string | null): void {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}/api${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  // Attempt to parse JSON either way; some endpoints return JSON on error too.
  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
  }

  if (!res.ok) {
    const errBody = (data ?? null) as ApiErrorBody | null;
    throw new ApiError(errBody?.message || errBody?.error || `HTTP ${res.status}`, res.status, errBody);
  }
  return data as T;
}

/**
 * Typed API client. The type parameter is the expected response body —
 * the backend's JSON shape for that route (see types.ts).
 */
export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
};

/** Best-effort message from anything thrown (ApiError, Error, or other). */
export function errorMessage(err: unknown, fallback = 'Something went wrong.'): string {
  return err instanceof Error && err.message ? err.message : fallback;
}
