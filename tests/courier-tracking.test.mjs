// Node unit checks (no DB, no network): 040 Courier & Document Tracking — Ship24 / 17TRACK parsing, event fingerprints,
// carrier URLs, trackable-document classification, provider auto-selection and fallbacks, webhook verification.
// Run: npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CARRIERS, COURIER_SLUGS, carrierTrackingUrl, ship24CourierCodes, universalTrackingUrls } from "../src/lib/courier/carriers.ts";
import {
  COURIER_PENDING_REFRESH_COOLDOWN_SECONDS, COURIER_REFRESH_COOLDOWN_SECONDS, courierRefreshCooldownSeconds, courierRoute, isAwaitingFirstScan,
  mapSeventeenTrackStatus, mapShip24Milestone, sharedLocalOffset, toCourierSyncPayload, toIsoDate, toIsoTimestamp,
} from "../src/lib/courier/model.ts";
import { courierEventFingerprint } from "../src/lib/courier/fingerprint.ts";
import { parseShip24Response, parseShip24Tracking, ship24HttpFailure, ship24TrackerCourierCodes } from "../src/lib/courier/providers/ship24.ts";
import { parseSeventeenTrackInfo, parseSeventeenTrackRegistrationId } from "../src/lib/courier/providers/seventeen-track.ts";
import { createCourierRegistry } from "../src/lib/courier/registry.ts";
import {
  detectWebhookProvider, parseSeventeenTrackWebhook, parseShip24Webhook, seventeenTrackSignature, verifySeventeenTrackWebhook, verifyShip24Webhook,
} from "../src/lib/courier/webhooks.ts";
import { DIGITAL_ONLY_CODES, TRACKABLE_CODE_RULES, classifyItem, classifyTrackableDocuments } from "../src/lib/courier-documents.ts";

// ---------------------------------------------------------------- fixtures
const ship24Tracking = () => ({
  tracker: { trackerId: "a1b2c3d4-0000-4000-8000-000000000001", trackingNumber: "7890123456", isSubscribed: true },
  shipment: {
    shipmentId: "s1", statusCode: "delivery_delivered", statusCategory: "delivery", statusMilestone: "delivered",
    originCountryCode: "IN", destinationCountryCode: "GE",
    delivery: { estimatedDeliveryDate: "2026-12-05T00:00:00", service: null, signedBy: null },
  },
  events: [
    { eventId: "e-1", trackingNumber: "7890123456", status: "Shipment information received", occurrenceDatetime: "2026-12-01T09:00:00+05:30",
      location: "Panaji", statusCode: "data_received", statusMilestone: "info_received", courierCode: "x" },
    { eventId: "e-3", status: "Delivered", occurrenceDatetime: "2026-12-04T12:30:00", location: "Tbilisi", statusCode: "delivery_delivered", statusMilestone: "delivered" },
    { eventId: "e-2", status: "Departed  facility", occurrenceDatetime: "2026-12-02T10:00:00Z", location: null, statusCode: null, statusMilestone: "in_transit" },
  ],
  statistics: { timestamps: { deliveredDatetime: "2026-12-04T12:30:00Z" } },
});

/**
 * REAL Ship24 response (GET /trackers/{id}/results, 05/12/2026) for Blue Dart AWB 17991319850, tracker created with
 * courierCode ["bluedart"]. Only the tracking item is kept; values are verbatim. Regression guard for the parser.
 */
const ship24LiveBlueDart = () => ({ "tracker": { "trackerId": "0ab08a35-dd4f-4797-9b02-fde92ecd8dee", "trackingNumber": "17991319850", "shipmentReference": null, "courierCode": [ "bluedart" ], "clientTrackerId": null, "isSubscribed": true, "isTracked": true, "createdAt": "2026-12-05T08:34:26.697Z" }, "shipment": { "shipmentId": "78f9f33e-944a-421f-8e4f-f87ba3b2871e", "statusCode": "delivery_delivered", "statusCategory": "delivery", "statusMilestone": "delivered", "originCountryCode": "IN", "destinationCountryCode": "IN", "delivery": { "estimatedDeliveryDate": null, "courierEstimatedDeliveryDate": null, "service": null, "signedBy": null }, "weight": null, "trackingNumbers": [ { "tn": "17991319850" } ], "recipient": { "name": null, "address": null, "postCode": null, "city": null, "subdivision": null } }, "events": [
    {"eventId":"d1b9a916-cb87-49f8-904b-3ae6173fc99c","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Delivered","occurrenceDatetime":"2026-12-05T11:41:00","order":null,"datetime":"2026-12-05T11:41:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Mahendragarh","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":"delivery_delivered","statusCategory":"delivery","statusMilestone":"delivered"},
    {"eventId":"71ce7901-331b-4a26-af1e-3476542bf6ff","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Out For Delivery","occurrenceDatetime":"2026-12-05T11:19:00","order":null,"datetime":"2026-12-05T11:19:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Mahendragarh","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":"delivery_out_for_delivery","statusCategory":"delivery","statusMilestone":"out_for_delivery"},
    {"eventId":"6e460a82-109c-41f1-9314-ac8379a569da","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Arrived","occurrenceDatetime":"2026-12-05T10:43:00","order":null,"datetime":"2026-12-05T10:43:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Mahendragarh","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"c3c3543e-00e6-4052-aba9-6d30f00dbda5","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Arrived","occurrenceDatetime":"2026-12-05T10:42:00","order":null,"datetime":"2026-12-05T10:42:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Mahendragarh","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"4c2ca709-ee06-4098-a3d5-22b82cb505e0","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Further Connected","occurrenceDatetime":"2026-12-05T04:15:00","order":null,"datetime":"2026-12-05T04:15:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Delhi Hub","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"2d87e156-a7f5-4b4d-942f-f88cd7837004","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Arrived At Hub","occurrenceDatetime":"2026-12-05T03:27:00","order":null,"datetime":"2026-12-05T03:27:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Delhi Hub","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"2032ccdb-aa07-414a-84c3-e37106cd668c","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Contact Customer Service","occurrenceDatetime":"2026-12-04T12:41:00","order":null,"datetime":"2026-12-04T12:41:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Delhi Hub","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"54d96986-9dab-40d6-8d87-8c0c790b7140","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Further Connected","occurrenceDatetime":"2026-12-04T05:00:00","order":null,"datetime":"2026-12-04T05:00:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Mumbai Hub","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"45409aa0-9ed4-4ad2-b008-80a0b0732331","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Arrived At Hub","occurrenceDatetime":"2026-12-03T10:38:00","order":null,"datetime":"2026-12-03T10:38:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Mumbai Hub","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"b28e943d-dc15-47f1-b060-b6a0623d7789","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Further Connected","occurrenceDatetime":"2026-12-03T05:48:00","order":null,"datetime":"2026-12-03T05:48:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Goa  Hub","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"2a25c09b-8ec8-4793-8ba3-bfa4f6547802","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Arrived At Hub","occurrenceDatetime":"2026-12-02T20:59:00","order":null,"datetime":"2026-12-02T20:59:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Goa  Hub","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"394e42a7-785a-43e7-b233-fc00d9afb9d5","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Further Connected","occurrenceDatetime":"2026-12-02T20:05:00","order":null,"datetime":"2026-12-02T20:05:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Navelim","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"abd33074-5574-4560-82d2-6415d7011a30","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Arrived","occurrenceDatetime":"2026-12-02T18:46:00","order":null,"datetime":"2026-12-02T18:46:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Navelim","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":null,"statusMilestone":"in_transit"},
    {"eventId":"e828c09a-aad0-435b-8d60-b9273d7d8832","trackingNumber":"17991319850","eventTrackingNumber":"17991319850","status":"Shipment Picked Up","occurrenceDatetime":"2026-12-02T18:41:00","order":null,"datetime":"2026-12-02T18:41:00.000Z","hasNoTime":false,"utcOffset":null,"location":"Goa","sourceCode":"bluedart-tracking","courierCode":"bluedart","statusCode":null,"statusCategory":"transit","statusMilestone":"in_transit"},
  ], "statistics": { "timestamps": { "infoReceivedDatetime": "2026-12-02T18:41:00", "inTransitDatetime": "2026-12-02T18:41:00", "outForDeliveryDatetime": "2026-12-05T11:19:00", "failedAttemptDatetime": null, "availableForPickupDatetime": null, "exceptionDatetime": null, "deliveredDatetime": "2026-12-05T11:41:00" } } });

