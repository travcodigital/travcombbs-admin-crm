"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Eye, EyeOff, KeyRound, LoaderCircle, Lock, ShieldCheck, UserMinus, UserPlus, Users, Wand2 } from "lucide-react";
import { createUserAction, removeUserAction } from "@/app/actions/users";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Field, inputClass } from "@/components/ui/form";
import { Modal } from "@/components/ui/modal";
import { StatusBadge } from "@/components/ui/status-badge";
import { DesktopOnly, MobileOnly, Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { PASSWORD_MIN, generateStrongPassword } from "@/lib/auth-model";
import { cn, formatDateIN, initials } from "@/lib/utils";
import type { CrmUserListItem } from "@/lib/workflow-engine";

/**
 * 052 Owner-only User Management. The page is server-guarded (proxy + requireOwnerPage) and every action re-checks
 * the Owner on the server and in the database; nothing here is trusted for authorization.
 */
export function UserManagement({ users }: { users: CrmUserListItem[] }) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<CrmUserListItem | null>(null);
  const active = users.filter((u) => u.status === "active").length;

  return (
    <Card>
      <CardHeader
        icon={<Users />}
        title="User Management"
        description={`${active} active ${active === 1 ? "user" : "users"} · Standard Users have full CRM access`}
        action={
          <Button size="sm" onClick={() => setAdding(true)} className="max-sm:h-10">
            <UserPlus /> Add User
          </Button>
        }
      />
      {users.length === 0 ? (
        <EmptyState compact icon={<Users />} title="No users yet" description="Add your team so they can sign in." />
      ) : (
        <>
          <DesktopOnly>
            <TableWrap>
              <Table className="min-w-[680px]">
                <THead>
                  <tr>
                    <Th>User Name</Th>
                    <Th>Email</Th>
                    <Th>Account Status</Th>
                    <Th className="text-right">Actions</Th>
                  </tr>
                </THead>
                <TBody>
                  {users.map((u) => (
                    <Tr key={u.id}>
                      <Td className="max-w-64">
                        <UserName user={u} />
                      </Td>
                      <Td className="max-w-72">
                        <span className="block truncate" title={u.email}>{u.email}</span>
                      </Td>
                      <Td>
                        <AccountStatus user={u} />
                      </Td>
                      <Td className="text-right">
                        <RowAction user={u} onRemove={() => setRemoving(u)} />
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          </DesktopOnly>
          <MobileOnly>
            <ul className="divide-y divide-line-soft">
              {users.map((u) => (
                <li key={u.id} className="px-4 py-3.5">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <UserName user={u} detail={u.email} />
                    <AccountStatus user={u} />
                  </div>
                  <div className="mt-1.5 flex min-h-9 items-center justify-between gap-3 pl-[2.625rem]">
                    <span className="text-[12.5px] tabular-nums text-ink-3">
                      {u.status === "removed" && u.removed_at ? `Removed ${formatDateIN(u.removed_at)}` : `Added ${formatDateIN(u.created_at)}`}
                    </span>
                    {u.status === "removed" ? null : <RowAction user={u} onRemove={() => setRemoving(u)} />}
                  </div>
                </li>
              ))}
            </ul>
          </MobileOnly>
        </>
      )}
      <AddUserModal open={adding} onClose={() => setAdding(false)} />
      <RemoveUserModal user={removing} onClose={() => setRemoving(null)} />
    </Card>
  );
}

/** `detail`: second line under the name (phone cards show the email here). */
function UserName({ user, detail }: { user: CrmUserListItem; detail?: string }) {
  const name = user.full_name?.trim() || user.email;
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
      <span className={cn("min-w-0 truncate font-medium", user.status === "active" ? "text-ink" : "text-ink-3")} title={name}>
        {name}
        {detail ? <span className="mt-0.5 block truncate text-[12.5px] font-normal text-ink-3" title={detail}>{detail}</span> : null}
      </span>
    </span>
  );
}

function AccountStatus({ user }: { user: CrmUserListItem }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 max-md:shrink-0 max-md:flex-nowrap">
      {user.status === "active" ? <StatusBadge tone="emerald" label="Active" /> : <StatusBadge tone="slate" label="Removed" />}
      {user.role === "owner" ? <StatusBadge tone="violet" label="Owner" dot={false} /> : null}
    </span>
  );
}

function RowAction({ user, onRemove }: { user: CrmUserListItem; onRemove: () => void }) {
  if (user.role === "owner") {
    return (
      <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">
        <Lock className="size-3.5" /> Permanent Owner
      </span>
    );
  }
  if (user.status === "removed") return <span className="text-[12px] text-ink-4">—</span>;
  return (
    <Button variant="danger-outline" size="xs" onClick={onRemove} className="max-sm:h-9 max-sm:px-3">
      <UserMinus /> Remove
    </Button>
  );
}

// ---------------------------------------------------------------- Add user

type Created = { name: string; email: string; password: string; reactivated: boolean };

function AddUserModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState({ fullName: "", email: "", password: "" });
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [pending, start] = useTransition();

  const reset = () => {
    setForm({ fullName: "", email: "", password: "" });
    setShow(false); setErrors({}); setFormError(null); setCreated(null);
  };
  const close = () => {
    if (pending) return;
    reset();
    onClose();
  };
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
        const fe = Object.fromEntries(Object.entries(res.error.fieldErrors ?? {}).map(([k, v]) => [k, v[0] ?? ""]));
        setErrors(fe);
        if (!Object.values(fe).some(Boolean)) setFormError(res.error.message);
        return;
      }
      setCreated({ name: res.data.full_name ?? form.fullName.trim(), email: res.data.email, password: form.password, reactivated: res.data.reactivated });
      toast.success(res.data.reactivated ? "Account re-activated" : "User added", { description: res.data.email });
      router.refresh();
    });
  };

  if (created) {
    return (
      <Modal open={open} onClose={close} size="sm" title={created.reactivated ? "Account re-activated" : "User added"}
        description="Share these sign-in details securely. The password cannot be shown again."
        footer={<Button onClick={close} className="max-sm:h-10 max-sm:flex-1">Done</Button>}>
        <div className="space-y-3">
          {created.reactivated ? (
            <p className="rounded-lg border border-blue-200 bg-accent-tint px-3 py-2 text-[12.5px] leading-5 text-accent-hover">
              This email belonged to a removed user. Their account is active again with the new password, and their earlier records stay linked to them.
            </p>
          ) : null}
          <dl className="divide-y divide-line-soft rounded-lg border border-line">
            <CredentialRow label="Name" value={created.name} />
            <CredentialRow label="Email" value={created.email} copy />
            <CredentialRow label="Password" value={created.password} copy mono />
          </dl>
          <CopyButton
            className="w-full"
            label="Copy email and password"
            value={`Travco Ops sign-in\nEmail: ${created.email}\nPassword: ${created.password}`}
          />
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={close} size="sm" title="Add User" description="Create a sign-in for a team member."
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={pending} className="max-sm:h-10 max-sm:flex-1">Cancel</Button>
          <Button type="submit" form="add-user-form" disabled={pending} aria-busy={pending} className="max-sm:h-10 max-sm:flex-1">
            {pending ? (<><LoaderCircle className="animate-spin" /> Adding…</>) : (<><UserPlus /> Add User</>)}
          </Button>
        </>
      }>
      <form id="add-user-form" onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Full Name" htmlFor="nu-name" required error={errors.fullName}>
          <input id="nu-name" value={form.fullName} onChange={(e) => set("fullName")(e.target.value)} autoComplete="off" maxLength={120}
            aria-invalid={!!errors.fullName} className={cn(inputClass, "max-sm:h-10")} placeholder="e.g. Riya Patel" />
        </Field>
        <Field label="Email Address" htmlFor="nu-email" required error={errors.email}>
          <input id="nu-email" type="email" inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="off" value={form.email}
            onChange={(e) => set("email")(e.target.value)} aria-invalid={!!errors.email} className={cn(inputClass, "max-sm:h-10")} placeholder="name@travco.in" />
        </Field>
        <Field label="Password" htmlFor="nu-password" required error={errors.password}
          hint={`At least ${PASSWORD_MIN} characters, with letters and a number.`}
          aside={
            <button type="button" onClick={() => { set("password")(generateStrongPassword()); setShow(true); }}
              className="-my-1 inline-flex items-center gap-1 rounded px-1 py-1 text-[12px] font-medium text-accent hover:underline">
              <Wand2 className="size-3.5" /> Generate strong password
            </button>
          }>
          <div className="relative">
            <input id="nu-password" type={show ? "text" : "password"} autoComplete="new-password" value={form.password}
              onChange={(e) => set("password")(e.target.value)} aria-invalid={!!errors.password}
              className={cn(inputClass, "pr-[4.75rem] max-sm:h-10", show && "figure")} />
            <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center">
              <IconCopy value={form.password} label="Copy password" disabled={!form.password} />
              <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}
                className="grid size-8 place-items-center rounded-md text-ink-3 hover:bg-subtle hover:text-ink">
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </div>
        </Field>
        {formError ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{formError}</p> : null}
        <p className="flex items-start gap-2 text-[12px] leading-5 text-ink-3">
          <ShieldCheck className="mt-0.5 size-3.5 shrink-0" />
          New accounts receive Standard User access across all CRM operations.
        </p>
      </form>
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

