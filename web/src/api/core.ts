// Minimal fetch wrapper for the CloudBank JSON API. All requests are
// same-origin and send cookies (session auth, added in a later milestone).

import { saveFile, saveFromServer } from "../saveFile";

/** The reconciled transactions a change touches: how many, and where. */
export interface ReconciledCount {
  count: number;
  accounts: { id: number; name: string; count: number }[];
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    /** The server's error code (e.g. "demo_limit"), when it sent one. */
    public readonly code?: string,
    /** What a change refused by its `known` count (reconciledLimit) touches. */
    public readonly reconciled?: ReconciledCount,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The query parameter the service worker lets through to the network. */
export const REAUTH_PARAM = "reauth";
const REAUTH_AT = "cb-proxy-reauth";

/**
 * A sign-in proxy in front of CloudBank (Authelia forward-auth, #774) answers
 * the API with its own 401 once its session ends. The service worker serves
 * every page from its cache, so the browser would never visit the proxy's
 * portal again. Reload the page through the network instead, with a marker
 * the service worker skips, and let the proxy send it to the portal. At most
 * once every 30 seconds, so a proxy that keeps refusing shows the error
 * instead of reloading forever.
 */
export function reauthAtProxy(win: Window = window, now = () => Date.now()): boolean {
  try {
    const last = Number(win.sessionStorage.getItem(REAUTH_AT) ?? 0);
    if (now() - last < 30_000) return false;
    win.sessionStorage.setItem(REAUTH_AT, String(now()));
  } catch {
    return false;
  }
  const url = new URL(win.location.href);
  url.searchParams.set(REAUTH_PARAM, String(now()));
  win.location.assign(url.toString());
  return true;
}

/** Back from the proxy: drop the marker from the address bar. */
export function dropReauthParam(win: Window = window) {
  const url = new URL(win.location.href);
  if (!url.searchParams.has(REAUTH_PARAM)) return;
  url.searchParams.delete(REAUTH_PARAM);
  win.history.replaceState(win.history.state, "", url.toString());
}

function send(path: string, init?: RequestInit): Promise<Response> {
  return fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: {
      // A form sets its own multipart type, with the boundary.
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      "X-Requested-With": "XMLHttpRequest",
      ...(init?.headers ?? {}),
    },
  });
}

async function read<T>(res: Response): Promise<T> {
  if (!res.ok) {
    // statusText is empty over HTTP/2, and a proxy/CDN error (e.g. a 502 while a
    // slow upstream request is in flight) has an HTML body, not our JSON — so fall
    // back to a non-empty message rather than showing an empty error toast.
    let message = res.statusText || `Request failed (HTTP ${res.status})`;
    let code: string | undefined;
    let reconciled: ReconciledCount | undefined;
    try {
      const body = (await res.json()) as {
        error?: { message?: string; code?: string };
        reconciled?: ReconciledCount;
      };
      if (body?.error?.message) message = body.error.message;
      code = body?.error?.code;
      reconciled = body?.reconciled;
    } catch {
      // non-JSON error body; keep the fallback
    }
    // Every 401 CloudBank sends carries a code; one without came from the proxy.
    if (res.status === 401 && !code) reauthAtProxy();
    throw new ApiError(res.status, message, code, reconciled);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const request = async <T>(path: string, init?: RequestInit): Promise<T> =>
  read<T>(await send(path, init));

// A wallet's GETs answer 304 while nothing in it changed (#830). Their last
// answers and ETags are kept here, in memory only: the browser keeps none
// (no-store, #882), and signing out empties it. The oldest go past MAX_KEPT.
const VALIDATED = /^\/api\/v1\/wallets\/\d+\//;
const MAX_KEPT = 200;
const kept = new Map<string, { etag: string; body: unknown }>();
// Moves at each sign-out: an answer asked for before it is not kept after it.
let generation = 0;

/** Forgets every kept answer: at sign-out, for whoever signs in next. */
export function forgetAnswers() {
  kept.clear();
  generation++;
}

async function getValidated<T>(path: string): Promise<T> {
  if (!VALIDATED.test(path)) return request<T>(path);
  const asked = generation;
  const known = kept.get(path);
  const res = await send(path, known ? { headers: { "If-None-Match": known.etag } } : undefined);
  if (res.status === 304 && known) {
    // Used last: kept the longest.
    if (asked === generation) {
      kept.delete(path);
      kept.set(path, known);
    }
    return known.body as T;
  }
  if (asked === generation) kept.delete(path);
  const body = await read<T>(res);
  const etag = res.headers.get("ETag");
  if (etag && res.status === 200 && asked === generation) {
    kept.set(path, { etag, body });
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
  }
  return body;
}

// Told after every write to a wallet that succeeded (#831): queryClient.ts
// marks the wallet's data stale. The wallet itself counts (its settings filter
// bills and schedules); the POSTs that only compute an answer (a rule or
// pattern test, an import preview, an AI proposal or question) do not.
const WALLET_WRITE = /^\/api\/v1\/wallets\/\d+(\/|$)/;
const ONLY_READS =
  /\/(test|preview|transactions\/reconciled|ai\/(suggest-category|parse-entry|propose-categories|payee-cleanup|csv-mapping)|insights\/ask)$/;
const walletWriteListeners = new Set<() => void>();

/** Calls fn after each successful write to a wallet; returns the unsubscribe. */
export function onWalletWrite(fn: () => void): () => void {
  walletWriteListeners.add(fn);
  return () => walletWriteListeners.delete(fn);
}

async function write<T>(path: string, init: RequestInit): Promise<T> {
  const body = await request<T>(path, init);
  const route = path.split("?")[0];
  if (WALLET_WRITE.test(route) && !ONLY_READS.test(route))
    for (const fn of walletWriteListeners) fn();
  return body;
}

/** The server refuses the change if it touches more reconciled transactions than this. */
export const reconciledLimit = (known?: number): Record<string, string> | undefined =>
  known == null ? undefined : { "X-Reconciled-Limit": String(known) };

export const api = {
  get: <T>(path: string) => getValidated<T>(path),
  post: <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
    write<T>(path, { method: "POST", body: body ? JSON.stringify(body) : undefined, headers }),
  put: <T>(path: string, body?: unknown) =>
    write<T>(path, { method: "PUT", body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown, headers?: Record<string, string>) =>
    write<T>(path, { method: "PATCH", body: body ? JSON.stringify(body) : undefined, headers }),
  del: <T>(path: string, headers?: Record<string, string>) =>
    write<T>(path, { method: "DELETE", headers }),
  postForm: <T>(path: string, form: FormData) => write<T>(path, { method: "POST", body: form }),
  /** Sends a JSON file as it is, without reading it into the page's memory. */
  postFile: <T>(path: string, file: File) => write<T>(path, { method: "POST", body: file }),
  putFile: <T>(path: string, file: File, type: string, signal: AbortSignal) =>
    write<T>(path, { method: "PUT", body: file, headers: { "Content-Type": type }, signal }),
};

export interface Health {
  status: "ok" | "unhealthy";
  error?: string;
}

export const getHealth = () => api.get<Health>("/healthz");

export const getVersion = () => api.get<{ version: string }>("/api/v1/version");

/** Saves a file of the server. False when nothing was saved, which only the Android app can tell. */
export async function downloadFile(path: string, filename: string): Promise<boolean> {
  const inApp = saveFromServer(path, filename);
  if (inApp) return inApp;
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: { "X-Requested-With": "XMLHttpRequest" },
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return saveFile(await res.blob(), filename);
}
