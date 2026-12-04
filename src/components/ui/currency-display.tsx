import type { CurrencyCode } from "@/types/database";
import { cn } from "@/lib/utils";

const LOCALE: Record<CurrencyCode, string> = {
  INR: "en-IN", // ₹50,000 (lakh grouping)
  USD: "en-US",
  EUR: "en-IE",
  GEL: "ka-GE",
  RUB: "ru-RU",
};

const cache = new Map<string, Intl.NumberFormat>();
function formatter(currency: CurrencyCode, decimals: number) {
  const key = `${currency}:${decimals}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE[currency], {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    cache.set(key, f);
  }
  return f;
}

export function formatCurrency(amount: number, currency: CurrencyCode, opts?: { decimals?: "auto" | 0 | 2 }) {
  const decimals = opts?.decimals === undefined || opts.decimals === "auto" ? (Number.isInteger(amount) ? 0 : 2) : opts.decimals;
  return formatter(currency, decimals).format(amount);
}

/** Money in JetBrains Mono + tabular numerals. INR uses lakh grouping. */
export function CurrencyDisplay({
  amount,
  currency,
  decimals = "auto",
  showCode = false,
  className,
}: {
  amount: number;
  currency: CurrencyCode;
  decimals?: "auto" | 0 | 2;
  showCode?: boolean;
  className?: string;
}) {
  const text = formatCurrency(amount, currency, { decimals });
  return (
    <span className={cn("figure whitespace-nowrap", className)} title={`${text} ${currency}`}>
      {text}
      {showCode ? <span className="ml-1 text-[0.8em] font-medium text-ink-3">{currency}</span> : null}
    </span>
  );
}
