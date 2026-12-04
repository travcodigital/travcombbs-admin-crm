import { z } from "zod";

/**
 * Shared (client + server) validation for onboarding. The server re-validates
 * in src/lib/workflow-engine.ts; the database enforces the rest.
 */
export const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), schema.optional());

export const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9\s-]{6,18}$/, "Enter a valid phone number.");

export const residentialStates = [
  "Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh",
  "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat", "Haryana",
  "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep",
  "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Puducherry",
  "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand",
  "West Bengal", "Outside India / Other",
] as const;

/** Course dropdown (021). Existing free-text values stay valid on edit. */
export const COURSES = ["MBBS", "Dentistry", "Nursing", "Physiotherapy", "Allied Health", "Others Course"] as const;
/** 037: the only Passport Status options offered anywhere in the CRM (in this order). */
export const PASSPORT_STATUSES = { no_passport: "No Passport", applied: "Applied", active: "Active", renewal_required: "Renewal Required" } as const;
export const NEET_OPTIONS = {
  MD: { label: "MD", caption: "NEET Qualified" },
  DMD: { label: "DMD", caption: "Not NEET Qualified" },
} as const;
export type PassportStatusKey = keyof typeof PASSPORT_STATUSES;
const PASSPORT_KEYS = Object.keys(PASSPORT_STATUSES) as [PassportStatusKey, ...PassportStatusKey[]];

/**
 * Normalises any stored / legacy passport value to one of the four options (null = not recorded):
 * pending · not updated → No Passport, valid → Active, expiring soon · expired → Renewal Required.
 */
export function normalizePassportStatus(value: string | null | undefined): PassportStatusKey | null {
  const v = value?.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!v) return null;
  if (v in PASSPORT_STATUSES) return v as PassportStatusKey;
  if (v === "pending" || v === "not_updated" || v === "none" || v === "no") return "no_passport";
  if (v === "valid" || v === "updated") return "active";
  if (v === "expiring_soon" || v === "expired" || v === "renewal") return "renewal_required";
  return null;
}
/** No Passport / Renewal Required block the master-sheet stage once the Admission Fee is verified (display only). */
export const isPassportBlocking = (value: string | null | undefined) => {
  const k = normalizePassportStatus(value);
  return k === "no_passport" || k === "renewal_required";
};
export const PASSPORT_TONE: Record<PassportStatusKey, string> = {
  no_passport: "bg-rose-50 text-rose-700",
  applied: "bg-blue-50 text-blue-700",
  active: "bg-emerald-50 text-emerald-700",
  renewal_required: "bg-amber-50 text-amber-700",
};
/** Accepts legacy values on input and always hands one of the four keys to the engine. */
const passportStatus = z.preprocess((v) => (typeof v === "string" ? normalizePassportStatus(v) ?? v : v), z.enum(PASSPORT_KEYS, { error: "Select a passport status." }));

const passportNo = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,12}$/, "Passport numbers are 6–12 letters/digits.");
/** Aadhaar: 12 digits; spaces/dashes are stripped. */
const aadhaar = z.preprocess(
  (v) => (typeof v === "string" ? v.replace(/[\s-]/g, "") : v),
  z.string().regex(/^\d{12}$/, "Aadhaar numbers have 12 digits."),
);
const place = z.string().trim().max(120);
const personName = z.string().trim().min(2, "Enter at least 2 characters.").max(120);

