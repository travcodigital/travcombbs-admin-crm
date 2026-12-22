import { StatusBadge, type BadgeTone } from "@/components/ui/status-badge";
import { activityActionLabel, activityActionTone, type ActivityTone } from "@/lib/activity-log-model";

const BADGE_TONE: Record<ActivityTone, BadgeTone> = { green: "emerald", red: "rose", amber: "amber", blue: "blue", slate: "slate" };

export function ActionBadge({ action }: { action: string }) {
  return <StatusBadge tone={BADGE_TONE[activityActionTone(action)]} label={activityActionLabel(action)} />;
}