/** REAL Ship24 response for the same AWB when the tracker was created WITHOUT courierCode: auto-detect never matched. */
const ship24LiveUnhinted = () => ({
  tracker: { trackerId: "19e69696-aaa9-4d84-81b1-e70fca2a5f49", trackingNumber: "17991319850", shipmentReference: null, courierCode: [], clientTrackerId: null,
    isSubscribed: true, isTracked: true, createdAt: "2026-12-05T08:26:53.836Z" },
  shipment: { shipmentId: "e07a0eae-7f97-4a82-b86f-a2a5a0875a02", statusCode: null, statusCategory: null, statusMilestone: "pending", originCountryCode: null,
    destinationCountryCode: null, delivery: { estimatedDeliveryDate: null, courierEstimatedDeliveryDate: null, service: null, signedBy: null }, weight: null,
    trackingNumbers: [{ tn: "17991319850" }], recipient: { name: null, address: null, postCode: null, city: null, subdivision: null } },
  events: [],
  statistics: { timestamps: { infoReceivedDatetime: null, inTransitDatetime: null, outForDeliveryDatetime: null, failedAttemptDatetime: null,
    availableForPickupDatetime: null, exceptionDatetime: null, deliveredDatetime: null } },
});

const seventeenItem = () => ({
  number: "794600000001", carrier: 100003,
  track_info: {
    shipping_info: { shipper_address: { country: "IN" }, recipient_address: { country: "RU" } },
    latest_status: { status: "InTransit", sub_status: "InTransit_Other", sub_status_descr: null },
    latest_event: { time_iso: "2026-12-03T06:00:00+05:30", description: "Arrived at hub", location: "MUMBAI", stage: "InTransit" },
    time_metrics: { estimated_delivery_date: { source: "Official", from: "2026-12-08T00:00:00Z", to: "2026-12-10T00:00:00Z" } },
    milestone: [{ key_stage: "InfoReceived", time_iso: "2026-12-01T10:00:00+05:30" }, { key_stage: "Delivered", time_iso: null }],
    tracking: { providers: [
      { provider: { key: 100003, name: "FedEx" }, events: [
        { time_iso: "2026-12-03T06:00:00+05:30", description: "Arrived at hub", location: "MUMBAI", stage: "InTransit", sub_status: "InTransit_Other" },
        { time_iso: "2026-12-01T10:00:00+05:30", description: "Shipment information sent to FedEx", location: null, stage: "InfoReceived",
          address: { city: "Panaji", state: "GA", country: "IN" } },
      ] },
      // The same scan repeated by a second (last-mile) provider: kept once.
      { provider: { key: 1, name: "Last mile" }, events: [
        { time_iso: "2026-12-03T00:30:00Z", description: "  arrived at HUB ", location: "mumbai", stage: "InTransit", sub_status: "InTransit_Other" },
      ] },
    ] },
  },
});

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** fetch stub: routes by "METHOD url-suffix", records every call. */
function stubFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const key = Object.keys(routes).find((k) => { const [m, suffix] = k.split(" "); return m === method && url.endsWith(suffix); });
    if (!key) throw new Error(`unexpected ${method} ${url}`);
    const r = routes[key];
    return typeof r === "function" ? r(calls.at(-1)) : json(r.body, r.status ?? 200);
  };
  return { fetchImpl, calls };
}
const shipment = (extra = {}) => ({ courier_slug: "bluedart", tracking_number: "7890123456", dispatch_date: "2026-12-01", tracking_provider: "manual", external_tracker_id: null, ...extra });

// ---------------------------------------------------------------- Ship24 parsing
test("Ship24: tracking item → normalised result, provider values only", () => {
  const r = parseShip24Tracking(ship24Tracking());
  assert.equal(r.ok, true);
  assert.equal(r.provider, "ship24");
  assert.equal(r.external_tracker_id, "a1b2c3d4-0000-4000-8000-000000000001");
  assert.equal(r.status_bucket, "delivered");
  assert.equal(r.provider_status_code, "delivery_delivered");
  assert.equal(r.origin_country_code, "IN");
  assert.equal(r.destination_country_code, "GE");
  assert.equal(r.expected_delivery_date, "2026-12-05");
  assert.equal(r.delivered_at, "2026-12-04T12:30:00.000Z");
  // Newest first; a time without offset is read as UTC (never server-local); +05:30 is converted.
  assert.deepEqual(r.events.map((e) => e.event_at), ["2026-12-04T12:30:00.000Z", "2026-12-02T10:00:00.000Z", "2026-12-01T03:30:00.000Z"]);
  assert.equal(r.events[1].title, "Departed facility");
  assert.equal(r.events[1].location, null);
  assert.equal(r.events[1].code, "in_transit");
  assert.equal(r.events[0].fingerprint, "ship24:id:e-3");
  assert.equal(r.provider_status_text, "Delivered");
  assert.equal(r.latest_location, "Tbilisi");
  assert.equal(r.latest_event_at, "2026-12-04T12:30:00.000Z");
});

test("Ship24 LIVE (Blue Dart 17991319850): real scans, Delivered, local IST times, courier route", () => {
  const r = parseShip24Response({ data: { trackings: [ship24LiveBlueDart()] } });
  assert.equal(r.ok, true);
  assert.equal(r.external_tracker_id, "0ab08a35-dd4f-4797-9b02-fde92ecd8dee");
  assert.equal(r.status_bucket, "delivered");
  assert.equal(r.provider_status_code, "delivery_delivered");
  assert.equal(r.provider_status_text, "Shipment Delivered");
  assert.equal(r.latest_location, "Mahendragarh");
  assert.equal(r.events.length, 14);
  assert.equal(new Set(r.events.map((e) => e.fingerprint)).size, 14, "every scan has its own fingerprint");
  // occurrenceDatetime "2026-12-05T11:41:00" (utcOffset null) is 11:41 IST, not 11:41 UTC: both countries are IN.
  assert.equal(r.latest_event_at, "2026-12-05T06:11:00.000Z");
  assert.equal(r.delivered_at, "2026-12-05T06:11:00.000Z");
  assert.equal(r.events.at(-1).title, "Shipment Picked Up");
  assert.equal(r.events.at(-1).location, "Goa");
  assert.equal(r.events.at(-1).event_at, "2026-12-02T13:11:00.000Z");
  assert.equal(r.events.find((e) => e.title === "Shipment Arrived At Hub" && e.location?.startsWith("Goa")).location, "Goa Hub", "double spaces collapsed");
  assert.deepEqual([...new Set(r.events.map((e) => e.status_bucket))], ["delivered", "out_for_delivery", "in_transit"]);
  assert.equal(r.events[0].code, "delivery_delivered");
  assert.equal(r.events[2].code, "in_transit", "statusCode null → milestone");
  assert.deepEqual(r.events.map((e) => e.event_at), [...r.events.map((e) => e.event_at)].sort().reverse(), "newest first");
  assert.equal(r.origin_country_code, "IN");
  assert.equal(r.destination_country_code, "IN");
  assert.equal(r.route_origin, "Goa");
  assert.equal(r.route_destination, "Mahendragarh");
  assert.equal(r.expected_delivery_date, null, "Ship24 sent no estimate: none invented");
  assert.deepEqual(ship24TrackerCourierCodes(r.raw), ["bluedart"]);
});