// ---------------------------------------------------------------- Remove user

function RemoveUserModal({ user, onClose }: { user: CrmUserListItem | null; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const name = user?.full_name?.trim() || user?.email || "";

  const confirm = () => {
    if (!user) return;
    setError(null);
    start(async () => {
      const res = await removeUserAction({ userId: user.id });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      toast.success(`${name} removed`, { description: res.data.banned ? "Access revoked and sign-in blocked." : "Access revoked. Sign-in block will retry automatically on next attempt." });
      onClose();
      router.refresh();
    });
  };

  return (
    <Modal open={!!user} onClose={() => !pending && onClose()} size="sm" title="Remove user?" description={user ? `${name} · ${user.email}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending} className="max-sm:h-10 max-sm:flex-1">Cancel</Button>
          <Button variant="danger" onClick={confirm} disabled={pending} aria-busy={pending} className="max-sm:h-10 max-sm:flex-1">
            {pending ? (<><LoaderCircle className="animate-spin" /> Removing…</>) : (<><UserMinus /> Remove user</>)}
          </Button>
        </>
      }>
      <ul className="space-y-2.5 text-[13px] leading-5 text-ink-2">
        <li className="flex gap-2.5"><span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-rose-500" />Their access is revoked immediately — any open session stops working.</li>
        <li className="flex gap-2.5"><span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-rose-500" />They can no longer sign in with this email and password.</li>
        <li className="flex gap-2.5"><span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-emerald-500" />Every student, payment, document and log entry they created stays intact and attributed to them.</li>
      </ul>
      <p className="mt-3 text-[12px] text-ink-3">You can add the same email again later to re-activate the account.</p>
      {error ? <p role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{error}</p> : null}
    </Modal>
  );
}
