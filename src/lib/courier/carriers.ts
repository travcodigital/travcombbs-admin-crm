// Plain (server + client) module: 040 carrier catalog — display names, official tracking pages and provider codes.
//
// Provider courier codes are only filled in where they are verified against the provider's own catalog.
//   Ship24: every code below was read from GET /public/v1/couriers (non-deprecated, no required destination post code /
//   country) on 05/12/2026. Ship24 accepts up to 3 codes per tracker. Auto-detection is NOT reliable for Indian
//   numeric AWBs (a Blue Dart AWB with no courierCode stayed "pending" with 0 events), so every carrier we list sends codes.
//   17TRACK: https://res.17track.net/asset/carrier/info/apicarrier.all.json — null = 17TRACK auto-detects.

export const COURIER_SLUGS = [
  "bluedart", "dhl_ecommerce", "dtdc", "delhivery", "india_post", "dhl", "fedex", "aramex", "xpressbees", "trackon", "professional_courier", "other",
] as const;
export type CourierSlug = (typeof COURIER_SLUGS)[number];

export type CarrierInfo = {
  slug: CourierSlug;
  name: string;
  /** Official tracking page. */
  trackingPage: string | null;
  /** Official deep link with `{n}` for the tracking number, only where the carrier supports it. */
  deepLink: string | null;
  /** Ship24 `courierCode`s (verified, at most 3, most specific first). Empty = Ship24 auto-detects (custom courier only). */
  ship24Codes: readonly string[];
  /** 17TRACK numeric carrier key (verified) or null = auto-detect. */
  seventeenTrackCode: number | null;
  domestic: boolean;
};

export const CARRIERS: Record<CourierSlug, CarrierInfo> = {
  bluedart: { slug: "bluedart", name: "Blue Dart", trackingPage: "https://www.bluedart.com/tracking",
    deepLink: "https://www.bluedart.com/web/guest/trackdartresultthirdparty?trackFor=0&trackNo={n}", ship24Codes: ["bluedart", "dhl-global-mail-asia"], seventeenTrackCode: null, domestic: true },
  // DHL eCommerce India parcels are carried on Blue Dart's network (a DHL group company), so Blue Dart is the 3rd hint.
  dhl_ecommerce: { slug: "dhl_ecommerce", name: "DHL eCommerce", trackingPage: "https://www.dhl.com/in-en/home/tracking/tracking-ecommerce.html",
    deepLink: "https://www.dhl.com/in-en/home/tracking/tracking-ecommerce.html?submit=1&tracking-id={n}",
    ship24Codes: ["dhl-global-mail-asia", "dhl-global-mail", "bluedart"], seventeenTrackCode: null, domestic: true },
  dtdc: { slug: "dtdc", name: "DTDC", trackingPage: "https://www.dtdc.in/tracking.asp", deepLink: null, ship24Codes: ["dtdc"], seventeenTrackCode: null, domestic: true },
  delhivery: { slug: "delhivery", name: "Delhivery", trackingPage: "https://www.delhivery.com/tracking",
    deepLink: "https://www.delhivery.com/track/package/{n}", ship24Codes: ["delhivery"], seventeenTrackCode: null, domestic: true },
  india_post: { slug: "india_post", name: "India Post / Speed Post", trackingPage: "https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx",
    deepLink: null, ship24Codes: ["in-post"], seventeenTrackCode: null, domestic: true },
  dhl: { slug: "dhl", name: "DHL Express", trackingPage: "https://www.dhl.com/in-en/home/tracking.html",
    deepLink: "https://www.dhl.com/in-en/home/tracking/tracking-express.html?submit=1&tracking-id={n}", ship24Codes: ["dhl-express", "dhl"], seventeenTrackCode: null, domestic: false },
  fedex: { slug: "fedex", name: "FedEx", trackingPage: "https://www.fedex.com/en-in/tracking.html",
    deepLink: "https://www.fedex.com/fedextrack/?trknbr={n}", ship24Codes: ["fedex"], seventeenTrackCode: 100003, domestic: false },
  aramex: { slug: "aramex", name: "Aramex", trackingPage: "https://www.aramex.com/in/en/track/shipments",
    deepLink: "https://www.aramex.com/in/en/track/results?ShipmentNumber={n}", ship24Codes: ["aramex"], seventeenTrackCode: null, domestic: false },
  xpressbees: { slug: "xpressbees", name: "XpressBees", trackingPage: "https://www.xpressbees.com/shipment/tracking", deepLink: null, ship24Codes: ["xpressbees"], seventeenTrackCode: null, domestic: true },
  trackon: { slug: "trackon", name: "Trackon", trackingPage: "https://trackon.in/", deepLink: null, ship24Codes: ["trackon"], seventeenTrackCode: null, domestic: true },
  professional_courier: { slug: "professional_courier", name: "The Professional Couriers", trackingPage: "https://www.tpcindia.com/",
    deepLink: null, ship24Codes: ["the-professional-couriers"], seventeenTrackCode: null, domestic: true },
  other: { slug: "other", name: "Other courier", trackingPage: null, deepLink: null, ship24Codes: [], seventeenTrackCode: null, domestic: true },
};

export const isCourierSlug = (value: unknown): value is CourierSlug =>
  typeof value === "string" && (COURIER_SLUGS as readonly string[]).includes(value);

export const carrierFor = (slug: string | null | undefined): CarrierInfo => (isCourierSlug(slug) ? CARRIERS[slug] : CARRIERS.other);

/**
 * Where staff can check the parcel on the carrier's own site: the deep link when the carrier has one, else the official
 * tracking page (the UI shows "copy the number" next to it). null for a custom courier.
 */
export function carrierTrackingUrl(slug: string | null | undefined, trackingNumber: string): { url: string; prefilled: boolean } | null {
  const carrier = carrierFor(slug);
  const n = trackingNumber.trim();
  if (carrier.deepLink && n) return { url: carrier.deepLink.replace("{n}", encodeURIComponent(n)), prefilled: true };
  return carrier.trackingPage ? { url: carrier.trackingPage, prefilled: false } : null;
}

/** Ship24 accepts at most 3 `courierCode`s per tracker. */
export const ship24CourierCodes = (carrier: CarrierInfo): string[] => [...new Set(carrier.ship24Codes)].slice(0, 3);

/** Free public multi-carrier tracking pages (no API key; useful for "other" couriers and as a second opinion). */
export function universalTrackingUrls(trackingNumber: string): { ship24: string; seventeenTrack: string } {
  const n = encodeURIComponent(trackingNumber.trim());
  return { ship24: `https://www.ship24.com/tracking?p=${n}`, seventeenTrack: `https://t.17track.net/en#nums=${n}` };
}