test("Ship24 LIVE: the tracker registered without courierCode is an honest empty Pending Sync", () => {
  const r = parseShip24Tracking(ship24LiveUnhinted());
  assert.equal(r.ok, true);
  assert.equal(r.status_bucket, "pending_sync");
  assert.deepEqual(r.events, []);
  assert.equal(r.route_origin, null);
  assert.equal(r.route_destination, null);
  assert.deepEqual(ship24TrackerCourierCodes(r.raw), []);
});

test("Ship24: an event's own utcOffset wins; multi-zone parcels read offset-less times as UTC", () => {
  const t = ship24Tracking();
  t.events = [{ eventId: "x", status: "Arrived", occurrenceDatetime: "2026-12-02T10:00:00", utcOffset: "+0400", location: "Tbilisi", statusMilestone: "in_transit" }];
  assert.equal(parseShip24Tracking(t).events[0].event_at, "2026-12-02T06:00:00.000Z");
  t.events[0].utcOffset = null;
  assert.equal(parseShip24Tracking(t).events[0].event_at, "2026-12-02T10:00:00.000Z", "IN → GE: two zones, read as UTC (never guessed)");
  t.events = [{ eventId: "y", status: "Old", datetime: "2026-12-02T10:00:00.000Z", location: null, statusMilestone: "in_transit" }];
  assert.equal(parseShip24Tracking(t).events[0].event_at, "2026-12-02T10:00:00.000Z", "deprecated datetime still read");
});

test("Ship24: a fresh tracker with no events invents nothing", () => {
  const r = parseShip24Response({ data: { trackings: [{ tracker: { trackerId: "t-9", trackingNumber: "X1" }, shipment: { statusMilestone: "pending" }, events: [] }] } });
  assert.equal(r.ok, true);
  assert.equal(r.status_bucket, "pending_sync");
  for (const k of ["provider_status_text", "latest_location", "latest_event_at", "expected_delivery_date", "delivered_at", "origin_country_code", "destination_country_code"]) {
    assert.equal(r[k], null, k);
  }
  assert.deepEqual(r.events, []);
  assert.equal(parseShip24Response({ data: { trackings: [] } }).ok, false);
});

test("Ship24: HTTP errors → quota / rate-limit / auth / rejected", () => {
  assert.equal(ship24HttpFailure(402, null).code, "QUOTA_EXCEEDED");
  assert.equal(ship24HttpFailure(402, null).quotaExceeded, true);
  assert.equal(ship24HttpFailure(403, { errors: [{ code: "quota_limit_reached", message: "Quota" }] }).quotaExceeded, true);
  assert.equal(ship24HttpFailure(429, null).code, "RATE_LIMITED");
  assert.equal(ship24HttpFailure(429, null).quotaExceeded, true);
  assert.equal(ship24HttpFailure(401, null).code, "AUTH_FAILED");
  assert.equal(ship24HttpFailure(400, { errors: [{ code: "invalid", message: "Bad number" }] }).quotaExceeded, false);
  assert.equal(ship24HttpFailure(503, null).transient, true);
});

test("status milestones map to the six buckets", () => {
  assert.equal(mapShip24Milestone("info_received"), "awaiting_pickup");
  assert.equal(mapShip24Milestone("available_for_pickup"), "out_for_delivery");
  assert.equal(mapShip24Milestone("failed_attempt"), "tracking_issue");
  assert.equal(mapShip24Milestone("exception"), "tracking_issue");
  assert.equal(mapShip24Milestone("something_new"), null);
  assert.equal(mapSeventeenTrackStatus("NotFound"), "pending_sync");
  assert.equal(mapSeventeenTrackStatus("InfoReceived"), "awaiting_pickup");
  assert.equal(mapSeventeenTrackStatus("OutForDelivery"), "out_for_delivery");
  assert.equal(mapSeventeenTrackStatus("DeliveryFailure"), "tracking_issue");
  assert.equal(mapSeventeenTrackStatus("Expired"), "tracking_issue");
  assert.equal(mapSeventeenTrackStatus("Delivered"), "delivered");
  assert.equal(mapSeventeenTrackStatus(undefined), null);
});

// ---------------------------------------------------------------- 17TRACK parsing
test("17TRACK: track_info → normalised result; a scan repeated by two providers is kept once", () => {
  const r = parseSeventeenTrackInfo(seventeenItem());
  assert.equal(r.ok, true);
  assert.equal(r.provider, "17track");
  assert.equal(r.external_tracker_id, "794600000001:100003");
  assert.equal(r.status_bucket, "in_transit");
  assert.equal(r.provider_status_text, "Arrived at hub");
  assert.equal(r.provider_status_code, "InTransit_Other");
  assert.equal(r.latest_location, "MUMBAI");
  assert.equal(r.latest_event_at, "2026-12-03T00:30:00.000Z");
  assert.equal(r.expected_delivery_date, "2026-12-08");
  assert.equal(r.delivered_at, null, "not delivered → no delivery time, even though a Delivered milestone key exists");
  assert.equal(r.origin_country_code, "IN");
  assert.equal(r.destination_country_code, "RU");
  assert.equal(r.events.length, 2);
  assert.equal(r.events[1].location, "Panaji, GA, IN", "address used when location is blank");
  assert.equal(r.events[1].status_bucket, "awaiting_pickup");
});

test("17TRACK: delivered uses the Delivered milestone time; registration id round-trips", () => {
  const item = seventeenItem();
  item.track_info.latest_status = { status: "Delivered", sub_status: "Delivered_Other" };
  item.track_info.milestone = [{ key_stage: "Delivered", time_iso: "2026-12-09T15:00:00+05:30" }];
  const r = parseSeventeenTrackInfo(item);
  assert.equal(r.status_bucket, "delivered");
  assert.equal(r.delivered_at, "2026-12-09T09:30:00.000Z");
  assert.deepEqual(parseSeventeenTrackRegistrationId("794600000001:100003"), { number: "794600000001", carrier: 100003 });
  assert.deepEqual(parseSeventeenTrackRegistrationId("EZ1000"), { number: "EZ1000", carrier: null });
});

// ---------------------------------------------------------------- fingerprints
test("fingerprints: provider event ids are used as is; otherwise normalised content hashes", () => {
  assert.equal(courierEventFingerprint("ship24", { providerEventId: "E-1" }), "ship24:id:e-1");
  const a = courierEventFingerprint("17track", { eventAt: "2026-12-03T06:00:00+05:30", code: "InTransit_Other", title: "Arrived at hub", location: "MUMBAI" });
  const b = courierEventFingerprint("17track", { eventAt: "2026-12-03T00:30:00Z", code: "intransit_other", title: "  arrived  AT hub", location: "mumbai " });
  assert.equal(a, b, "same scan, cosmetically different → same fingerprint");
  assert.match(a, /^17track:h:[0-9a-f]{64}$/);
  assert.notEqual(a, courierEventFingerprint("17track", { eventAt: "2026-12-03T00:31:00Z", code: "InTransit_Other", title: "Arrived at hub", location: "MUMBAI" }));
  assert.notEqual(a, courierEventFingerprint("ship24", { eventAt: "2026-12-03T00:30:00Z", code: "InTransit_Other", title: "Arrived at hub", location: "MUMBAI" }));
});

