"use client";

import { useCallback, useMemo, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Download, Plus, RefreshCw, X } from "lucide-react";
import { toast } from "sonner";
import { verifyPaymentAction } from "@/app/actions/workflow";
import { methodLabel, PAYMENT_METHODS } from "@/components/cockpit/context";
import { PaymentEntryDrawer } from "@/components/cockpit/dialogs";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/components/ui/currency-display";
import { Field, Select } from "@/components/ui/form";
import { IndianDateInput } from "@/components/ui/indian-date-input";
import { SearchInput } from "@/components/ui/search-input";
import { SegmentedControl, UnderlineTabs } from "@/components/ui/segmented-control";
import { availableToLog, isDueNow, type FinanceFee, type FinanceSnapshot } from "@/lib/finance";
import { dayKey, formatDate, formatDateTime, includesQuery, shiftDays } from "@/lib/utils";
import { FinanceLedger, ReceiptModal, Receivables, TransactionDetail } from "./finance-ledger";
import { CollectionAnalytics } from "./collection-analytics";
import { FeeBreakdown, FinanceMetrics } from "./finance-summary";
import { celebrateGateUnlock } from "./payment-toast";

type View = "ledger" | "pending" | "receivables";
type Preset = "today" | "week" | "fortnight" | "month" | "30days" | "all" | "custom";
type CurrencyFilter = "all" | "INR" | "USD";

const presets: { value: Preset; label: string }[] = [
  { value: "today", label: "Today" }, { value: "week", label: "7 Days" },
  { value: "fortnight", label: "14 Days" }, { value: "month", label: "This Month" }, { value: "30days", label: "30 Days" },
  { value: "all", label: "All Time" },
];

