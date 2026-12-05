"use server";

import { revalidatePath } from "next/cache";
import {
  completeStudentStep,
  createSignedFileUrl,
  deleteStudentPermanently,
  logPaymentTransaction,
  markStudentRefunded, restoreRefundedStudent,
  onboardStudent,
  registerDocumentUpload,
  requestAdditionalDocument,
  rescheduleInterview,
  reviewDocument,
  scheduleInterview,
  setStudentStatus,
  updateInterviewStatus,
  updateStudentProfile,
  verifyPaymentTransaction,
  type OnboardStudentInput,
} from "@/lib/workflow-engine";
import type { UpdateStudentInput } from "@/lib/schemas/student";
import { purgeStorageObjects } from "@/lib/storage-purge";

// Thin Server Actions: validation, authorization and auditing live in the engine + DB.
const refresh = () => {
  revalidatePath("/");
  revalidatePath("/finance", "layout"); // /finance and /finance/master
  revalidatePath("/students", "layout");
};

export async function createStudentAction(input: OnboardStudentInput) {
  const result = await onboardStudent(input);
  if (result.ok) refresh();
  return result;
}

export async function scheduleInterviewAction(input: Parameters<typeof scheduleInterview>[0]) {
  const result = await scheduleInterview(input);
  if (result.ok) refresh();
  return result;
}

export async function updateInterviewStatusAction(input: Parameters<typeof updateInterviewStatus>[0]) {
  const result = await updateInterviewStatus(input);
  if (result.ok) refresh();
  return result;
}

export async function verifyPaymentAction(input: Parameters<typeof verifyPaymentTransaction>[0]) {
  const result = await verifyPaymentTransaction(input);
  if (result.ok) refresh();
  return result;
}

export async function reviewDocumentAction(input: Parameters<typeof reviewDocument>[0]) {
  const result = await reviewDocument(input);
  if (result.ok) refresh();
  return result;
}

/** 60-second signed URL (preview) or a download URL (string = standardized download filename). Storage RLS decides access. */
export async function signedFileUrlAction(bucket: "student-documents" | "payment-receipts", path: string, download: boolean | string = false) {
  return createSignedFileUrl(bucket, path, 60, download);
}

const wrap =
  <A, R extends { ok: boolean }>(fn: (a: A) => Promise<R>) =>
  async (a: A) => {
    const result = await fn(a);
    if (result.ok) refresh();
    return result;
  };

export async function completeStepAction(input: Parameters<typeof completeStudentStep>[0]) {
  return wrap(completeStudentStep)(input);
}
export async function logPaymentAction(input: Parameters<typeof logPaymentTransaction>[0]) {
  return wrap(logPaymentTransaction)(input);
}
export async function registerUploadAction(input: Parameters<typeof registerDocumentUpload>[0]) {
  return wrap(registerDocumentUpload)(input);
}
export async function requestDocumentAction(input: Parameters<typeof requestAdditionalDocument>[0]) {
  return wrap(requestAdditionalDocument)(input);
}
export async function updateStudentAction(input: UpdateStudentInput) {
  return wrap(updateStudentProfile)(input);
}
export async function setStudentStatusAction(input: Parameters<typeof setStudentStatus>[0]) {
  return wrap(setStudentStatus)(input);
}
export async function rescheduleInterviewAction(input: Parameters<typeof rescheduleInterview>[0]) {
  return wrap(rescheduleInterview)(input);
}

export async function markRefundAction(input: Parameters<typeof markStudentRefunded>[0]) {
  const result = await markStudentRefunded(input);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
export async function restoreRefundAction(input: Parameters<typeof restoreRefundedStudent>[0]) {
  const result = await restoreRefundedStudent(input);
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

/** 025: permanent delete (super admin). Storage is purged only after the DB transaction has committed. */
export async function deleteStudentAction(studentId: string) {
  const result = await deleteStudentPermanently({ studentId });
  if (!result.ok) return result;
  const storage = await purgeStorageObjects(result.data);
  revalidatePath("/", "layout");
  return { ok: true as const, data: { files: result.data.length, removed: storage.removed, failed: storage.failed } };
}
