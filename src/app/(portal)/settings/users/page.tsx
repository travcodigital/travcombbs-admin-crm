import type { Metadata } from "next";
import { requireOwnerPage } from "@/lib/auth";
import { listCrmUsers } from "@/lib/workflow-engine";
import { getOwnerMfaStatus } from "@/app/actions/mfa";
import { SettingsTabs } from "@/components/settings/settings-tabs";
import { UserManagement } from "@/components/settings/user-management";
import { OwnerMfaCard } from "@/components/settings/owner-mfa-card";

export const metadata: Metadata = { title: "User Management" };

/** 052 Owner only: proxy-guarded, then requireOwnerPage() here, then crm_list_users re-checks in the database. */
export default async function UserManagementPage() {
  await requireOwnerPage();
  const [users, mfa] = await Promise.all([listCrmUsers(), getOwnerMfaStatus()]);
  if (!users.ok) throw new Error(users.error.message);

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="max-sm:sr-only">
        <h1 className="text-[22px] font-semibold leading-7 text-ink">Settings</h1>
        <p className="mt-0.5 text-[13px] text-ink-3">Team access · Owner only</p>
      </div>
      <SettingsTabs active="users" isOwner />
      <UserManagement users={users.data} />
      {mfa.ok ? <OwnerMfaCard status={mfa.data} /> : null}
    </div>
  );
}
