// No RBAC (026): every authenticated user has full access. These helpers exist only so call sites stay
// uniform; they always return true. Authentication itself is enforced by src/proxy.ts / requireStaff().
export const VISA_STAGES = [4, 5, 6] as const;
export const isVisaStage = (stage: number) => stage >= 4 && stage <= 6;
export const canManagePayments = (): boolean => true;
export const canManageVisa = (): boolean => true;
export const canDeleteStudents = (): boolean => true;
export const canEditStage = (): boolean => true;
