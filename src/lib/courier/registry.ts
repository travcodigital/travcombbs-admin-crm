import "server-only";

import { carrierFor } from "./carriers";
import { providerFailure, type ProviderFailure, type ProviderOutcome, type TrackingProviderId, type TrackingProviderKind } from "./model";
import type { CourierProvider, FetchLike } from "./provider";
import { Ship24Provider } from "./providers/ship24";
import { SeventeenTrackProvider } from "./providers/seventeen-track";

/**
 * Free-provider auto-selection. Order: Ship24 (SHIP24_API_KEY) → 17TRACK (SEVENTEENTRACK_API_KEY). The next provider is
 * tried only when the previous one is out of quota / rate-limited (402 / 403 quota / 429). With no key configured the
 * answer is PROVIDER_NOT_CONFIGURED — live courier events are never faked; staff log manual milestones instead.
 */
export type CourierEnv = { SHIP24_API_KEY?: string; SEVENTEENTRACK_API_KEY?: string };

export function configuredProviders(env: CourierEnv = process.env as CourierEnv, fetchImpl: FetchLike = fetch): CourierProvider[] {
  const providers: CourierProvider[] = [];
  const ship24 = env.SHIP24_API_KEY?.trim();
  const seventeen = env.SEVENTEENTRACK_API_KEY?.trim();
  if (ship24) providers.push(new Ship24Provider(ship24, fetchImpl));
  if (seventeen) providers.push(new SeventeenTrackProvider(seventeen, fetchImpl));
  return providers;
}

export const notConfigured = (): ProviderFailure =>
  providerFailure(null, "PROVIDER_NOT_CONFIGURED", "Live tracking is not configured (set SHIP24_API_KEY or SEVENTEENTRACK_API_KEY). Log updates manually.");

export type TrackableShipment = {
  courier_slug: string;
  tracking_number: string;
  dispatch_date?: string | null;
  tracking_provider: TrackingProviderKind;
  external_tracker_id: string | null;
};

export type CourierRegistry = {
  providers: CourierProvider[];
  /** First registration (or re-registration of a manual parcel) with the first provider that has quota. */
  register(shipment: TrackableShipment): Promise<ProviderOutcome>;
  /** Reads the parcel's existing tracker (no new credit); registers when it has none yet. */
  refresh(shipment: TrackableShipment): Promise<ProviderOutcome>;
};

export function createCourierRegistry(env: CourierEnv = process.env as CourierEnv, fetchImpl: FetchLike = fetch): CourierRegistry {
  const providers = configuredProviders(env, fetchImpl);
  const byId = (id: TrackingProviderId) => providers.find((p) => p.id === id) ?? null;

  async function register(shipment: TrackableShipment): Promise<ProviderOutcome> {
    if (providers.length === 0) return notConfigured();
    const input = { trackingNumber: shipment.tracking_number, carrier: carrierFor(shipment.courier_slug), dispatchDate: shipment.dispatch_date ?? null };
    let last: ProviderFailure | null = null;
    for (const provider of providers) {
      const outcome = await provider.register(input);
      if (outcome.ok || !outcome.quotaExceeded) return outcome;
      last = outcome;
    }
    return last ?? notConfigured();
  }

  async function refresh(shipment: TrackableShipment): Promise<ProviderOutcome> {
    if (providers.length === 0) return notConfigured();
    const owner = shipment.tracking_provider === "manual" ? null : byId(shipment.tracking_provider);
    if (owner && shipment.external_tracker_id) {
      return owner.refresh({
        trackingNumber: shipment.tracking_number, carrier: carrierFor(shipment.courier_slug), externalTrackerId: shipment.external_tracker_id,
        dispatchDate: shipment.dispatch_date ?? null,
      });
    }
    // Manual parcel, a tracker that was never created, or its provider's key was removed: (re-)register.
    return register(shipment);
  }

  return { providers, register, refresh };
}
