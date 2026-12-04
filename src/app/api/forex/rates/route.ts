import { createClient } from "@/lib/supabase/server";
import type { ForexErrorResponse, ForexPairResponse, ForexRatesResponse } from "@/lib/forex";

/**
 * Forex rates, fetched server-side (keys never reach the browser; nothing is cached; never hardcoded).
 *   GET /api/forex/rates?base=USD              → full daily reference map from ExchangeRate-API (currency list)
 *   GET /api/forex/rates?base=USD&target=INR   → live minute-level pair quote from Yahoo Finance,
 *                                                falling back to ExchangeRate-API's daily reference rate
 */
export const dynamic = "force-dynamic";

const ER_TIMEOUT_MS = 8000;
const YAHOO_TIMEOUT_MS = 6000;
// Yahoo answers 429 with no User-Agent (and, oddly, with a full Chrome UA string); a bare generic one works.
const YAHOO_UA = "Mozilla/5.0";
const YAHOO_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];

/** A live quote further than this from the daily reference is treated as bad data (5%). */
const MAX_LIVE_DEVIATION = 0.05;

const NO_STORE = { "Cache-Control": "no-store" };

function fail(status: number, code: string, message: string) {
  return Response.json({ error: { code, message } } satisfies ForexErrorResponse, { status, headers: NO_STORE });
}

class ProviderError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ── ExchangeRate-API (daily reference) ────────────────────────────────────────────────────────────

type ErPayload = {
  result?: string;
  "error-type"?: string;
  base_code?: string;
  time_last_update_utc?: string;
  rates?: Record<string, unknown>;
  conversion_rates?: Record<string, unknown>;
};

async function fetchExchangeRateApi(base: string) {
  const key = process.env.EXCHANGERATE_API_KEY?.trim();
  const url = key
    ? `https://v6.exchangerate-api.com/v6/${encodeURIComponent(key)}/latest/${base}`
    : `https://open.er-api.com/v6/latest/${base}`;

  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(ER_TIMEOUT_MS), headers: { Accept: "application/json" } });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw timedOut
      ? new ProviderError(503, "PROVIDER_TIMEOUT", "The rate provider took too long to respond. Please retry.")
      : new ProviderError(503, "PROVIDER_UNREACHABLE", "Could not reach the rate provider. Check your connection and retry.");
  }

  let body: ErPayload;
  try {
    body = (await res.json()) as ErPayload;
  } catch {
    throw new ProviderError(502, "PROVIDER_BAD_RESPONSE", "The rate provider returned an unreadable response.");
  }

  if (!res.ok || body.result !== "success") {
    const type = body["error-type"];
    if (type === "unsupported-code") throw new ProviderError(400, "UNSUPPORTED_CURRENCY", `${base} is not supported by the rate provider.`);
    if (type === "quota-reached") throw new ProviderError(503, "PROVIDER_QUOTA", "The rate provider quota has been reached. Try again later.");
    if (type === "invalid-key" || type === "inactive-account") throw new ProviderError(502, "PROVIDER_AUTH", "The rate provider rejected the configured API key.");
    throw new ProviderError(502, "PROVIDER_ERROR", "The rate provider could not return rates right now.");
  }

  const rates: Record<string, number> = {};
  for (const [code, value] of Object.entries(body.conversion_rates ?? body.rates ?? {})) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) rates[code] = value;
  }
  if (!Object.keys(rates).length) throw new ProviderError(502, "PROVIDER_EMPTY", "The rate provider returned no rates.");

  const updated = body.time_last_update_utc ? new Date(body.time_last_update_utc) : null;
  return {
    base: body.base_code ?? base,
    rates,
    providerUpdatedAt: updated && !Number.isNaN(updated.getTime()) ? updated.toISOString() : null,
  };
}

// ── Yahoo Finance (live, minute-level) ────────────────────────────────────────────────────────────

type YahooChart = {
  chart?: {
    result?: { meta?: { currency?: string; regularMarketPrice?: unknown; regularMarketTime?: unknown } }[] | null;
    error?: unknown;
  };
};

/** Live quote for one Yahoo FX symbol, or null when Yahoo fails / doesn't list it. */
async function fetchYahooQuote(from: string, to: string) {
  try {
    const symbol = encodeURIComponent(`${from}${to}=X`);
    const signal = AbortSignal.timeout(YAHOO_TIMEOUT_MS); // one 6s budget across both hosts
    let res: Response | null = null;
    for (const host of YAHOO_HOSTS) {
      res = await fetch(`https://${host}/v8/finance/chart/${symbol}?interval=1m&range=1d`, {
        cache: "no-store",
        signal,
        headers: { Accept: "application/json", "User-Agent": YAHOO_UA },
      });
      if (res.status !== 429) break; // query1 rate-limited → try its query2 mirror once
    }
    if (!res?.ok) return null;
    const meta = ((await res.json()) as YahooChart).chart?.result?.[0]?.meta;
    const price = meta?.regularMarketPrice;
    const time = meta?.regularMarketTime;
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return null;
    if (typeof time !== "number" || !Number.isFinite(time)) return null;
    if (meta?.currency && meta.currency.toUpperCase() !== to) return null; // guard against a mismatched symbol
    return { price, time: new Date(time * 1000).toISOString() };
  } catch {
    return null;
  }
}

