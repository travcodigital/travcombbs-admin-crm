import "server-only";

import type { CarrierInfo } from "./carriers";
import type { ProviderOutcome, TrackingProviderId } from "./model";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type RegisterInput = {
  trackingNumber: string;
  carrier: CarrierInfo;
  /** YYYY-MM-DD */
  dispatchDate?: string | null;
  originCountryCode?: string | null;
  destinationCountryCode?: string | null;
};

export type RefreshInput = {
  trackingNumber: string; carrier: CarrierInfo; externalTrackerId: string;
  /** YYYY-MM-DD; used only if the provider has to re-create a tracker that was registered without courier hints. */
  dispatchDate?: string | null;
};

/**
 * A free multi-carrier tracking API. `register` creates (or re-uses) the provider's tracker and returns its current
 * results; `refresh` reads an existing tracker by `externalTrackerId` and must never spend a new shipment credit.
 * Implementations never throw: every failure is a ProviderFailure.
 */
export interface CourierProvider {
  readonly id: TrackingProviderId;
  register(input: RegisterInput): Promise<ProviderOutcome>;
  refresh(input: RefreshInput): Promise<ProviderOutcome>;
}

export const PROVIDER_TIMEOUT_MS = 15_000;

/** fetch with a timeout; resolves to the Response or the thrown error (never rejects). */
export async function timedFetch(fetchImpl: FetchLike, url: string, init: RequestInit): Promise<Response | Error> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, cache: "no-store" });
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  } finally {
    clearTimeout(timer);
  }
}

export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
