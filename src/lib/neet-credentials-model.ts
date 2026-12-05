// Plain (server + client) module: 039 NEET Credentials — types and field definitions. Never holds a password.

export const NEET_CREDENTIAL_KEYS = ["candidate_name", "application_number", "email", "registration_number"] as const;
export type NeetCredentialKey = (typeof NEET_CREDENTIAL_KEYS)[number];
export type NeetCredentialFields = { [K in NeetCredentialKey]: string | null };

/** What the browser ever receives: the four plain fields + whether a password is stored. Never the ciphertext. */
export type NeetCredentials = NeetCredentialFields & {
  student_id: string;
  has_password: boolean;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
  updated_by_name: string | null;
};

export const NEET_CREDENTIAL_MAX: Record<NeetCredentialKey, number> = {
  candidate_name: 120, application_number: 60, email: 254, registration_number: 60,
};
export const NEET_PASSWORD_MAX = 128;

export const NEET_CREDENTIAL_FIELDS: { key: NeetCredentialKey; label: string; placeholder: string; mono?: boolean; type?: "email" }[] = [
  { key: "candidate_name", label: "Candidate Name", placeholder: "As on the NEET application" },
  { key: "application_number", label: "Application Number", placeholder: "e.g. 240411234567", mono: true },
  { key: "email", label: "Email", placeholder: "Registered email", type: "email" },
  { key: "registration_number", label: "Registration Number", placeholder: "NEET registration number", mono: true },
];

/** Labels for the changed-field names in audit / activity lines ("password" is a name only — never a value). */
export const NEET_CREDENTIAL_LABEL: Record<NeetCredentialKey | "password", string> = {
  candidate_name: "Candidate Name", application_number: "Application Number", email: "Email",
  registration_number: "Registration Number", password: "Password",
};
