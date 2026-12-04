"use client";

import { useCallback, useEffect } from "react";
import { useShell } from "@/components/shell/shell-context";
import { SlideOverDrawer } from "@/components/ui/slide-over-drawer";
import type { OnboardingOptions } from "@/lib/students";
import { AddStudentModal } from "./add-student-modal";

export function DashboardEnrollment({ options, today, error }: {
  options: OnboardingOptions;
  today: string;
  error: string | null;
}) {
  const { enrollmentOpen, setEnrollmentOpen } = useShell();
  const close = useCallback(() => setEnrollmentOpen(false), [setEnrollmentOpen]);

  useEffect(() => close, [close]);

  return error ? (
    <SlideOverDrawer open={enrollmentOpen} onClose={close} title="Enrollment unavailable">
      <p role="alert" className="text-sm text-ink-3">The enrollment options could not be loaded. Refresh the dashboard to try again.</p>
    </SlideOverDrawer>
  ) : <AddStudentModal open={enrollmentOpen} onClose={close} options={options} today={today} />;
}