test("fingerprints: a polled scan and the same scan pushed by webhook dedupe", () => {
  const polled = parseSeventeenTrackInfo(seventeenItem()).events.map((e) => e.fingerprint);
  const pushed = parseSeventeenTrackWebhook({ event: "TRACKING_UPDATED", data: seventeenItem() })[0].result.events.map((e) => e.fingerprint);
  assert.deepEqual(pushed, polled);
});

test("timestamps and dates are normalised without guessing", () => {
  assert.equal(toIsoTimestamp("2026-12-01 10:00:00"), "2026-12-01T10:00:00.000Z");
  assert.equal(toIsoTimestamp("2026-12-01"), "2026-12-01T00:00:00.000Z");
  assert.equal(toIsoTimestamp("yesterday"), null);
  assert.equal(toIsoTimestamp(1733000000), null);
  assert.equal(toIsoDate("2026-12-05T23:59:00-08:00"), "2026-12-05");
  assert.equal(toIsoDate("05/12/2026"), null);
});

// ---------------------------------------------------------------- carriers
test("every listed carrier sends verified Ship24 courier codes (max 3); only a custom courier auto-detects", () => {
  const expected = {
    bluedart: ["bluedart", "dhl-global-mail-asia"], dhl_ecommerce: ["dhl-global-mail-asia", "dhl-global-mail", "bluedart"], dtdc: ["dtdc"],
    delhivery: ["delhivery"], india_post: ["in-post"], dhl: ["dhl-express", "dhl"], fedex: ["fedex"], aramex: ["aramex"], xpressbees: ["xpressbees"],
    trackon: ["trackon"], professional_courier: ["the-professional-couriers"], other: [],
  };
  assert.deepEqual(Object.keys(expected).sort(), [...COURIER_SLUGS].sort());
  for (const slug of COURIER_SLUGS) {
    assert.deepEqual(ship24CourierCodes(CARRIERS[slug]), expected[slug], slug);
    assert.ok(CARRIERS[slug].ship24Codes.length <= 3, slug);
  }
});

test("courier-reported route, first-scan wait and the two refresh cooldowns", () => {
  assert.deepEqual(courierRoute({ origin: "Panaji", destination: null, route_origin: "Goa", route_destination: "Mahendragarh" }),
    { origin: "Panaji", originFromCourier: false, destination: "Mahendragarh", destinationFromCourier: true });
  const api = { source: "api" }, manual = { source: "manual" };
  assert.equal(courierRefreshCooldownSeconds({ status_bucket: "pending_sync", events: [] }), COURIER_PENDING_REFRESH_COOLDOWN_SECONDS);
  assert.equal(courierRefreshCooldownSeconds({ status_bucket: "pending_sync", events: [manual] }), 15);
  assert.equal(courierRefreshCooldownSeconds({ status_bucket: "in_transit", events: [api] }), COURIER_REFRESH_COOLDOWN_SECONDS);
  assert.equal(isAwaitingFirstScan({ tracking_provider: "ship24", last_synced_at: "2026-12-05T08:00:00Z", events: [] }), true);
  assert.equal(isAwaitingFirstScan({ tracking_provider: "ship24", last_synced_at: "2026-12-05T08:00:00Z", events: [api] }), false);
  assert.equal(isAwaitingFirstScan({ tracking_provider: "ship24", last_synced_at: null, events: [] }), false);
  assert.equal(isAwaitingFirstScan({ tracking_provider: "manual", last_synced_at: null, events: [manual] }), false);
  assert.equal(sharedLocalOffset("IN", "IN"), "+05:30");
  assert.equal(sharedLocalOffset("IN", null), "+05:30");
  assert.equal(sharedLocalOffset("IN", "GE"), null);
  assert.equal(sharedLocalOffset("RU"), null, "multi-zone country is never guessed");
  assert.equal(sharedLocalOffset(), null);
  assert.equal(toIsoTimestamp("2026-12-05T11:41:00", "+05:30"), "2026-12-05T06:11:00.000Z");
  assert.equal(toIsoTimestamp("2026-12-05T11:41:00+01:00", "+05:30"), "2026-12-05T10:41:00.000Z", "an explicit offset always wins");
});

test("carrier catalog covers every slug and builds official tracking links", () => {
  assert.deepEqual(Object.keys(CARRIERS).sort(), [...COURIER_SLUGS].sort());
  assert.deepEqual(carrierTrackingUrl("dhl", " JD01 46/0 "), { url: "https://www.dhl.com/in-en/home/tracking/tracking-express.html?submit=1&tracking-id=JD01%2046%2F0", prefilled: true });
  assert.deepEqual(carrierTrackingUrl("fedex", "794600000001"), { url: "https://www.fedex.com/fedextrack/?trknbr=794600000001", prefilled: true });
  assert.equal(carrierTrackingUrl("bluedart", "7890123456").url.endsWith("trackNo=7890123456"), true);
  assert.deepEqual(carrierTrackingUrl("india_post", "EE123456789IN"), { url: CARRIERS.india_post.trackingPage, prefilled: false });
  assert.equal(carrierTrackingUrl("other", "X1"), null);
  assert.equal(carrierTrackingUrl("unknown-slug", "X1"), null);
  assert.deepEqual(universalTrackingUrls("EE 1"), { ship24: "https://www.ship24.com/tracking?p=EE%201", seventeenTrack: "https://t.17track.net/en#nums=EE%201" });
  for (const c of Object.values(CARRIERS)) if (c.deepLink) assert.ok(c.deepLink.startsWith("https://") && c.deepLink.includes("{n}"), c.slug);
});

// ---------------------------------------------------------------- registry: auto-selection and fallbacks
test("no API key → PROVIDER_NOT_CONFIGURED and no network call (never fake events)", async () => {
  const { fetchImpl, calls } = stubFetch({});
  const registry = createCourierRegistry({}, fetchImpl);
  for (const r of [await registry.register(shipment()), await registry.refresh(shipment({ tracking_provider: "ship24", external_tracker_id: "t-1" }))]) {
    assert.equal(r.ok, false);
    assert.equal(r.code, "PROVIDER_NOT_CONFIGURED");
  }
  assert.equal(calls.length, 0);
  assert.equal(createCourierRegistry({ SHIP24_API_KEY: "   " }, fetchImpl).providers.length, 0, "blank keys do not count");
});

test("Ship24 is preferred; register POSTs /trackers/track with the bearer key", async () => {
  const { fetchImpl, calls } = stubFetch({ "POST /trackers/track": { status: 201, body: { data: { trackings: [ship24Tracking()] } } } });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24", SEVENTEENTRACK_API_KEY: "k17" }, fetchImpl).register(shipment());
  assert.equal(r.ok, true);
  assert.equal(r.provider, "ship24");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].headers.Authorization, "Bearer s24");
  assert.deepEqual(calls[0].body, {
    trackingNumber: "7890123456", courierCode: ["bluedart", "dhl-global-mail-asia"], shippingDate: "2026-12-01T00:00:00.000Z", originCountryCode: "IN",
  }, "verified Ship24 codes + India origin for a domestic carrier");
});

