import { City, Country, State } from "country-state-city";

/**
 * Country → State → City lists for enrollment / profile forms (021). Served from the server so the
 * multi-megabyte dataset never ships to the browser. Behind the session proxy like every portal route.
 *   GET /api/geo                       → countries
 *   GET /api/geo?country=IN            → states of a country
 *   GET /api/geo?country=IN&state=GA   → cities of a state
 */
export type GeoOption = { code: string; name: string };

export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const country = params.get("country")?.trim().toUpperCase();
  const state = params.get("state")?.trim().toUpperCase();
  const sort = (rows: GeoOption[]) => rows.sort((a, b) => a.name.localeCompare(b.name));
  let options: GeoOption[];
  if (country && state) {
    const seen = new Set<string>();
    options = sort(City.getCitiesOfState(country, state)
      .filter((c) => !seen.has(c.name) && seen.add(c.name))
      .map((c) => ({ code: c.name, name: c.name })));
  } else if (country) {
    options = sort(State.getStatesOfCountry(country).map((s) => ({ code: s.isoCode, name: s.name })));
  } else {
    options = Country.getAllCountries().map((c) => ({ code: c.isoCode, name: c.name }));
  }
  return Response.json({ options }, { headers: { "Cache-Control": "private, max-age=86400" } });
}