/**
 * Yahoo quotes small FX prices to ~4 decimals (INRUSD=X → 0.0108). For pairs below 1, prefer the inverse
 * symbol (USDINR=X → 92.97) and invert it, which keeps full precision.
 */
async function liveYahooRate(base: string, target: string) {
  const direct = await fetchYahooQuote(base, target);
  if (direct && direct.price >= 1) return { rate: direct.price, updatedAt: direct.time };
  const inverse = await fetchYahooQuote(target, base);
  if (inverse) return { rate: 1 / inverse.price, updatedAt: inverse.time };
  return direct ? { rate: direct.price, updatedAt: direct.time } : null;
}

// ── Handler ───────────────────────────────────────────────────────────────────────────────────────

export async function GET(request: Request) {
  // No RBAC: any signed-in user may use the calculator.
  const sb = await createClient();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) return fail(401, "UNAUTHENTICATED", "Sign in to use the forex calculator.");

  const params = new URL(request.url).searchParams;
  const base = (params.get("base") ?? "USD").trim().toUpperCase();
  const targetParam = params.get("target");
  const target = targetParam?.trim().toUpperCase() ?? null;
  if (!/^[A-Z]{3}$/.test(base)) return fail(400, "INVALID_CURRENCY", "Base currency must be a 3-letter ISO 4217 code.");
  if (target !== null && !/^[A-Z]{3}$/.test(target)) return fail(400, "INVALID_CURRENCY", "Target currency must be a 3-letter ISO 4217 code.");

  // Full map (currency list) mode.
  if (target === null) {
    try {
      const er = await fetchExchangeRateApi(base);
      const payload: ForexRatesResponse = {
        ...er,
        provider: "ExchangeRate-API",
        rateType: "Indicative Mid-Market Reference Rate",
        fetchedAt: new Date().toISOString(),
      };
      return Response.json(payload, { headers: NO_STORE });
    } catch (e) {
      if (e instanceof ProviderError) return fail(e.status, e.code, e.message);
      throw e;
    }
  }

  // Same currency: exact identity, no provider call needed.
  if (base === target) {
    const now = new Date().toISOString();
    const payload: ForexPairResponse = {
      base, target, rate: 1, live: true,
      provider: "Yahoo Finance (Live FX)", rateType: "Live Mid-Market Reference Rate",
      providerUpdatedAt: now, fetchedAt: now,
    };
    return Response.json(payload, { headers: NO_STORE });
  }

  // Live pair quote, with automatic daily-reference fallback. The daily reference is fetched in parallel and
  // doubles as a sanity check: Yahoo mis-scales some thin crosses (INRGEL=X is ~100× off), so a live quote
  // that disagrees with it by more than MAX_LIVE_DEVIATION is discarded rather than shown.
  const [live, reference] = await Promise.all([
    liveYahooRate(base, target),
    fetchExchangeRateApi(base).then(
      (er) => ({ er, error: null }),
      (error: unknown) => ({ er: null, error }),
    ),
  ]);
  const refRate = reference.er?.rates[target];
  const plausible = live && (refRate === undefined || Math.abs(live.rate / refRate - 1) <= MAX_LIVE_DEVIATION);
  if (live && plausible) {
    const payload: ForexPairResponse = {
      base, target, rate: live.rate, live: true,
      provider: "Yahoo Finance (Live FX)", rateType: "Live Mid-Market Reference Rate",
      providerUpdatedAt: live.updatedAt, fetchedAt: new Date().toISOString(),
    };
    return Response.json(payload, { headers: NO_STORE });
  }

  if (!reference.er) {
    if (reference.error instanceof ProviderError) return fail(reference.error.status, reference.error.code, reference.error.message);
    throw reference.error;
  }
  if (refRate === undefined) return fail(404, "PAIR_UNAVAILABLE", `${base} → ${target} isn't available from any rate provider right now.`);
  const payload: ForexPairResponse = {
    base, target, rate: refRate, live: false,
    provider: "ExchangeRate-API (Daily Reference)", rateType: "Indicative Mid-Market Reference Rate",
    providerUpdatedAt: reference.er.providerUpdatedAt, fetchedAt: new Date().toISOString(),
  };
  return Response.json(payload, { headers: NO_STORE });
}