test("Ship24: a custom courier is registered with auto-detect (no codes, no country guess)", async () => {
  const { fetchImpl, calls } = stubFetch({ "POST /trackers/track": { status: 201, body: { data: { trackings: [ship24Tracking()] } } } });
  await createCourierRegistry({ SHIP24_API_KEY: "s24" }, fetchImpl).register(shipment({ courier_slug: "other" }));
  assert.deepEqual(calls[0].body, { trackingNumber: "7890123456", shippingDate: "2026-12-01T00:00:00.000Z" });
});

test("Ship24 refresh: an empty tracker registered without codes is re-created with them (live scans) and the old one unsubscribed", async () => {
  const old = "19e69696-aaa9-4d84-81b1-e70fca2a5f49";
  const { fetchImpl, calls } = stubFetch({
    [`GET /trackers/${old}/results`]: { body: { data: { trackings: [ship24LiveUnhinted()] } } },
    "GET /trackers/search/17991319850/results": { body: { data: { trackings: [ship24LiveUnhinted()] } } },
    "POST /trackers/track": { status: 201, body: { data: { trackings: [ship24LiveBlueDart()] } } },
    [`PATCH /trackers/${old}`]: { body: { data: { tracker: { trackerId: old, isSubscribed: false } } } },
  });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24" }, fetchImpl)
    .refresh(shipment({ tracking_number: "17991319850", tracking_provider: "ship24", external_tracker_id: old }));
  assert.equal(r.ok, true);
  assert.equal(r.external_tracker_id, "0ab08a35-dd4f-4797-9b02-fde92ecd8dee");
  assert.equal(r.status_bucket, "delivered");
  assert.equal(r.events.length, 14);
  assert.deepEqual(calls.map((c) => c.method), ["GET", "GET", "POST", "PATCH"]);
  assert.deepEqual(calls[2].body.courierCode, ["bluedart", "dhl-global-mail-asia"]);
  assert.equal(calls[2].body.trackingNumber, "17991319850");
  assert.deepEqual(calls[3].body, { isSubscribed: false });
});

