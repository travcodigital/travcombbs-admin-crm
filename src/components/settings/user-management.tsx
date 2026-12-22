"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Check, ChevronDown, Copy, Eye, EyeOff, KeyRound, LoaderCircle, Lock, Pencil, RotateCcw, ShieldCheck, TriangleAlert, UserMinus, UserPlus, Users, Wand2,
} from "lucide-react";
import { createUserAction, reactivateUserAction, removeUserAction, resetUserPasswordAction, updateUserAction } from "@/app/actions/users";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, inputClass } from "@/components/ui/form";
import { Modal } from "@/components/ui/modal";
import { RoleBadge } from "@/components/ui/role-badge";
import { SearchInput } from "@/components/ui/search-input";
import { CountPill, StatusBadge } from "@/components/ui/status-badge";
import { Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { CRM_ROLE_GROUP_LABEL, PASSWORD_MIN, generateStrongPassword } from "@/lib/auth-model";
import { cn, formatDateIN, includesQuery, initials } from "@/lib/utils";
import type { CrmUserListItem } from "@/lib/workflow-engine";

type Dialog = { kind: "add" } | { kind: "edit" | "password" | "remove"; user: CrmUserListItem };
type RowActions = { open: (kind: "edit" | "password" | "remove", user: CrmUserListItem) => void; reactivate: (user: CrmUserListItem) => void; reactivating: string | null };

const nameOf = (u: CrmUserListItem) => u.full_name?.trim() || u.email;
const FOOTER_BUTTON = "max-sm:h-10 max-sm:flex-1";

/**
 * 052 + 055 Owner-only User Management: the two permanent Owners, the Admins and removed accounts. The page is server-guarded (proxy +
 * requireOwnerPage) and every action re-checks the Owner on the server and in the database; nothing here is trusted
 * for authorization.
 */
export function UserManagement({ users }: { users: CrmUserListItem[] }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [query, setQuery] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const [reactivating, setReactivating] = useState<string | null>(null);
  const [, start] = useTransition();

  const found = users.filter((u) => includesQuery(query, u.full_name, u.email));
  const owners = found.filter((u) => u.role === "owner");
  const admins = found.filter((u) => u.role !== "owner" && u.status === "active");
  const removed = found.filter((u) => u.role !== "owner" && u.status !== "active");
  const active = users.filter((u) => u.status === "active").length;
  const removedOpen = showRemoved || (Boolean(query.trim()) && removed.length > 0);

  const reactivate = (user: CrmUserListItem) => {
    setReactivating(user.id);
    start(async () => {
      const res = await reactivateUserAction({ userId: user.id });
      setReactivating(null);
      if (!res.ok) {
        toast.error("Could not reactivate the user", { description: res.error.message });
        return;
      }
      toast.success(`${nameOf(user)} reactivated`, { description: "They can sign in again with their previous password." });
      router.refresh();
    });
  };
  const actions: RowActions = { open: (kind, user) => setDialog({ kind, user }), reactivate, reactivating };
  const close = () => setDialog(null);

  return (
    <Card>
      <CardHeader
        icon={<Users />}
        title="User Management"
        description={`${active} active ${active === 1 ? "user" : "users"} · Admins have full CRM access`}
        action={
          <Button size="sm" onClick={() => setDialog({ kind: "add" })} className="max-sm:h-10">
            <UserPlus /> Add User
          </Button>
        }
      />
      <div className="border-b border-line-soft px-4 py-3">
        <SearchInput value={query} onChange={setQuery} placeholder="Search by name or email" className="h-10 sm:h-9 sm:max-w-80" />
      </div>

      {found.length === 0 ? (
        <EmptyState compact icon={<Users />} title={query ? "No users match this search" : "No users yet"} description={query ? "Try another name or email." : "Add your team so they can sign in."} />
      ) : (
        <div className="divide-y divide-line">
          {owners.length ? <UserGroup title={CRM_ROLE_GROUP_LABEL.owner} note="Full access, User Management and Activity Logs" rows={owners} actions={actions} /> : null}
          {admins.length || !query ? <UserGroup title={CRM_ROLE_GROUP_LABEL.admin} note="All students, departments and CRM operations" rows={admins} actions={actions} /> : null}
          {removed.length ? (
            <UserGroup title="Removed accounts" note="Cannot sign in. Their history is kept" rows={removed} actions={actions}
              open={removedOpen} onToggle={() => setShowRemoved(!removedOpen)} />
          ) : null}
        </div>
      )}

      {dialog?.kind === "add" ? <AddUserModal onClose={close} /> : null}
      {dialog?.kind === "edit" ? <EditUserModal user={dialog.user} onClose={close} /> : null}
      {dialog?.kind === "password" ? <ResetPasswordModal user={dialog.user} onClose={close} /> : null}
      {dialog?.kind === "remove" ? <RemoveUserModal user={dialog.user} onClose={close} /> : null}
    </Card>
  );
}

/** One section (Owners / Admins / Removed accounts); foldable when `onToggle` is given. */
function UserGroup({ title, note, rows, actions, open = true, onToggle }: {
  title: string; note: string; rows: CrmUserListItem[]; actions: RowActions; open?: boolean; onToggle?: () => void;
}) {
  const heading = (
    <>
      <span className="text-[13px] font-semibold text-ink">{title}</span>
      <CountPill count={rows.length} />
      <span className="min-w-0 truncate text-[12.5px] font-normal text-ink-3 max-sm:hidden">{note}</span>
    </>
  );
  return (
    <section aria-label={title}>
      {onToggle ? (
        <h3>
          <button type="button" aria-expanded={open} onClick={onToggle} className="flex h-11 w-full items-center gap-2 px-4 text-left hover:bg-hover">
            {heading}
            <ChevronDown aria-hidden className={cn("ml-auto size-4 shrink-0 text-ink-3 transition-transform", open && "rotate-180")} />
          </button>
        </h3>
      ) : (
        <h3 className="flex h-11 items-center gap-2 px-4">{heading}</h3>
      )}
      {!open ? null : rows.length === 0 ? (
        <p className="border-t border-line-soft px-4 py-5 text-[13px] text-ink-3">No Admins yet. Use Add User to give a team member access.</p>
      ) : (
        <div className="border-t border-line-soft">
          <div className="hidden xl:block">
            <TableWrap>
              <Table className="table-fixed">
                <THead>
                  <tr>
                    <Th className="w-[25%]">Name</Th>
                    <Th>Email</Th>
                    <Th className="w-[6.5rem]">Role</Th>
                    <Th className="w-[7.5rem]">Status</Th>
                    <Th className="w-[21.5rem] text-right">Actions</Th>
                  </tr>
                </THead>
                <TBody>
                  {rows.map((u) => (
                    <Tr key={u.id}>
                      <Td><UserName user={u} /></Td>
                      <Td><span className="block truncate" title={u.email}>{u.email}</span></Td>
                      <Td><RoleBadge role={u.role} /></Td>
                      <Td><AccountStatus user={u} /></Td>
                      <Td><RowButtons user={u} actions={actions} className="justify-end" /></Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          </div>
          <div className="xl:hidden">
            <ul className="divide-y divide-line-soft">
              {rows.map((u) => (
                <li key={u.id} className="px-4 py-3.5">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <UserName user={u} detail={u.email} />
                    <AccountStatus user={u} />
                  </div>
                  <p className="mt-1.5 flex items-center gap-2 pl-[2.625rem] text-[12.5px] tabular-nums text-ink-3">
                    <RoleBadge role={u.role} />
                    {u.status === "removed" && u.removed_at ? `Removed ${formatDateIN(u.removed_at)}` : `Added ${formatDateIN(u.created_at)}`}
                  </p>
                  <RowButtons user={u} actions={actions} className="mt-2.5 flex-wrap sm:pl-[2.625rem]" />
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

/** `detail`: second line under the name (phone rows show the email here). */
function UserName({ user, detail }: { user: CrmUserListItem; detail?: string }) {
  const name = nameOf(user);
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden
        className={cn(
          "grid size-8 shrink-0 place-items-center rounded-full text-[11px] font-bold",
          user.status === "active" ? "bg-gradient-to-br from-blue-600 to-indigo-600 text-white" : "bg-subtle text-ink-3",
        )}
      >
        {initials(name)}
      </span>
      <span className={cn("min-w-0 truncate font-medium max-xl:text-[15px] max-xl:font-semibold", user.status === "active" ? "text-ink" : "text-ink-3")} title={name}>
        {name}
        {detail && detail !== name ? <span className="mt-0.5 block truncate text-[12.5px] font-normal text-ink-3" title={detail}>{detail}</span> : null}
      </span>
    </span>
  );
}

function AccountStatus({ user }: { user: CrmUserListItem }) {
  return user.status === "active" ? <StatusBadge tone="emerald" label="Active" /> : <StatusBadge tone="slate" label="Removed" />;
}

function RowButtons({ user, actions, className }: { user: CrmUserListItem; actions: RowActions; className?: string }) {
  const name = nameOf(user);
  const phone = "max-xl:h-9 max-xl:px-3";
  if (user.status === "removed") {
    const busy = actions.reactivating === user.id;
    return (
      <div className={cn("flex items-center gap-1.5", className)}>
        {/* 055 reactivates only accounts an Owner removed; a sign-up that was never added has to be added. */}
        {user.removed_by ? (
          <Button variant="secondary" size="xs" onClick={() => actions.reactivate(user)} disabled={actions.reactivating !== null} aria-busy={busy} aria-label={`Reactivate ${name}`} className={phone}>
            {busy ? <LoaderCircle className="animate-spin" /> : <RotateCcw />} {busy ? "Reactivating…" : "Reactivate"}
          </Button>
        ) : <span className="text-[12px] text-ink-3">Never added. Use Add User</span>}
      </div>
    );
  }
  return (
    <div className={cn("flex items-center gap-1.5", className)}>
      {user.role === "owner" ? (
        <span className="mr-1.5 inline-flex items-center gap-1.5 text-[12px] text-ink-3"><Lock className="size-3.5" /> Permanent Owner</span>
      ) : null}
      <Button variant="secondary" size="xs" onClick={() => actions.open("edit", user)} aria-label={`Edit ${name}`} className={phone}>
        <Pencil /> Edit
      </Button>
      {user.role === "owner" ? null : (
        <>
          <Button variant="secondary" size="xs" onClick={() => actions.open("password", user)} aria-label={`Reset the password of ${name}`} className={phone}>
            <KeyRound /> Reset password
          </Button>
          <Button variant="danger-outline" size="xs" onClick={() => actions.open("remove", user)} aria-label={`Remove ${name}`} className={phone}>
            <UserMinus /> Remove
          </Button>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Shared form parts

const firstErrors = (fieldErrors: Record<string, string[]> | undefined) =>
  Object.fromEntries(Object.entries(fieldErrors ?? {}).map(([k, v]) => [k, v[0] ?? ""]).filter(([, v]) => v)) as Record<string, string>;

function FormError({ children }: { children: ReactNode }) {
  return <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{children}</p>;
}

function PasswordField({ id, label, value, onChange, error }: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string }) {
  const [show, setShow] = useState(false);
  return (
    <Field label={label} htmlFor={id} required error={error}
      hint={`At least ${PASSWORD_MIN} characters, with letters and a number.`}
      aside={
        <button type="button" onClick={() => { onChange(generateStrongPassword()); setShow(true); }}
          className="-my-1 inline-flex items-center gap-1 rounded px-1 py-1 text-[12px] font-medium text-accent hover:underline">
          <Wand2 className="size-3.5" /> Generate strong password
        </button>
      }>
      <div className="relative">
        <input id={id} type={show ? "text" : "password"} autoComplete="new-password" value={value}
          onChange={(e) => onChange(e.target.value)} aria-invalid={!!error}
          className={cn(inputClass, "pr-[4.75rem] max-sm:h-10", show && "figure")} />
        <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center">
          <IconCopy value={value} label="Copy password" disabled={!value} />
          <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}
            className="grid size-8 place-items-center rounded-md text-ink-3 hover:bg-subtle hover:text-ink">
            {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
          </button>
        </div>
      </div>
    </Field>
  );
}

/** One-time screen after a password was set: the only place it can still be copied from. */
function CredentialsModal({ title, name, email, password, notice, onClose }: { title: string; name: string; email: string; password: string; notice?: ReactNode; onClose: () => void }) {
  return (
    <Modal open onClose={onClose} size="sm" title={title}
      description="Share these sign-in details securely. The password cannot be shown again."
      footer={<Button onClick={onClose} className={FOOTER_BUTTON}>Done</Button>}>
      <div className="space-y-3">
        {notice}
        <dl className="divide-y divide-line-soft rounded-lg border border-line">
          <CredentialRow label="Name" value={name} />
          <CredentialRow label="Email" value={email} copy />
          <CredentialRow label="Password" value={password} copy mono />
        </dl>
        <CopyButton className="w-full" label="Copy email and password" value={`Travco Ops sign-in\nEmail: ${email}\nPassword: ${password}`} />
      </div>
    </Modal>
  );
}

function CredentialRow({ label, value, copy, mono }: { label: string; value: string; copy?: boolean; mono?: boolean }) {
  return (
    <div className="flex items-center gap-3 px-3 py-2">
      <dt className="w-[4.5rem] shrink-0 text-[12px] text-ink-3">{label}</dt>
      <dd className={cn("min-w-0 flex-1 break-all text-[13px] text-ink", mono && "figure")}>{value}</dd>
      {copy ? <IconCopy value={value} label={`Copy ${label.toLowerCase()}`} /> : null}
    </div>
  );
}

function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Copy failed — select the text and copy it manually.");
    }
  };
  return { copied, copy };
}

function IconCopy({ value, label, disabled }: { value: string; label: string; disabled?: boolean }) {
  const { copied, copy } = useCopy();
  return (
    <button type="button" onClick={() => copy(value)} disabled={disabled} aria-label={copied ? "Copied" : label} title={label}
      className="grid size-8 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-subtle hover:text-ink disabled:opacity-40">
      {copied ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
    </button>
  );
}

function CopyButton({ value, label, className }: { value: string; label: string; className?: string }) {
  const { copied, copy } = useCopy();
  return (
    <Button type="button" variant="secondary" onClick={() => copy(value)} className={cn("max-sm:h-10", className)}>
      {copied ? (<><Check className="text-emerald-600" /> Copied</>) : (<><KeyRound /> {label}</>)}
    </Button>
  );
}

/** Cancel + submit for a form with this id. */
function FormFooter({ form, pending, onCancel, busyLabel, children }: { form: string; pending: boolean; onCancel: () => void; busyLabel: string; children: ReactNode }) {
  return (
    <>
      <Button variant="secondary" onClick={onCancel} disabled={pending} className={FOOTER_BUTTON}>Cancel</Button>
      <Button type="submit" form={form} disabled={pending} aria-busy={pending} className={FOOTER_BUTTON}>
        {pending ? (<><LoaderCircle className="animate-spin" /> {busyLabel}</>) : children}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- Add user

function AddUserModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState({ fullName: "", email: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ name: string; email: string; password: string; reactivated: boolean } | null>(null);
  const [pending, start] = useTransition();

  const set = (key: keyof typeof form) => (value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: "" }));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    start(async () => {
      const res = await createUserAction(form);
      if (!res.ok) {
        const fields = firstErrors(res.error.fieldErrors);
        setErrors(fields);
        if (!Object.keys(fields).length) setFormError(res.error.message);
        return;
      }
      setCreated({ name: res.data.full_name ?? form.fullName.trim(), email: res.data.email, password: form.password, reactivated: res.data.reactivated });
      router.refresh();
    });
  };

  if (created) {
    return (
      <CredentialsModal {...created} title={created.reactivated ? "Account re-activated" : "User added"} onClose={onClose}
        notice={created.reactivated ? (
          <p className="rounded-lg border border-blue-200 bg-accent-tint px-3 py-2 text-[12.5px] leading-5 text-accent-hover">
            This email belonged to a removed user. Their account is active again with the new password, and their earlier records stay linked to them.
          </p>
        ) : null} />
    );
  }
  return (
    <Modal open onClose={() => !pending && onClose()} size="sm" title="Add User" description="Create a sign-in for a team member."
      footer={<FormFooter form="add-user-form" pending={pending} onCancel={onClose} busyLabel="Adding…"><UserPlus /> Add User</FormFooter>}>
      <form id="add-user-form" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Full Name" htmlFor="nu-name" required error={errors.fullName}>
          <input id="nu-name" value={form.fullName} onChange={(e) => set("fullName")(e.target.value)} autoComplete="off" maxLength={120}
            aria-invalid={!!errors.fullName} className={cn(inputClass, "max-sm:h-10")} placeholder="e.g. Riya Patel" />
        </Field>
        <Field label="Email Address" htmlFor="nu-email" required error={errors.email}>
          <input id="nu-email" type="email" inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="off" value={form.email}
            onChange={(e) => set("email")(e.target.value)} aria-invalid={!!errors.email} className={cn(inputClass, "max-sm:h-10")} placeholder="name@travco.in" />
        </Field>
        <PasswordField id="nu-password" label="Password" value={form.password} onChange={set("password")} error={errors.password} />
        {formError ? <FormError>{formError}</FormError> : null}
        <p className="flex items-start gap-2 text-[12px] leading-5 text-ink-3">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          New accounts receive Admin access across all students, departments, and CRM operations.
        </p>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Edit user

function EditUserModal({ user, onClose }: { user: CrmUserListItem; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState(user.full_name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() === (user.full_name ?? "").trim()) { onClose(); return; }
    setError(null);
    start(async () => {
      const res = await updateUserAction({ userId: user.id, fullName: name });
      if (!res.ok) {
        setError(res.error.fieldErrors?.fullName?.[0] ?? res.error.message);
        return;
      }
      toast.success("Name updated", { description: res.data.full_name ?? undefined });
      onClose();
      router.refresh();
    });
  };

  return (
    <Modal open onClose={() => !pending && onClose()} size="sm" title="Edit User" description="The name shown across the CRM and in new log entries."
      footer={<FormFooter form="edit-user-form" pending={pending} onCancel={onClose} busyLabel="Saving…">Save changes</FormFooter>}>
      <form id="edit-user-form" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Full Name" htmlFor="eu-name" required error={error ?? undefined}>
          <input id="eu-name" value={name} onChange={(e) => { setName(e.target.value); setError(null); }} autoComplete="off" maxLength={120}
            aria-invalid={!!error} className={cn(inputClass, "max-sm:h-10")} />
        </Field>
        <dl className="divide-y divide-line-soft rounded-lg border border-line">
          <CredentialRow label="Email" value={user.email} />
          <div className="flex items-center gap-3 px-3 py-2">
            <dt className="w-[4.5rem] shrink-0 text-[12px] text-ink-3">Role</dt>
            <dd><RoleBadge role={user.role} /></dd>
          </div>
        </dl>
        <p className="flex items-start gap-2 text-[12px] leading-5 text-ink-3">
          <Lock className="mt-0.5 size-3.5 shrink-0" />
          {user.role === "owner" ? "A permanent Owner's email and role can never be changed, and the account can never be removed." : "The email is their sign-in and cannot be changed."}
        </p>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Reset password

function ResetPasswordModal({ user, onClose }: { user: CrmUserListItem; onClose: () => void }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<{ field?: string; form?: string }>({});
  /** `recorded: false` = RESET_NOT_RECORDED: the password IS in force, only the sign-out + log entry failed. */
  const [done, setDone] = useState<{ recorded: boolean } | null>(null);
  const [pending, start] = useTransition();
  const name = nameOf(user);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError({});
    start(async () => {
      const res = await resetUserPasswordAction({ userId: user.id, password });
      if (!res.ok && res.error.code !== "RESET_NOT_RECORDED") {
        const field = res.error.fieldErrors?.password?.[0];
        setError(field ? { field } : { form: res.error.message });
        return;
      }
      setDone({ recorded: res.ok });
      router.refresh();
    });
  };

  if (done) {
    return (
      <CredentialsModal title={done.recorded ? "Password reset" : "Password updated"} name={name} email={user.email} password={password} onClose={onClose}
        notice={done.recorded ? (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12.5px] leading-5 text-emerald-800">
            {name} has been signed out everywhere and must use this password from now on.
          </p>
        ) : (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12.5px] leading-5 text-amber-900">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <p>
              The password was updated successfully, but the activity log entry could not be recorded. {name} may also still be signed in on other devices.
              The password below works now; reset it again later to finish both.
            </p>
          </div>
        )} />
    );
  }
  return (
    <Modal open onClose={() => !pending && onClose()} size="sm" title="Reset Password" description={`${name} · ${user.email}`}
      footer={<FormFooter form="reset-password-form" pending={pending} onCancel={onClose} busyLabel="Resetting…"><KeyRound /> Reset password</FormFooter>}>
      <form id="reset-password-form" onSubmit={submit} className="space-y-4" noValidate>
        <PasswordField id="rp-password" label="New Password" value={password} onChange={(v) => { setPassword(v); setError({}); }} error={error.field} />
        {error.form ? <FormError>{error.form}</FormError> : null}
        <p className="flex items-start gap-2 text-[12px] leading-5 text-ink-3">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          The old password stops working at once and they are signed out on every device.
        </p>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Remove user

function RemoveUserModal({ user, onClose }: { user: CrmUserListItem; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const name = nameOf(user);

  const confirm = () => {
    setError(null);
    start(async () => {
      const res = await removeUserAction({ userId: user.id });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      if (res.data.banned) toast.success(`${name} removed`, { description: "Access revoked and sign-in blocked." });
      else toast.warning(`${name} removed`, { description: "Their CRM access is revoked, but the sign-in account could not be blocked. The CRM still refuses them." });
      onClose();
      router.refresh();
    });
  };

  return (
    <Modal open onClose={() => !pending && onClose()} size="sm" title="Remove user?" description={`${name} · ${user.email}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending} className={FOOTER_BUTTON}>Cancel</Button>
          <Button variant="danger" onClick={confirm} disabled={pending} aria-busy={pending} className={FOOTER_BUTTON}>
            {pending ? (<><LoaderCircle className="animate-spin" /> Removing…</>) : (<><UserMinus /> Remove user</>)}
          </Button>
        </>
      }>
      <ul className="space-y-2.5 text-[13px] leading-5 text-ink-2">
        <li className="flex gap-2.5"><span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-rose-500" />Their access is revoked immediately — any open session stops working.</li>
        <li className="flex gap-2.5"><span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-rose-500" />They can no longer sign in with this email and password.</li>
        <li className="flex gap-2.5"><span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-emerald-500" />Every student, payment, document and log entry they created stays intact and attributed to them.</li>
      </ul>
      <p className="mt-3 text-[12px] text-ink-3">You can reactivate the account at any time under Removed accounts.</p>
      {error ? <div className="mt-3"><FormError>{error}</FormError></div> : null}
    </Modal>
  );
}
