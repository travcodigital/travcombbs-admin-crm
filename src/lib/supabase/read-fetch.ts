// Plain module (unit-tested): the fetch used by the server-side Supabase client.
//  - Reads (GET / HEAD) that fail temporarily are retried once. Writes are never repeated.
//  - CRM_SERVER_TIMING=1 (off by default) prints one line per HTTP request: query count, round-trip waves and time.

const RETRY_DELAY_MS = 150;
/** 503 / 520 and network errors on /rest/v1 are already retried by postgrest-js. */
const RETRY_STATUS = new Set([429, 500, 502, 504]);

/** PGRST303 = "JWT issued at future": a just-refreshed token seen by a server whose clock is slightly behind. */
async function shouldRetry(response: Response) {
  if (RETRY_STATUS.has(response.status)) return true;
  if (response.status !== 401) return false;
  const body = await response.clone().text();
  return body.includes("PGRST303") && /future/i.test(body);
}

export function createReadFetch(base: typeof fetch = fetch, delayMs = RETRY_DELAY_MS): typeof fetch {
  return async (input, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") return base(input, init);
    // React memoises identical GETs within one render, so a plain second call would get the SAME failed response back.
    // A request with a signal opts out of that.
    const attempt = () => base(input, { ...init, signal: init?.signal ?? new AbortController().signal });
    const response = await attempt();
    if (init?.signal?.aborted || !(await shouldRetry(response))) return response;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return attempt();
  };
}

export type TimedCall = { name: string; start: number; end: number };

/** Round-trip waves: how many times a request had to wait for an earlier one to finish before starting. */
export function countWaves(calls: readonly TimedCall[]): number {
  let waves = 0;
  let firstEnd = -Infinity;
  for (const call of [...calls].sort((a, b) => a.start - b.start)) {
    if (call.start >= firstEnd) { waves++; firstEnd = call.end; } else firstEnd = Math.min(firstEnd, call.end);
  }
  return waves;
}

/** Dev diagnostics only: names and durations, never tokens, filters or values. */
export function withTiming(base: typeof fetch, log: (line: string) => void = console.info): typeof fetch {
  const calls: TimedCall[] = [];
  let open = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    const began = Math.min(...calls.map((c) => c.start));
    const total = Math.round(Math.max(...calls.map((c) => c.end)) - began);
    const slowest = [...calls].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, 3).map((c) => `${c.name} ${Math.round(c.end - c.start)}ms`);
    log(`[server-timing] ${calls.length} queries · ${countWaves(calls)} waves · ${total}ms · slowest: ${slowest.join(", ")}`);
    calls.length = 0;
  };
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const call: TimedCall = { name: url.pathname.replace(/^\/(rest|auth)\/v1\//, ""), start: performance.now(), end: 0 };
    clearTimeout(timer);
    open++;
    try {
      return await base(input, init);
    } finally {
      call.end = performance.now();
      calls.push(call);
      if (--open === 0) timer = setTimeout(flush, 250);
    }
  };
}
