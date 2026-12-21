"use client";

import { useCallback, useMemo, useState } from "react";
import type { AppRole, StudentFeeRow } from "@/types/database";
import type { CockpitData } from "@/lib/cockpit";
import { CockpitContext, type CockpitActions, type CockpitTab } from "./context";
import {
  DeleteStudentModal,
  EditStudentDrawer,
  LogPaymentDrawer,
  PartnerModal,
  ReassignModal,
  StatusModal,
} from "./dialogs";
import { RefundBanner, RefundDrawer } from "./refund";
import { StudentHeader } from "./hero";
import { StagesTab } from "./tab-stages";
import { TimelineTab } from "./tab-timeline";
import { MinistryDecreeReminderModal } from "./ministry-decree-reminder-modal";
import { UploadProvider } from "@/components/dms/upload-manager";
import { DocumentRepository } from "@/components/dms/repository";
import { ParentOcrPendingWatch } from "@/components/dms/parent-ocr-review-drawer";
import { ActivityTab, SettingsTab } from "./tab-misc";
import { TravelTab } from "./tab-travel";
import { NeetTab } from "./tab-neet";
import { TrackingTab } from "./tab-tracking";
import { VisaTab } from "./tab-visa";
import { OverviewTab } from "./tab-overview";
import { PaymentsTab } from "./tab-payments";
import { PaymentLogPanel } from "./payment-log-panel";
import { AdmissionPaymentDrawer, CategoryPaymentDrawer, GroupPaymentDrawer } from "./payment-entry";
import { cn } from "@/lib/utils";
import { useCrmRealtime } from "@/hooks/use-crm-realtime";
import { STUDENT_PROFILE_TABLES } from "@/lib/realtime-sync";
import { groupOf, indexSteps, isStepLayout, nextStep, type PaymentCategoryKey, type PaymentGroupKey, type PaymentRecord } from "@/lib/dms";

