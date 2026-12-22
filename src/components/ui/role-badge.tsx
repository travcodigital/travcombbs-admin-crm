import { crmRoleLabel } from "@/lib/auth-model";
import type { CrmRole } from "@/types/database";
import { StatusBadge } from "./status-badge";

/** Owner / Admin: the same badge in User Management and Activity Logs. */
export function RoleBadge({ role }: { role: CrmRole }) {
  return <StatusBadge size="xs" dot={false} tone={role === "owner" ? "violet" : "blue"} label={crmRoleLabel(role)} />;
}