export const onboardStudentInput = z.object({
  fullName: z.string().trim().min(2, "Enter the student's full name.").max(120),
  gender: z.enum(["male", "female", "other"], { error: "Select a gender." }),
  dateOfBirth: z.iso
    .date({ error: "Enter a valid date of birth." })
    .refine((d) => d >= "1950-01-01" && new Date(d) < new Date(), "Date of birth must be in the past."),
  phone,
  guardianPhone: optional(phone),
  alternatePhone: optional(phone),
  fatherName: optional(personName),
  fatherPhone: optional(phone),
  motherName: optional(personName),
  motherPhone: optional(phone),
  guardianName: optional(personName),
  email: optional(z.email("Enter a valid email.").trim().toLowerCase()),
  nationality: z.string().trim().min(2).max(60).default("Indian"),
  residentialCountry: place.min(2, "Select a country."),
  residentialState: optional(place),
  residentialCity: optional(place),
  minorOverride: z.boolean().default(false),
  passportNumber: optional(passportNo),
  passportStatus: optional(passportStatus),
  aadhaarNumber: optional(aadhaar),
  fatherPassportNo: optional(passportNo),
  motherPassportNo: optional(passportNo),
  neetQualification: z.enum(["MD", "DMD"]).default("MD"),
  universityId: z.uuid({ error: "Select a university." }),
  course: z.enum(COURSES, { error: "Select a course." }),
  academicYear: z.string().trim().regex(/^\d{4}-\d{2}$/, "Use the format 2026-27."),
  intake: z.string().trim().min(3, "Select an intake.").max(40),
  externalPartnerId: optional(
    z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{3,64}$/, "Letters, digits, - and _ only (e.g. STU-10293)."),
  ),
  passportUpdated: z.boolean().default(false),
}).refine((v) => Boolean(v.passportNumber || v.passportStatus || v.aadhaarNumber), {
  path: ["identity"],
  error: "Add passport details, Aadhaar details, or both.",
});

/** Partial profile edit (cockpit "Edit student"). Only columns staff may change. */
export const updateStudentInput = z.object({
  studentId: z.uuid(),
  fullName: z.string().trim().min(2, "Enter the student's full name.").max(120).optional(),
  gender: z.enum(["male", "female", "other"]).optional(),
  dateOfBirth: optional(
    z.iso.date({ error: "Enter a valid date of birth." }).refine((d) => d >= "1950-01-01" && new Date(d) < new Date(), "Date of birth must be in the past."),
  ),
  phone: optional(phone),
  guardianPhone: optional(phone).nullable(),
  alternatePhone: optional(phone).nullable(),
  fatherName: optional(personName).nullable(),
  fatherPhone: optional(phone).nullable(),
  motherName: optional(personName).nullable(),
  motherPhone: optional(phone).nullable(),
  guardianName: optional(personName).nullable(),
  email: optional(z.email("Enter a valid email.").trim().toLowerCase()).nullable(),
  nationality: optional(z.string().trim().min(2).max(60)),
  city: optional(z.string().trim().max(80)).nullable(),
  state: optional(z.string().trim().max(80)).nullable(),
  residentialCountry: optional(place).nullable(),
  residentialState: optional(place).nullable(),
  residentialCity: optional(place).nullable(),
  passportNumber: optional(passportNo).nullable(),
  passportStatus: optional(passportStatus).nullable(),
  aadhaarNumber: optional(aadhaar).nullable(),
  fatherPassportNo: optional(passportNo).nullable(),
  motherPassportNo: optional(passportNo).nullable(),
  neetQualification: z.enum(["MD", "DMD"]).optional(),
  passportUpdated: z.boolean().optional(),
  minorOverride: z.boolean().optional(),
  course: optional(z.string().trim().max(80)),
  academicYear: optional(z.string().trim().regex(/^\d{4}-\d{2}$/, "Use the format 2026-27.")),
  intake: optional(z.string().trim().min(3).max(40)),
  externalPartnerId: optional(z.string().trim().regex(/^[A-Za-z0-9_-]{3,64}$/, "Letters, digits, - and _ only (e.g. STU-10293).")).nullable(),
  assignedExecutiveId: optional(z.uuid()).nullable(),
  notes: optional(z.string().trim().max(4000)).nullable(),
});
export type UpdateStudentInput = z.input<typeof updateStudentInput>;
export type OnboardStudentInput = z.input<typeof onboardStudentInput>;

export function academicYearOptions(today: string) {
  const y = Number(today.slice(0, 4));
  return [y - 1, y, y + 1].map((start) => `${start}-${String((start + 1) % 100).padStart(2, "0")}`);
}

/** Georgian MBBS intakes: September (main) and February/March (spring). */
export function intakeOptions(today: string) {
  const y = Number(today.slice(0, 4));
  return [`September ${y}`, `February ${y + 1}`, `September ${y + 1}`, `February ${y + 2}`];
}
