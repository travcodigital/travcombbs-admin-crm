// Plain (server + client) module: tab ids for the cockpit `?tab=` param.
export type CockpitTab = "overview" | "stages" | "timeline" | "payments" | "documents" | "visa" | "travel" | "activity" | "neet" | "tracking" | "settings";
export const COCKPIT_TABS: { value: CockpitTab; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "stages", label: "Stages" },
  { value: "timeline", label: "Timeline" },
  { value: "payments", label: "Payments" },
  { value: "documents", label: "Documents" },
  { value: "visa", label: "Visa" },
  { value: "travel", label: "Travel" },
  { value: "activity", label: "Activity" },
  { value: "neet", label: "NEET" },
  { value: "tracking", label: "Tracking" },
  { value: "settings", label: "Settings" },
];
export function isCockpitTab(v: unknown): v is CockpitTab {
  return typeof v === "string" && COCKPIT_TABS.some((t) => t.value === v);
}
/** Resolves `?tab=`; the retired combined `travel-visa` tab (018) opens Visa so old links keep working. */
export function resolveCockpitTab(v: unknown): CockpitTab {
  if (v === "travel-visa") return "visa";
  return isCockpitTab(v) ? v : "overview";
}