function downloadCsv(filename: string, headings: string[], rows: (string | number | null | undefined)[][]) {
  const escape = (value: string | number | null | undefined) => {
    const text = String(value ?? "");
    const safe = typeof value === "string" && /^(?:\s*[=+@-]|[\t\r\n])/.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const content = [headings, ...rows].map(row => row.map(escape).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FinanceHub({ snapshot }: { snapshot: FinanceSnapshot }) {
  const router = useRouter();
  const params = useSearchParams();
  const requestedView = params.get("view");
  const view: View = requestedView === "pending" || requestedView === "receivables" ? requestedView : "ledger";
  const today = dayKey(snapshot.generated_at);
  const [preset, setPreset] = useState<Preset>("all");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [country, setCountry] = useState("");
  const [university, setUniversity] = useState("");
  const [currency, setCurrency] = useState<CurrencyFilter>("all");
  const [chartCurrency, setChartCurrency] = useState<"INR" | "USD">("INR");
  const [chartMonth, setChartMonth] = useState("");
  const [day, setDay] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [head, setHead] = useState("");
  const [method, setMethod] = useState("");
  const [grouping, setGrouping] = useState<"flat" | "daily">("flat");
  const [schedule, setSchedule] = useState<"due" | "full">("due");
  const [overlay, setOverlay] = useState<{ mode: "detail" | "receipt"; id: string } | { mode: "log" } | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [payer, setPayer] = useState("");
  const [selectedFee, setSelectedFee] = useState("");
  const [payerQuery, setPayerQuery] = useState("");
  const [verifying, startVerification] = useTransition();
  const [refreshing, startRefresh] = useTransition();
  const close = useCallback(() => setOverlay(null), [setOverlay]);

  const students = useMemo(() => new Map(snapshot.students.map(student => [student.id, student])), [snapshot.students]);
  const fees = useMemo(() => new Map(snapshot.fees.map(fee => [fee.id, fee])), [snapshot.fees]);
  const transactions = useMemo(() => new Map(snapshot.transactions.map(transaction => [transaction.id, transaction])), [snapshot.transactions]);

  const from = preset === "custom" ? custom.from : preset === "today" ? today :
    preset === "month" ? today.slice(0, 7) + "-01" : preset === "all" ? "" : shiftDays(today, preset === "week" ? -6 : preset === "fortnight" ? -13 : -29);
  const to = preset === "custom" ? custom.to : preset === "all" ? "" : today;
  const invalidRange = !!from && !!to && from > to;
  const period = preset === "all" ? "All time" : preset === "custom"
    ? [from && formatDate(from), to && formatDate(to)].filter(Boolean).join(" – ") || "All time"
    : presets.find(option => option.value === preset)?.label ?? "";
  const withinPeriod = (date: string) => !invalidRange && (!from || date >= from) && (!to || date <= to);

  const scopedStudentIds = new Set(snapshot.students.filter(student =>
    (!country || student.country_id === country) && (!university || student.university_id === university),
  ).map(student => student.id));
  const inScope = (row: { student_id: string; currency: string }) => scopedStudentIds.has(row.student_id) && (currency === "all" || row.currency === currency);

  const scopedFees = snapshot.fees.filter(inScope);
  const scopedTransactions = snapshot.transactions.filter(inScope);
  const periodTransactions = scopedTransactions.filter(row => withinPeriod(row.paid_on));
  const verified = periodTransactions.filter(row => row.status === "verified");
  const analyticsCurrency = currency === "all" ? chartCurrency : currency;
  const pendingQueue = scopedTransactions.filter(row => row.status === "pending_verification")
    .sort((a, b) => Date.parse(a.logged_at) - Date.parse(b.logged_at) || a.id.localeCompare(b.id));
  const activeFees = scopedFees.filter(fee => students.get(fee.student_id)?.status === "active");
  const due = activeFees.filter(isDueNow);
  const scopedRefunds = snapshot.refunds.filter(row => inScope(row) && withinPeriod(row.refund_date));
  const countries = new Map(snapshot.students.map(student => [student.country_id, student.country_name]));
  const universities = new Map(snapshot.students.filter(student => !country || student.country_id === country)
    .map(student => [student.university_id, student.university_name]));
  const heads = [...new Set(scopedFees.map(fee => fee.name))].sort();
  const matchesHead = (fee: FinanceFee | undefined) => !head || fee?.name === head;
  const ledger = (view === "pending" ? pendingQueue : periodTransactions).filter(row => {
    const student = students.get(row.student_id);
    return (view === "pending" || ((!day || row.paid_on === day) && (status === "all" || row.status === status))) &&
      matchesHead(fees.get(row.student_fee_id)) && (!method || row.payment_method === method) &&
      includesQuery(search, student?.full_name, student?.student_code, row.reference_number, row.notes);
  });
  const remaining = (schedule === "due" ? due : scopedFees.filter(fee => fee.balance > 0 && students.get(fee.student_id)?.status !== "refunded"))
    .filter(fee => {
      const student = students.get(fee.student_id);
      return matchesHead(fee) && includesQuery(search, student?.full_name, student?.student_code, student?.university_name, fee.name);
    });

  const loggable = snapshot.fees.filter(fee => isDueNow(fee) && availableToLog(fee) > 0 && students.get(fee.student_id)?.status === "active");
  const payerIds = new Set(loggable.map(fee => fee.student_id));
  const payerOptions = snapshot.students.filter(student => payerIds.has(student.id) &&
    (student.id === payer || includesQuery(payerQuery, student.full_name, student.student_code, student.phone)));
  const selected = loggable.find(fee => fee.id === selectedFee && fee.student_id === payer) ?? null;
  const activeTransaction = overlay && overlay.mode !== "log" ? transactions.get(overlay.id) : undefined;

  function changeView(next: View) {
    const url = new URL(window.location.href);
    url.searchParams.set("view", next);
    window.history.replaceState(null, "", url);
  }

  function jumpToBreakdown(action: "verified" | "pending" | "receivables") {
    setCurrency(analyticsCurrency);
    setChartMonth("");
    setDay("");
    setSearch("");
    setHead("");
    setMethod("");
    if (action === "verified") setStatus("verified");
    if (action === "receivables") setSchedule("due");
    changeView(action === "verified" ? "ledger" : action);
    scrollToWorkspace();
  }

  function scrollToWorkspace() {
    document.getElementById("finance-workspace")?.scrollIntoView({ block: "start" });
  }

  function openLog(fee?: FinanceFee) {
    setPayer(fee?.student_id ?? "");
    setSelectedFee(fee?.id ?? "");
    setPayerQuery("");
    setOverlay({ mode: "log" });
  }

  function openDetail(id: string, reject = false) {
    setRejecting(reject);
    setOverlay({ mode: "detail", id });
  }

  function decide(id: string, decision: "verified" | "rejected", reason?: string) {
    const transaction = transactions.get(id);
    if (!transaction || verifying) return;
    startVerification(async () => {
      try {
        const response = await verifyPaymentAction({ transactionId: id, decision, reason });
        if (!response.ok) return void toast.error(response.error.message);
        const gateFee = fees.get(transaction.student_fee_id)?.is_gate;
        const cleared = decision === "verified" && gateFee && celebrateGateUnlock(Boolean(students.get(transaction.student_id)?.gate0_cleared_at),
          response.data.gate0_cleared);
        if (!cleared) toast.success(decision === "verified" ? "Payment verified" : "Payment rejected");
        setRejecting(false);
        router.refresh();
      } catch {
        toast.error("The payment update could not be confirmed. Refresh before retrying.");
      }
    });
  }

  function exportView() {
    if (view === "receivables") {
      downloadCsv("finance-receivables.csv", ["Student", "TRV", "University", "Fee head", "Currency", "Scheduled", "Verified", "Pending", "Balance", "Fee status"],
        remaining.map(fee => {
          const student = students.get(fee.student_id);
          return [student?.full_name, student?.student_code, student?.university_name, fee.name,
            fee.currency, fee.amount, fee.amount_paid, fee.pending, fee.balance, fee.status];
        }));
      return;
    }
    downloadCsv(`finance-${view}.csv`, ["Paid on", "Logged at (IST)", "Student", "TRV", "University", "Fee head", "Method", "Reference", "Currency",
      "Amount", "Status", "Notes", "Logged by", "Reviewed by", "Reviewed at (IST)", "Rejection reason"], ledger.map(row => {
      const student = students.get(row.student_id);
      return [row.paid_on, formatDateTime(row.logged_at), student?.full_name, student?.student_code, student?.university_name,
        fees.get(row.student_fee_id)?.name, methodLabel(row.payment_method), row.reference_number, row.currency, row.amount,
        row.status, row.notes, row.logged_by_name, row.verified_by_name, row.verified_at && formatDateTime(row.verified_at), row.rejection_reason];
    }));
  }

  return <div className="space-y-5">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[28px] font-bold leading-tight tracking-[-0.03em] text-ink">Finance</h1>
        <p className="mt-1 flex items-center gap-2 text-[13px] text-ink-3">
          <span className="size-1.5 shrink-0 rounded-full bg-emerald-500 ring-2 ring-emerald-100" />
          Collections, daily cashflow &amp; pending student receivables
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={exportView}><Download /> Export CSV</Button>
        <Button variant="secondary" disabled={refreshing} onClick={() => startRefresh(() => router.refresh())}>
          <RefreshCw className={refreshing ? "animate-spin" : ""} /> Refresh
        </Button>
        <Button className="bg-brand font-semibold" onClick={() => openLog()}><Plus /> Log Payment</Button>
      </div>
    </header>

    <section aria-label="Finance filters" className="relative space-y-2 rounded-xl border border-line bg-surface p-3 shadow-card lg:sticky lg:top-[88px] lg:z-10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl<Preset> className="flex-wrap" size="sm" ariaLabel="Date range" items={presets} value={preset} onChange={value => {
          setPreset(value); setChartMonth(""); setDay("");
        }} />
        <SegmentedControl<CurrencyFilter> size="sm" ariaLabel="Currency" value={currency}
          items={[{ value: "all", label: "All" }, { value: "INR", label: "INR ₹" }, { value: "USD", label: "USD $" }]}
          onChange={value => { setCurrency(value); if (value !== "all") setChartCurrency(value); setChartMonth(""); setHead(""); }} />
      </div>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1.4fr)]">
        <Field label="From" htmlFor="finance-from"><IndianDateInput id="finance-from" value={from} onChange={value => {
          setCustom({ from: value, to }); setPreset("custom"); setChartMonth(""); setDay("");
        }} /></Field>
        <Field label="To" htmlFor="finance-to"><IndianDateInput id="finance-to" value={to} onChange={value => {
          setCustom({ from, to: value }); setPreset("custom"); setChartMonth(""); setDay("");
        }} /></Field>
        <Field label="Country" htmlFor="finance-country"><Select id="finance-country" value={country} onChange={event => {
          setCountry(event.target.value); setUniversity(""); setHead(""); setChartMonth("");
        }}>
          <option value="">All countries</option>
          {[...countries].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select></Field>
        <Field label="University" htmlFor="finance-university"><Select id="finance-university" value={university} onChange={event => {
          setUniversity(event.target.value); setHead(""); setChartMonth("");
        }}>
          <option value="">All universities</option>
          {[...universities].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select></Field>
      </div>
      {invalidRange && <p role="alert" className="text-xs text-rose-700">The To date must be on or after the From date.</p>}
    </section>

    <div className="isolate pt-2">
      <FinanceMetrics verified={verified} pending={pendingQueue} due={due} refunds={scopedRefunds}
        students={students} currency={currency} period={period} />
    </div>

    <div className="grid gap-3 xl:grid-cols-12">
      <CollectionAnalytics transactions={periodTransactions} pending={pendingQueue} due={due} refunds={scopedRefunds}
        from={from} to={to} today={today} invalidRange={invalidRange}
        currency={analyticsCurrency} onCurrencyChange={value => {
          setChartCurrency(value); setChartMonth("");
          if (currency !== "all") { setCurrency(value); setHead(""); }
        }}
        month={chartMonth} onMonth={setChartMonth} selectedDay={day}
        onDay={value => { setDay(value); changeView("ledger"); scrollToWorkspace(); }}
        onBreakdownAction={jumpToBreakdown} />
      <FeeBreakdown fees={activeFees} />
    </div>

    <section id="finance-workspace" className="min-w-0 scroll-mt-20 rounded-xl border border-line bg-surface shadow-card lg:scroll-mt-[246px]">
      <div className="border-b border-line px-4 pt-2">
        <UnderlineTabs<View> value={view} onChange={changeView} items={[
          { value: "ledger", label: "Transaction Ledger" }, { value: "pending", label: "Pending Verification", count: pendingQueue.length },
          { value: "receivables", label: "Pending Receivables" },
        ]} />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <SearchInput className="min-w-40 flex-1" value={search} onChange={setSearch} placeholder={view === "receivables"
          ? "Search student, TRV, university or fee…" : "Search student, TRV, reference or notes…"} />
        {view === "ledger" && <Select className="w-auto max-w-full" aria-label="Transaction status" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="all">All statuses</option><option value="verified">Verified</option>
          <option value="pending_verification">Pending</option><option value="rejected">Rejected</option>
        </Select>}
        <Select className="w-auto max-w-full" aria-label="Fee head" value={head} onChange={event => setHead(event.target.value)}>
          <option value="">All fee heads</option>{heads.map(name => <option key={name}>{name}</option>)}
        </Select>
        {view !== "receivables" && <Select className="w-auto max-w-full" aria-label="Payment method" value={method} onChange={event => setMethod(event.target.value)}>
          <option value="">All methods</option>{PAYMENT_METHODS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </Select>}
        {view === "ledger" && <SegmentedControl size="sm" ariaLabel="Ledger layout" value={grouping} onChange={setGrouping}
          items={[{ value: "flat", label: "Flat Table" }, { value: "daily", label: "Group by Day" }]} />}
        {view === "receivables" && <SegmentedControl size="sm" ariaLabel="Fee schedule" value={schedule} onChange={setSchedule}
          items={[{ value: "due", label: "Unlocked & Due Now" }, { value: "full", label: "Full Remaining Schedule" }]} />}
        {day && view === "ledger" && <Button variant="secondary" size="xs" onClick={() => setDay("")}>Filtered to {formatDate(day)} <X /></Button>}
        {view === "pending" && <span className="text-xs text-ink-3">All dates · oldest first</span>}
      </div>
      {view === "receivables" ? <Receivables rows={remaining} students={students} onLog={openLog} /> :
        <FinanceLedger rows={ledger} students={students} fees={fees} now={snapshot.generated_at} pendingView={view === "pending"} grouped={view === "ledger" && grouping === "daily"}
          busy={verifying} onDetail={id => openDetail(id)} onReceipt={id => setOverlay({ mode: "receipt", id })}
          onVerify={id => decide(id, "verified")} onReject={id => openDetail(id, true)} />}
    </section>

    {overlay?.mode === "log" && <PaymentEntryDrawer open fee={selected} today={today} pendingSum={selected?.pending ?? 0}
      onClose={close} onLogged={() => router.refresh()} picker={<div className="mb-4 space-y-3 rounded-xl border border-line bg-canvas p-3">
        <SearchInput value={payerQuery} onChange={setPayerQuery} placeholder="Find student by name, TRV or phone" />
        <Field label="Student" htmlFor="finance-payer" required>
          <Select id="finance-payer" value={payer} onChange={event => { setPayer(event.target.value); setSelectedFee(""); }}>
            <option value="">{payerOptions.length ? "Choose a student" : "No students with a payable fee"}</option>
            {payerOptions.map(student => <option key={student.id} value={student.id}>{student.full_name} · {student.student_code} · {student.university_short_name}</option>)}
          </Select>
        </Field>
        <Field label="Fee to pay" htmlFor="finance-pay-fee" required>
          <Select id="finance-pay-fee" value={selectedFee} disabled={!payer} onChange={event => setSelectedFee(event.target.value)}>
            <option value="">Choose a fee</option>
            {loggable.filter(fee => fee.student_id === payer).map(fee =>
              <option key={fee.id} value={fee.id}>{fee.name} · {formatCurrency(availableToLog(fee), fee.currency)} available</option>)}
          </Select>
        </Field>
      </div>} />}
    {overlay?.mode === "receipt" && activeTransaction && <ReceiptModal transaction={activeTransaction} onClose={close} />}
    {overlay?.mode === "detail" && activeTransaction && <TransactionDetail key={activeTransaction.id} transaction={activeTransaction}
      student={students.get(activeTransaction.student_id)} fee={fees.get(activeTransaction.student_fee_id)}
      rejecting={rejecting} setRejecting={setRejecting} busy={verifying} onClose={close}
      onDecision={(decision, reason) => decide(activeTransaction.id, decision, reason)} />}
  </div>;
}
