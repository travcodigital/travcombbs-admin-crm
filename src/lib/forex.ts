/** Forex calculator: shared payload types and pure formatting helpers (safe for server and client). */

export type ForexRatesResponse = {
  base: string;
  rates: Record<string, number>;
  provider: "ExchangeRate-API";
  /** Same as `provider`; the upstream that produced these rates. */
  source: "ExchangeRate-API";
  rateType: "Indicative Mid-Market Reference Rate";
  providerUpdatedAt: string | null;
  /** ISO time the rates were last updated upstream (falls back to fetchedAt when the provider gives none). */
  updatedAt: string;
  /** ISO time this server last fetched from the upstream provider. */
  fetchedAt: string;
  /** true = served from the server cache (at most cacheTtlSeconds old); false = fetched upstream on this request. */
  cached: boolean;
  cacheTtlSeconds: number;
};
/** Single-pair quote: live from Yahoo Finance, or ExchangeRate-API's daily reference as a fallback. */
export type ForexPairResponse = {
  base: string;
  target: string;
  rate: number;
  /** true = minute-level live quote; false = daily reference fallback. */
  live: boolean;
  provider: ForexPairSource;
  /** Same as `provider`; the upstream that produced this quote. */
  source: ForexPairSource;
  rateType: "Live Mid-Market Reference Rate" | "Indicative Mid-Market Reference Rate";
  providerUpdatedAt: string | null;
  /** ISO time of the quote upstream (falls back to fetchedAt when the provider gives none). */
  updatedAt: string;
  /** ISO time this server last fetched from the upstream provider. */
  fetchedAt: string;
  /** true = served from the server cache (at most cacheTtlSeconds old); false = fetched upstream on this request. */
  cached: boolean;
  cacheTtlSeconds: number;
};
export type ForexPairSource = "Yahoo Finance (Live FX)" | "ExchangeRate-API (Daily Reference)";
export type ForexErrorResponse = { error: { code: string; message: string } };

/** Fixed charges added to a remittance (INR): shared by the Forex Calculator page and the in-place payment calculator. */
export const PROCESSING_FEE_INR = 250;
export const SWIFT_FEE_INR = 1530;
export const FIXED_FEES_INR = PROCESSING_FEE_INR + SWIFT_FEE_INR;

/** CRM-relevant currencies pinned to the top of the pickers. */
export const PINNED_CURRENCIES = ["USD", "INR", "GEL", "RUB", "EUR", "GBP", "AED"] as const;

const LOCALE = "en-IN";
const moneyCache = new Map<string, Intl.NumberFormat>();
const rateCache = new Map<string, Intl.NumberFormat>();

function cached(cache: Map<string, Intl.NumberFormat>, key: string, make: () => Intl.NumberFormat) {
  let f = cache.get(key);
  if (!f) {
    f = make();
    cache.set(key, f);
  }
  return f;
}

function safeCurrencyFormat(currency: string, opts: Intl.NumberFormatOptions) {
  try {
    return new Intl.NumberFormat(LOCALE, { style: "currency", currency, currencyDisplay: "narrowSymbol", ...opts });
  } catch {
    return new Intl.NumberFormat(LOCALE, { style: "currency", currency, currencyDisplay: "code", ...opts });
  }
}

/** Converted amounts: always 2 decimals. */
export function formatMoney(value: number, currency: string) {
  return cached(moneyCache, currency, () => safeCurrencyFormat(currency, { minimumFractionDigits: 2, maximumFractionDigits: 2 })).format(value);
}

/**
 * Exchange rates: 2–4 decimals so small-value pairs (INR → USD = 0.0108) stay accurate; very small rates
 * fall back to 4 significant digits instead of rounding to zero.
 */
export function formatRate(value: number, currency: string) {
  const tiny = Math.abs(value) > 0 && Math.abs(value) < 0.01;
  return cached(rateCache, `${currency}:${tiny}`, () =>
    safeCurrencyFormat(currency, tiny ? { maximumSignificantDigits: 4 } : { minimumFractionDigits: 2, maximumFractionDigits: 4 }),
  ).format(value);
}

/** Narrow currency symbol (₹, $, ₾) or the ISO code when the runtime has none. */
export function currencySymbol(currency: string) {
  try {
    const part = new Intl.NumberFormat(LOCALE, { style: "currency", currency, currencyDisplay: "narrowSymbol" })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    return part?.value ?? currency;
  } catch {
    return currency;
  }
}

let names: Intl.DisplayNames | null | undefined;
export function currencyName(code: string) {
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames(["en"], { type: "currency" });
    } catch {
      names = null;
    }
  }
  try {
    return names?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Parse a user-typed decimal ("1,000.50" → 1000.5). Returns null for blank / non-numeric input. */
export function parseDecimal(input: string) {
  const s = input.replace(/[,\s]/g, "");
  if (!s || !/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
