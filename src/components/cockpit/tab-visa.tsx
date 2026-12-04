"use client";

import { VisaProcessing } from "@/components/dms/visa-workspace";
import { useCockpit } from "./context";
import { TravelDocOcrCard } from "./travel-doc-ocr";

/** Visa tab: Visa Document OCR (033) above the layout's visa stages (020 · 032: Georgia 04–05, Russia 03). */
export function VisaTab() {
  const { data } = useCockpit();
  return (
    <div className="space-y-5">
      <TravelDocOcrCard docType="visa" initial={data.visaRecord} />
      <VisaProcessing />
    </div>
  );
}
