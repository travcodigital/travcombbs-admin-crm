// Plain module (no server-only / Next imports; unit-tested in tests/reliability.test.mjs): tells a DEFINITIVE auth
// answer (signed out, removed, code required) from a TEMPORARY failure (network, 5xx, rate limit, statement timeout,
// clock skew right after a token refresh). Only a definitive answer may ever sign someone out or redirect to /login;
// a temporary one is retried once and then surfaced as a recoverable error.
import type { CrmMyStatus } from "@/types/database";

type ErrorLike = { name?: string; status?: number; code?: string | null; hint?: string | null; message?: string } | null | undefined;

/** The backend could not answer. Never means "signed out" or "no data"; error boundaries offer Retry. */
export class BackendUnavailableError extends Error {
  constructor(what: string, cause?: unknown) {
    super(`${what} could not be loaded right now. Your data is safe — retry in a moment.`, { cause });
    this.name = "BackendUnavailableError";
  }
}

/** Supabase Auth errors that say nothing about the session itself. */
export function isTransientAuthError(error: ErrorLike): boolean {
  if (!error) return false;
  if (error.name === "AuthRetryableFetchError" || error.name === "AuthRefreshDiscardedError") return true;
  if (error.name === "AuthSessionMissingError") return false;
  return error.status === undefined || error.status === 0 || error.status === 429 || error.status >= 500;
}

export type CrmStatusRead =
  /** The database answered. `status` null = this account has no CRM profile. */
  | { kind: "ok"; status: CrmMyStatus | null }
  /** fn_crm_pre_request refused the call itself (052 / 053), before get_my_crm_status could run. */
  | { kind: "removed" }
  | { kind: "mfa" }
  | { kind: "unavailable"; message: string };

export function classifyCrmStatus(data: unknown, error: ErrorLike): CrmStatusRead {
  if (!error) return { kind: "ok", status: (data as CrmMyStatus | null) ?? null };
  if (error.hint === "ACCOUNT_REMOVED") return { kind: "removed" };
  if (error.hint === "MFA_REQUIRED") return { kind: "mfa" };
  return { kind: "unavailable", message: error.message || error.code || "unknown" };
}

type StatusClient = { rpc(name: "get_my_crm_status", args?: undefined, options?: { get?: boolean }): PromiseLike<{ data: unknown; error: ErrorLike }> };

/** get_my_crm_status with one retry for a temporary failure. `get` = a read-only GET, which the client may retry too. */
export async function readMyCrmStatus(supabase: StatusClient, retryDelayMs = 200): Promise<CrmStatusRead> {
  for (let attempt = 0; ; attempt++) {
    const { data, error } = await supabase.rpc("get_my_crm_status", undefined, { get: true });
    const read = classifyCrmStatus(data, error);
    if (read.kind !== "unavailable" || attempt >= 1) return read;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }
}