test("Ship24 refresh: an existing hinted tracker with scans is adopted (no new credit), re-subscribed, old one unsubscribed", async () => {
  const old = "19e69696-aaa9-4d84-81b1-e70fca2a5f49";
  const found = ship24LiveBlueDart();
  found.tracker.isSubscribed = false;
  const other = ship24LiveBlueDart();
  other.tracker = { ...other.tracker, trackerId: "foreign", courierCode: ["dtdc"] };
  const { fetchImpl, calls } = stubFetch({
    [`GET /trackers/${old}/results`]: { body: { data: { trackings: [ship24LiveUnhinted()] } } },
    "GET /trackers/search/17991319850/results": { body: { data: { trackings: [other, found, ship24LiveUnhinted()] } } },
    "PATCH /trackers/0ab08a35-dd4f-4797-9b02-fde92ecd8dee": { body: { data: {} } },
    [`PATCH /trackers/${old}`]: { body: { data: {} } },
  });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24" }, fetchImpl)
    .refresh(shipment({ tracking_number: "17991319850", tracking_provider: "ship24", external_tracker_id: old }));
  assert.equal(r.external_tracker_id, "0ab08a35-dd4f-4797-9b02-fde92ecd8dee", "a tracker hinted with another courier is never adopted");
  assert.equal(r.events.length, 14);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.body ? JSON.stringify(c.body) : ""}`.trim()),
    ["GET", "GET", 'PATCH {"isSubscribed":true}', 'PATCH {"isSubscribed":false}']);
  assert.ok(!calls.some((c) => c.method === "POST"), "no new tracker");
});

test("Ship24 refresh: a tracker already hinted with our codes is only read (no re-registration)", async () => {
  const hinted = ship24LiveUnhinted();
  hinted.tracker.courierCode = ["bluedart", "dhl-global-mail-asia"];
  const { fetchImpl, calls } = stubFetch({ "GET /trackers/t-1/results": { body: { data: { trackings: [hinted] } } } });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24" }, fetchImpl).refresh(shipment({ tracking_provider: "ship24", external_tracker_id: "t-1" }));
  assert.equal(r.status_bucket, "pending_sync");
  assert.equal(calls.length, 1);
  const custom = stubFetch({ "GET /trackers/t-2/results": { body: { data: { trackings: [ship24LiveUnhinted()] } } } });
  await createCourierRegistry({ SHIP24_API_KEY: "s24" }, custom.fetchImpl).refresh(shipment({ courier_slug: "other", tracking_provider: "ship24", external_tracker_id: "t-2" }));
  assert.equal(custom.calls.length, 1, "a custom courier has no codes to add");
});

test("Ship24 refresh: if re-creating the tracker fails, the failure is returned and the old tracker is left alone", async () => {
  const { fetchImpl, calls } = stubFetch({
    "GET /trackers/t-3/results": { body: { data: { trackings: [ship24LiveUnhinted()] } } },
    "GET /trackers/search/7890123456/results": { status: 500, body: null },
    "POST /trackers/track": { status: 402, body: null },
  });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24" }, fetchImpl).refresh(shipment({ tracking_provider: "ship24", external_tracker_id: "t-3" }));
  assert.equal(r.ok, false);
  assert.equal(r.code, "QUOTA_EXCEEDED");
  assert.deepEqual(calls.map((c) => c.method), ["GET", "GET", "POST"]);
  assert.equal(ship24HttpFailure(400, { errors: [{ code: "tracker_conflict", message: "x" }] }).message.includes("dispatch date"), true);
});

for (const status of [402, 429]) {
  test(`Ship24 ${status} (quota / rate limit) → falls back to 17TRACK`, async () => {
    const { fetchImpl, calls } = stubFetch({
      "POST /trackers/track": { status, body: { errors: [{ code: "quota_limit_reached" }] } },
      "POST /register": { body: { code: 0, data: { accepted: [{ number: "7890123456", carrier: 100013 }], rejected: [] } } },
      "POST /gettrackinfo": { body: { code: 0, data: { accepted: [{ ...seventeenItem(), number: "7890123456", carrier: 100013 }], rejected: [] } } },
    });
    const r = await createCourierRegistry({ SHIP24_API_KEY: "s24", SEVENTEENTRACK_API_KEY: "k17" }, fetchImpl).register(shipment());
    assert.equal(r.ok, true);
    assert.equal(r.provider, "17track");
    assert.equal(r.external_tracker_id, "7890123456:100013");
    assert.equal(calls[1].headers["17token"], "k17");
    assert.deepEqual(calls[1].body, [{ number: "7890123456", ship_date: "2026-12-01" }]);
    assert.deepEqual(calls[2].body, [{ number: "7890123456", carrier: 100013 }]);
  });
}

test("a non-quota Ship24 error does not spend another provider's credit", async () => {
  const { fetchImpl, calls } = stubFetch({ "POST /trackers/track": { status: 400, body: { errors: [{ code: "invalid_tracking_number", message: "Invalid" }] } } });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24", SEVENTEENTRACK_API_KEY: "k17" }, fetchImpl).register(shipment());
  assert.equal(r.ok, false);
  assert.equal(r.code, "TRACKING_REJECTED");
  assert.equal(calls.length, 1);
});

test("all providers out of quota → QUOTA_EXCEEDED (nothing faked)", async () => {
  const { fetchImpl } = stubFetch({
    "POST /trackers/track": { status: 402, body: {} },
    "POST /register": { body: { code: -18019908, data: { errors: [{ code: -18019908, message: "Your quotas have ran out." }] } } },
  });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24", SEVENTEENTRACK_API_KEY: "k17" }, fetchImpl).register(shipment());
  assert.equal(r.ok, false);
  assert.equal(r.code, "QUOTA_EXCEEDED");
  assert.equal(r.provider, "17track");
});

test("refresh reads the existing Ship24 tracker with GET …/results (no new shipment credit)", async () => {
  const { fetchImpl, calls } = stubFetch({ "GET /trackers/t%2F1/results": { body: { data: { trackings: [ship24Tracking()] } } } });
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24" }, fetchImpl).refresh(shipment({ tracking_provider: "ship24", external_tracker_id: "t/1" }));
  assert.equal(r.ok, true);
  assert.deepEqual(calls.map((c) => c.method), ["GET"]);
});

test("refresh of a 17TRACK parcel uses gettrackinfo only; an already-registered number is read, not re-registered", async () => {
  const read = stubFetch({ "POST /gettrackinfo": { body: { code: 0, data: { accepted: [seventeenItem()], rejected: [] } } } });
  const r = await createCourierRegistry({ SEVENTEENTRACK_API_KEY: "k17" }, read.fetchImpl).refresh(shipment({ tracking_provider: "17track", external_tracker_id: "794600000001:100003" }));
  assert.equal(r.ok, true);
  assert.deepEqual(read.calls.map((c) => c.url.split("/").at(-1)), ["gettrackinfo"]);
  assert.deepEqual(read.calls[0].body, [{ number: "794600000001", carrier: 100003 }]);

  const again = stubFetch({
    "POST /register": { body: { code: 0, data: { accepted: [], rejected: [{ number: "794600000001", error: { code: -18019901, message: "already registered" } }] } } },
    "POST /gettrackinfo": { body: { code: 0, data: { accepted: [seventeenItem()], rejected: [] } } },
  });
  const r2 = await createCourierRegistry({ SEVENTEENTRACK_API_KEY: "k17" }, again.fetchImpl).register(shipment({ courier_slug: "fedex", tracking_number: "794600000001" }));
  assert.equal(r2.ok, true);
  assert.deepEqual(again.calls[0].body, [{ number: "794600000001", carrier: 100003, ship_date: "2026-12-01" }], "verified FedEx carrier key is sent");
});

test("a just-registered 17TRACK number with no data yet is an honest empty result", async () => {
  const { fetchImpl } = stubFetch({
    "POST /register": { body: { code: 0, data: { accepted: [{ number: "EZ1", carrier: 0 }], rejected: [] } } },
    "POST /gettrackinfo": { body: { code: 0, data: { accepted: [], rejected: [] } } },
  });
  const r = await createCourierRegistry({ SEVENTEENTRACK_API_KEY: "k17" }, fetchImpl).register(shipment({ tracking_number: "EZ1" }));
  assert.equal(r.ok, true);
  assert.equal(r.status_bucket, null);
  assert.deepEqual(r.events, []);
  assert.equal(r.external_tracker_id, "EZ1");
});

test("network failures are transient provider failures, never thrown", async () => {
  const r = await createCourierRegistry({ SHIP24_API_KEY: "s24" }, async () => { throw new TypeError("fetch failed"); }).register(shipment());
  assert.equal(r.ok, false);
  assert.equal(r.code, "NETWORK_ERROR");
  assert.equal(r.transient, true);
});

test("sync payload carries provider values and events, and failures carry only the error", () => {
  const p = toCourierSyncPayload(parseShip24Tracking(ship24Tracking()));
  assert.equal(p.ok, true);
  assert.equal(p.events.length, 3);
  assert.equal(p.route_origin, "Panaji");
  assert.equal(p.route_destination, "Tbilisi");
  assert.deepEqual(Object.keys(p.events[0]).sort(), ["code", "event_at", "fingerprint", "location", "raw", "status_bucket", "title"]);
  assert.deepEqual(toCourierSyncPayload({ ok: false, provider: "ship24", code: "NETWORK_ERROR", message: "x", transient: true, quotaExceeded: false }),
    { ok: false, provider: "ship24", error_code: "NETWORK_ERROR", error_message: "x" });
});

// ---------------------------------------------------------------- webhooks
test("Ship24 webhook: bearer secret verified in constant time; payload parsed", () => {
  assert.equal(verifyShip24Webhook("Bearer whsec", "whsec"), true);
  assert.equal(verifyShip24Webhook("Bearer whsec2", "whsec"), false);
  assert.equal(verifyShip24Webhook(null, "whsec"), false);
  assert.equal(verifyShip24Webhook("Bearer ", ""), false, "no secret configured → always refused");
  const body = { trackings: [ship24Tracking()] };
  assert.equal(detectWebhookProvider(body, null), "ship24");
  const [u] = parseShip24Webhook(body);
  assert.equal(u.externalId, "a1b2c3d4-0000-4000-8000-000000000001");
  assert.equal(u.trackingNumber, "7890123456");
  assert.equal(u.result.status_bucket, "delivered");
});

test("17TRACK webhook: sign = sha256(body + '/' + key); only TRACKING_UPDATED is applied", () => {
  const raw = JSON.stringify({ event: "TRACKING_UPDATED", data: seventeenItem() });
  const sign = createHash("sha256").update(`${raw}/k17`).digest("hex");
  assert.equal(seventeenTrackSignature(raw, "k17"), sign);
  assert.equal(verifySeventeenTrackWebhook(raw, sign, "k17"), true);
  assert.equal(verifySeventeenTrackWebhook(raw, sign.toUpperCase(), "k17"), true);
  assert.equal(verifySeventeenTrackWebhook(raw + " ", sign, "k17"), false, "body tampering is detected");
  assert.equal(verifySeventeenTrackWebhook(raw, sign, undefined), false);
  assert.equal(detectWebhookProvider(JSON.parse(raw), null), "17track");
  assert.equal(detectWebhookProvider({}, "ship24"), "ship24");
  assert.equal(detectWebhookProvider({ hello: 1 }, null), null);
  const [u] = parseSeventeenTrackWebhook(JSON.parse(raw));
  assert.equal(u.externalId, "794600000001:100003");
  assert.equal(u.trackingNumber, "794600000001");
  assert.deepEqual(parseSeventeenTrackWebhook({ event: "TRACKING_STOPPED", data: seventeenItem() }), []);
});

// ---------------------------------------------------------------- trackable document classification
// The real active templates (codes + titles + folders) of georgia_v2 and russia_v1 as 040 found them (031/032).
const GEORGIA = [
  [1, "STUDENT_PASSPORT", "Student Passport", "DOCUMENT_COLLECTION"], [1, "INITIAL_PAYMENT", "Initial Payment", null, true], [1, "ADMISSION_FEE", "Admission Fee", "INITIAL_PAYMENT"],
  [1, "DOCUMENT_COLLECTION", "Document Collection", null, true], [1, "CLASS_10_MARKSHEET", "Class 10th Marksheet", "DOCUMENT_COLLECTION"],
  [1, "ADMISSION_FEE_RECEIPT", "Admission Fee Receipt", "INITIAL_PAYMENT"], [1, "CLASS_12_MARKSHEET", "Class 12th Marksheet", "DOCUMENT_COLLECTION"],
  [1, "TEST_SCHEDULE", "Test Schedule"], [1, "APPLICATION_SUBMISSION", "Application Submission"],
  [1, "CLASS_12_LEAVING_CERTIFICATE", "Class 12th Leaving Certificate", "DOCUMENT_COLLECTION"], [1, "BIRTH_CERTIFICATE", "Birth Certificate", "DOCUMENT_COLLECTION"],
  [1, "DEMAND_NOTE", "Demand Note"], [1, "AADHAAR_CARD", "Aadhaar Card", "DOCUMENT_COLLECTION"], [1, "PAN_CARD", "PAN Card", "DOCUMENT_COLLECTION"],
  [1, "MOTHER_AADHAAR_CARD", "Mother's Aadhaar Card", "DOCUMENT_COLLECTION"], [1, "MOTHER_PAN_CARD", "Mother's PAN Card", "DOCUMENT_COLLECTION"],
  [1, "FATHER_AADHAAR_CARD", "Father's Aadhaar Card", "DOCUMENT_COLLECTION"], [1, "FATHER_PAN_CARD", "Father's PAN Card", "DOCUMENT_COLLECTION"],
  [1, "MOTHER_PASSPORT", "Mother's Passport", "DOCUMENT_COLLECTION"], [1, "FATHER_PASSPORT", "Father's Passport", "DOCUMENT_COLLECTION"],
  [2, "PAYMENT_PROCESSING", "Payment Processing", null, true], [2, "FIRST_INSTALMENT_RECEIPT", "First Instalment Receipt", "PAYMENT_PROCESSING"],
  [2, "PAYMENT_PROOF", "Payment Proof", "PAYMENT_PROCESSING"], [2, "TT_COPY_BANK_STATEMENT", "TT Copy Bank Statement", "PAYMENT_PROCESSING"],
  [3, "EQE_APPLICATION", "EQE Application"], [3, "APPLICATION_LETTER", "Application Letter"], [3, "EQE_DOCUMENT", "EQE Document"], [3, "MINISTRY_DECREE", "Ministry Decree"],
  [3, "RECTOR", "Rector"], [3, "INVITATION_LETTER", "Invitation Letter"], [3, "HOSTEL", "Hostel"], [3, "INSURANCE", "Insurance"], [3, "BANK_STATEMENT", "Bank Statement"],
  [4, "VISA_APPLICATION", "Visa Application", null, true], [4, "VISA_DOCUMENT", "Visa Document", null, true],
  [4, "VISA_APPLICATION_FORM", "Visa Application Form", "VISA_APPLICATION"], [4, "VISA_PAYMENT_RECEIPT", "Visa Payment Receipt", "VISA_APPLICATION"],
  [4, "FINANCIAL_SPONSOR", "Financial Sponsor", "VISA_DOCUMENT"], [4, "NAME_DIVERSION", "Name Diversion", "VISA_DOCUMENT", false, "name_diversion"],
  [4, "VISA_NOC", "NOC", "VISA_DOCUMENT"], [4, "POWER_OF_ATTORNEY", "Power of Attorney", "VISA_DOCUMENT"], [4, "LETTER_OF_AUTHORITY", "Letter of Authority", "VISA_DOCUMENT"],
  [4, "UNDERTAKING", "Undertaking", "VISA_DOCUMENT"], [4, "BIRTH_CERTIFICATE_APOSTILLE", "Birth Certificate Apostille", "VISA_DOCUMENT"],
  [5, "VISA_RECEIVED", "Visa Received"],
  [6, "HOSTEL_RECEIPT_PERSONAL_EXPENSES", "Hostel Receipt & Personal Expenses", null, true], [6, "HOSTEL_RECEIPT", "Hostel Receipt", "HOSTEL_RECEIPT_PERSONAL_EXPENSES"],
  [6, "PERSONAL_EXPENSES_RECEIPT", "Personal Expenses Receipt", "HOSTEL_RECEIPT_PERSONAL_EXPENSES"],
  [6, "SECOND_INSTALMENT_TRC_DOCUMENTATION", "Second Instalment, TRC & Documentation Fee", null, true],
  [6, "SECOND_INSTALMENT_RECEIPT", "Second Instalment Receipt", "SECOND_INSTALMENT_TRC_DOCUMENTATION"], [6, "TRC_PAYMENT_RECEIPT", "TRC Payment Receipt", "SECOND_INSTALMENT_TRC_DOCUMENTATION"],
  [6, "DOCUMENTATION_PAYMENT_RECEIPT", "Documentation Payment Receipt", "SECOND_INSTALMENT_TRC_DOCUMENTATION"], [6, "TRC", "TRC", "SECOND_INSTALMENT_TRC_DOCUMENTATION"],
  [6, "ENDORSEMENT_LETTER_NOC", "Endorsement Letter & NOC", null, true], [6, "ENDORSEMENT_LETTER", "Endorsement Letter", "ENDORSEMENT_LETTER_NOC"],
  [6, "NOC_UNIVERSITY", "NOC – University", "ENDORSEMENT_LETTER_NOC"], [6, "FLIGHT_TICKET", "Flight Ticket"],
];
const RUSSIA = [
  ...GEORGIA.filter(([stage, code]) => stage === 1 && !["TEST_SCHEDULE", "DEMAND_NOTE"].includes(code)),
  [2, "ADMISSION_LETTER", "Admission Letter"], [2, "INVITATION_LETTER", "Invitation Letter"], [2, "HIV_TEST", "HIV Test"],
  [3, "MARKSHEET_APOSTILLE", "10th/12th Marksheet Apostille", null, true],
  [3, "CLASS_10_MARKSHEET_APOSTILLE", "Class 10th Marksheet Apostille", "MARKSHEET_APOSTILLE"], [3, "CLASS_12_MARKSHEET_APOSTILLE", "Class 12th Marksheet Apostille", "MARKSHEET_APOSTILLE"],
  [3, "VISA_APPLICATION", "Visa Application"], [3, "VISA_PAYMENT_RECEIPT", "Visa Payment Receipt"],
  [4, "PAYMENT", "Payment", null, true], ...["FIRST_INSTALMENT_RECEIPT", "SECOND_INSTALMENT_RECEIPT", "HOSTEL_RECEIPT", "MEDICAL_CHARGE_RECEIPT", "DOCUMENTATION_PAYMENT_RECEIPT", "PERSONAL_EXPENSES_RECEIPT"]
    .map((code) => [4, code, code.split("_").map((w) => w[0] + w.slice(1).toLowerCase()).join(" "), "PAYMENT"]),
  [5, "FLIGHT_TICKET", "Flight Ticket"],
];

/** Builds a student's items + template-code map from template rows (codes → ids exactly as the snapshot does). */
function studentFrom(rows, { withCodes = true, overrides = {} } = {}) {
  const idOf = (code) => `item-${code}`;
  const items = rows.map(([stage, code, title, parent, folder = false, special = null], i) => ({
    id: idOf(code), student_id: "st", stage_number: stage, stage_short_name: `Stage ${stage}`, stage_full_name: `Stage ${stage}`,
    parent_item_id: parent ? idOf(parent) : null, template_item_id: `tpl-${code}`, title, is_folder: folder, requires_upload: !folder,
    condition_rule: "none", status: "pending", sort_order: i, is_optional: false, special_kind: special, person: null, is_archived: false,
    apostille_status: "pending", is_activation_payment: false, completed_before_exclusion: false, step_code: null, payment_category: null,
    tab_category: "student", assigned_to: null, remarks: null, created_at: "", updated_at: "", ...(overrides[code] ?? {}),
  }));
  const templateCodes = withCodes ? Object.fromEntries(rows.map(([, code]) => [`tpl-${code}`, code])) : {};
  return { items, templateCodes };
}

test("every georgia_v2 / russia_v1 template code is explicitly decided (trackable or digital)", () => {
  const decided = new Set([...Object.keys(TRACKABLE_CODE_RULES), ...DIGITAL_ONLY_CODES]);
  const folders = new Set([...GEORGIA, ...RUSSIA].filter((r) => r[4] === true).map((r) => r[1]));
  for (const [, code] of [...GEORGIA, ...RUSSIA]) if (!folders.has(code)) assert.ok(decided.has(code), code);
});

test("Georgia: the physical courier documents, in checklist order", () => {
  const docs = classifyTrackableDocuments({ ...studentFrom(GEORGIA), files: [] });
  assert.deepEqual(docs.map((d) => d.key), [
    "STUDENT_PASSPORT", "CLASS_10_MARKSHEET", "CLASS_12_MARKSHEET", "CLASS_12_LEAVING_CERTIFICATE", "BIRTH_CERTIFICATE",
    "INVITATION_LETTER",
    "FINANCIAL_SPONSOR", "NAME_DIVERSION", "VISA_NOC", "POWER_OF_ATTORNEY", "LETTER_OF_AUTHORITY", "UNDERTAKING", "BIRTH_CERTIFICATE_APOSTILLE",
    "VISA_RECEIVED",
    "TRC", "NOC_UNIVERSITY",
  ]);
  assert.ok(docs.every((d) => d.matched_by === "code" && !d.is_custom));
  assert.equal(docs.find((d) => d.key === "FINANCIAL_SPONSOR").category, "financial_original");
  assert.equal(docs.find((d) => d.key === "BIRTH_CERTIFICATE_APOSTILLE").category, "apostille");
  assert.equal(docs.find((d) => d.key === "STUDENT_PASSPORT").category_label, "Passport");
});

test("Russia: originals, invitation, HIV certificate and marksheet apostilles", () => {
  const docs = classifyTrackableDocuments({ ...studentFrom(RUSSIA), files: [] });
  assert.deepEqual(docs.map((d) => d.key), [
    "STUDENT_PASSPORT", "CLASS_10_MARKSHEET", "CLASS_12_MARKSHEET", "CLASS_12_LEAVING_CERTIFICATE", "BIRTH_CERTIFICATE",
    "INVITATION_LETTER", "HIV_TEST", "CLASS_10_MARKSHEET_APOSTILLE", "CLASS_12_MARKSHEET_APOSTILLE",
  ]);
});

test("legacy layout (no template codes) is classified by title, digital uploads excluded", () => {
  const legacy = [
    [1, "A", "Student Passport"], [1, "B", "Initial Payment – ₹50,000"], [1, "C", "Class 10th Marksheet"], [1, "D", "Aadhaar Card"],
    [3, "E", "Acceptance Letter"], [3, "F", "Invitation Letter"], [4, "G", "Visa Doc", null, true], [4, "H", "Affidavit", "G"], [4, "I", "NOC", "G"],
    [5, "J", "Visa Received"], [5, "K", "Visa Payment Receipt"], [6, "L", "NOC – University"], [6, "M", "TRC"], [6, "N", "Flight Ticket"],
    [6, "O", "Original Degree Certificate (Notarised)"], [6, "P", "Passport Photo"],
  ];
  const docs = classifyTrackableDocuments({ ...studentFrom(legacy, { withCodes: false }), files: [] });
  assert.deepEqual(docs.map((d) => [d.document_name, d.matched_by]), [
    ["Student Passport", "title"], ["Class 10th Marksheet", "title"], ["Invitation Letter", "title"], ["Affidavit", "title"], ["NOC", "title"],
    ["Visa Received", "title"], ["NOC – University", "title"], ["TRC", "title"], ["Original Degree Certificate (Notarised)", "keyword"],
  ]);
  assert.equal(docs.find((d) => d.document_name === "NOC – University").key, "title:noc_university");
  assert.equal(classifyItem({ title: "Hostel Fee Payment Screenshot", is_folder: false, special_kind: null }, null), null);
  assert.equal(classifyItem({ title: "Apostilled Transcript", is_folder: false, special_kind: null }, null).category, "apostille");
});

test("not-applicable / archived items are never offered; Name Diversion offers its people", () => {
  const rows = GEORGIA.filter(([stage]) => stage === 4);
  const { items, templateCodes } = studentFrom(rows, { overrides: {
    VISA_NOC: { status: "not_applicable" }, POWER_OF_ATTORNEY: { is_archived: true },
  } });
  const nd = items.find((i) => i.title === "Name Diversion");
  for (const [n, person] of [[1, "Child"], [2, "Mother"]]) {
    items.push({ ...nd, id: `nd-${person}`, parent_item_id: nd.id, template_item_id: null, title: `Name Diversion – ${person}`, special_kind: null, person, sort_order: n });
  }
  const docs = classifyTrackableDocuments({ items, templateCodes, files: [] });
  const keys = docs.map((d) => d.key);
  assert.ok(!keys.includes("VISA_NOC") && !keys.includes("POWER_OF_ATTORNEY"));
  assert.ok(!keys.includes("NAME_DIVERSION"), "the parent is replaced by its people");
  assert.deepEqual(docs.filter((d) => d.person).map((d) => [d.key, d.document_name]),
    [["NAME_DIVERSION:child", "Name Diversion – Child"], ["NAME_DIVERSION:mother", "Name Diversion – Mother"]]);
});

test("existing CRM files and earlier dispatches are linked (no duplicate uploads)", () => {
  const { items, templateCodes } = studentFrom(GEORGIA.filter(([stage]) => stage === 1));
  const file = (id, item, kind, current = true) => ({ id, dms_item_id: `item-${item}`, student_id: "st", file_name: `${id}.pdf`, storage_path: `dms/st/${id}.pdf`,
    mime_type: "application/pdf", file_size: 10, version_number: 1, is_current: current, replaced_by_file_id: null, uploaded_by: "u", uploaded_at: "2026-11-01T00:00:00Z",
    file_kind: kind, payment_id: null, payment_file_role: null });
  const files = [file("f1", "CLASS_10_MARKSHEET", "original"), file("f2", "CLASS_10_MARKSHEET", "apostille"), file("f0", "CLASS_10_MARKSHEET", "original", false), file("f3", "AADHAAR_CARD", "original")];
  const dispatches = [
    { student_dms_item_id: "item-CLASS_10_MARKSHEET", shipment_id: "s1", courier_name: "DTDC", tracking_number: "D1", status_bucket: "delivered", dispatch_date: "2026-11-02", created_at: "2026-11-02T00:00:00Z" },
    { student_dms_item_id: "item-CLASS_10_MARKSHEET", shipment_id: "s2", courier_name: "DHL Express", tracking_number: "D2", status_bucket: "in_transit", dispatch_date: "2026-11-20", created_at: "2026-11-20T00:00:00Z" },
  ];
  const docs = classifyTrackableDocuments({ items, templateCodes, files, dispatches });
  const m10 = docs.find((d) => d.key === "CLASS_10_MARKSHEET");
  assert.deepEqual(m10.files.map((f) => f.id), ["f1", "f2"], "current files only");
  assert.equal(m10.apostilled, true);
  assert.deepEqual(m10.dispatches.map((d) => d.shipment_id), ["s2", "s1"], "newest dispatch first; re-dispatch keeps history");
  assert.equal(docs.some((d) => d.files.some((f) => f.id === "f3")), false, "digital Aadhaar scan is not a courier document");
  assert.equal(docs.find((d) => d.key === "CLASS_12_MARKSHEET").apostilled, false);
});
