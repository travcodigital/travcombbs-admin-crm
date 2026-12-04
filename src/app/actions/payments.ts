"use server";

import { revalidatePath } from "next/cache";
import { deleteStudentPayment, recordAdmissionPayment, logCombinedPayment, logStudentPayment, markAdmissionDuesCleared, setAdmissionFeeTerms, setStudentFeeAmount, setUsdToInrRate, updateStudentPayment, verifyPaymentTransaction } from "@/lib/workflow-engine";

// Thin wrappers: validation, role checks and auditing live in the engine + database.
const refresh = () => {
  revalidatePath("/");
  revalidatePath("/finance", "layout"); // /finance and /finance/master
  revalidatePath("/students", "layout");
};
const wrap = <A, R extends { ok: boolean }>(fn: (a: A) => Promise<R>) => async (a: A) => {
  const result = await fn(a);
  if (result.ok) refresh();
  return result;
};

export async function logStudentPaymentAction(input: Parameters<typeof logStudentPayment>[0]) {
  return wrap(logStudentPayment)(input);
}
export async function logCombinedPaymentAction(input: Parameters<typeof logCombinedPayment>[0]) {
  return wrap(logCombinedPayment)(input);
}
export async function updateStudentPaymentAction(input: Parameters<typeof updateStudentPayment>[0]) {
  return wrap(updateStudentPayment)(input);
}
export async function deleteStudentPaymentAction(input: Parameters<typeof deleteStudentPayment>[0]) {
  return wrap(deleteStudentPayment)(input);
}
export async function confirmStudentPaymentAction(paymentId: string) {
  return wrap(verifyPaymentTransaction)({ transactionId: paymentId, decision: "verified" });
}
export async function setUsdToInrRateAction(rate: number) {
  return wrap(setUsdToInrRate)({ rate });
}
export async function setAdmissionFeeTermsAction(input: Parameters<typeof setAdmissionFeeTerms>[0]) {
  return wrap(setAdmissionFeeTerms)(input);
}
export async function markAdmissionDuesClearedAction(input: Parameters<typeof markAdmissionDuesCleared>[0]) {
  return wrap(markAdmissionDuesCleared)(input);
}
export async function recordAdmissionPaymentAction(input: Parameters<typeof recordAdmissionPayment>[0]) {
  return wrap(recordAdmissionPayment)(input);
}
export async function setStudentFeeAmountAction(input: Parameters<typeof setStudentFeeAmount>[0]) {
  return wrap(setStudentFeeAmount)(input);
}
