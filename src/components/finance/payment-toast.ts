import { toast } from "sonner";

export function celebrateGateUnlock(gate0Before: boolean, gate0After: boolean, stageName?: string) {
  if (!gate0Before && gate0After) {
    toast.success("🎉 Enrollment activated — Stage 01 unlocked", {
      description: stageName ? `${stageName} is ready in Documents.` : "Open Documents to start Onboarding.",
      duration: 7000,
    });
    return true;
  }
  return false;
}