export function StudentCockpit({ data, viewer, initialTab }: { data: CockpitData; viewer: { id: string; role: AppRole }; initialTab: CockpitTab }) {
  const [tab, setTab] = useState<CockpitTab>(initialTab);
  // Real-time sync, scoped to this student: uploads, replacements, N/A toggles, payments and timeline changes made anywhere
  // (this tab, another tab, another user) refresh every tab of this profile — Stages, Timeline, Payments, Documents, Overview, Activity.
  useCrmRealtime({ studentId: data.student.id, tables: STUDENT_PROFILE_TABLES });
  const [stageSelection, setStageSelection] = useState<number | null>(null);
  const [openStepId, setOpenStepId] = useState<string | null>(null);
  // 031/032: step layouts (Georgia, Russia) never lock stages, so the current stage holds the next incomplete step.
  const stepLayout = isStepLayout(data.dmsLayout);
  const upcoming = stepLayout ? nextStep(data.dmsSteps) : null;
  const selectedStage = stageSelection ?? upcoming?.stage_number ?? data.admissionStages.find(s => s.status === "in_progress")?.stage_number ?? (data.admissionProgress.activated ? data.admissionStages.at(-1)?.stage_number ?? 1 : 1);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [logFee, setLogFee] = useState<StudentFeeRow | null>(null);
  const [logCategory, setLogCategory] = useState<{ key: PaymentCategoryKey; payment: PaymentRecord | null } | null>(null);
  const [groupPay, setGroupPay] = useState<{ group: PaymentGroupKey; preselect: PaymentCategoryKey[] | null } | null>(null);
  const [dialog, setDialog] = useState<null | "refund" | "edit" | "reassign" | "partner" | "status" | "delete">(null);

  const goTab = useCallback((next: CockpitTab) => {
    setTab(next);
    setOpenStepId(null);
    const url = new URL(window.location.href);
    if (next === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, []);

  const flash = useCallback((elementId: string, key: string) => {
    setHighlight(key);
    requestAnimationFrame(() => setTimeout(() => document.getElementById(elementId)?.scrollIntoView({ behavior: "smooth", block: "center" }), 60));
    setTimeout(() => setHighlight((h) => (h === key ? null : h)), 2600);
  }, []);

  const feeByCode = useMemo(() => new Map(data.fees.map((f) => [f.code, f])), [data.fees]);
  const stepByCode = useMemo(() => new Map(data.steps.map((s) => [s.code, s])), [data.steps]);
  const staffById = useMemo(() => new Map(data.staff.map((p) => [p.id, p.name])), [data.staff]);
  const steps = useMemo(() => indexSteps(data.dmsItems, data.admissionProgress.activated), [data.dmsItems, data.admissionProgress.activated]);
  const categoryByFee = useMemo(() => new Map(data.paymentCategories.map((c) => [c.fee_code, c.key])), [data.paymentCategories]);

  // New payments: grouped components (030) open the multi-component drawer; other categories their own drawer.
  const plan = data.paymentPlan;
  const openNewPayment = useCallback((key: PaymentCategoryKey) => {
    const group = groupOf(plan, key);
    if (group) setGroupPay({ group: group.key, preselect: [key] });
    else setLogCategory({ key, payment: null });
  }, [plan]);

  const actions: CockpitActions = useMemo(
    () => ({
      goTab,
      selectStage: (stage) => {
        setStageSelection(stage);
        goTab("stages");
        if (stepLayout && stage > 1)
          requestAnimationFrame(() => setTimeout(() => document.getElementById(`stage-${stage}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60));
      },
      openStep: (stepItemId) => {
        goTab("stages");
        setOpenStepId(stepItemId);
      },
      closeStep: () => setOpenStepId(null),
      // Fees mapped to one of the five payment categories open the category panel; any other
      // fee-schedule item keeps the original ledger drawer.
      logPayment: (fee) => {
        goTab("payments");
        const category = categoryByFee.get(fee.code);
        if (category) openNewPayment(category);
        else setLogFee(fee);
      },
      logCategoryPayment: (key) => {
        goTab("payments");
        openNewPayment(key);
      },
      logGroupPayment: (group, preselect) => {
        goTab("payments");
        setGroupPay({ group, preselect: preselect ?? null });
      },
      editPayment: (payment) => {
        if (payment.category) setLogCategory({ key: payment.category, payment });
      },
      focusFee: (code) => {
        goTab("payments");
        flash(`fee-${code}`, code);
        const fee = feeByCode.get(code);
        const pending = data.transactions.filter((t) => t.student_fee_id === fee?.id && t.status === "pending_verification").reduce((n, t) => n + Number(t.amount), 0);
        if (fee && (fee.status === "due" || fee.status === "partially_paid") && Number(fee.amount) - Number(fee.amount_paid) - pending > 0) {
          const category = categoryByFee.get(fee.code);
          if (category) openNewPayment(category);
          else setLogFee(fee);
        }
      },
      showPayments: (code) => {
        goTab("payments");
        if (code) flash(`fee-${code}`, code);
      },
      openRefund: () => setDialog("refund"),
      openEdit: () => setDialog("edit"),
      openReassign: () => setDialog("reassign"),
      openPartner: () => setDialog("partner"),
      openStatus: () => setDialog("status"),
      openDelete: () => setDialog("delete"),
    }),
    [goTab, flash, feeByCode, categoryByFee, data.transactions, stepLayout, openNewPayment],
  );

  const ctx = useMemo(
    () => ({
      data,
      viewer,
      actions,
      selectedStage,
      openStepId,
      highlight,
      staffName: (id: string | null | undefined) => (id ? staffById.get(id) ?? null : null),
      stepByCode,
      feeByCode,
      steps,
    }),
    [data, viewer, actions, selectedStage, openStepId, highlight, staffById, stepByCode, feeByCode, steps],
  );

  const counts: Partial<Record<CockpitTab, number>> = {
    documents: data.dmsFiles.filter((f) => f.is_current).length + data.payments.filter((p) => p.legacy_receipt_path && !p.receipt_file_id).length,
    activity: data.activity.length,
  };
  const close = () => setDialog(null);

  return (
    <CockpitContext value={ctx}>
      <UploadProvider serverFiles={data.dmsFiles}>
      {/* First in the page: on phones its minimised chip reserves a line above the header. */}
      <MinistryDecreeReminderModal tab={tab} />
      {data.refund && <RefundBanner refund={data.refund} />}
      <div className={cn("flex flex-col", tab === "overview" ? "gap-3.5 lg:-mb-3 lg:h-[calc(100dvh-24px)] lg:overflow-hidden" : "gap-3")}>
        <StudentHeader tab={tab} counts={counts} />
        <div role="tabpanel" aria-label={tab} className={cn("animate-fade-in", tab === "overview" && "shrink-0")} key={tab}>
          {tab === "overview" ? <OverviewTab /> : null}
          {tab === "stages" ? <StagesTab /> : null}
          {tab === "timeline" ? <TimelineTab /> : null}
          {tab === "payments" ? <PaymentsTab /> : null}
          {tab === "documents" ? <DocumentRepository /> : null}
          {tab === "visa" ? <VisaTab /> : null}
          {tab === "travel" ? <TravelTab /> : null}
          {tab === "activity" ? <ActivityTab /> : null}
          {tab === "neet" ? <NeetTab /> : null}
          {tab === "tracking" ? <TrackingTab /> : null}
          {tab === "settings" ? <SettingsTab /> : null}
        </div>
      </div>

      <LogPaymentDrawer fee={logFee} onClose={() => setLogFee(null)} />
      {/* New payments: active workflows only (Admission Fee, First Instalment). The log panel edits earlier logged records. */}
      <PaymentLogPanel categoryKey={logCategory?.payment ? logCategory.key : null} payment={logCategory?.payment} onClose={() => setLogCategory(null)} />
      <AdmissionPaymentDrawer open={logCategory?.key === "admission_fee" && !logCategory.payment} onClose={() => setLogCategory(null)} />
      <CategoryPaymentDrawer categoryKey={logCategory && !logCategory.payment && logCategory.key !== "admission_fee" ? logCategory.key : null} onClose={() => setLogCategory(null)} />
      <GroupPaymentDrawer group={groupPay?.group ?? null} preselect={groupPay?.preselect ?? null} onClose={() => setGroupPay(null)} />
      <EditStudentDrawer key={`edit-${data.student.updated_at}`} open={dialog === "edit"} onClose={close} />
      {dialog === "refund" && <RefundDrawer onClose={close} />}
      <ReassignModal open={dialog === "reassign"} onClose={close} />
      <PartnerModal open={dialog === "partner"} onClose={close} />
      <StatusModal open={dialog === "status"} onClose={close} />
      <DeleteStudentModal open={dialog === "delete"} onClose={close} />
      {/* 048: persistent reminders (Ministry Decree → Bank Statement) on every tab until marked Done. */}
      <ParentOcrPendingWatch />
      </UploadProvider>
    </CockpitContext>
  );
}
