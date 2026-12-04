import { redirect } from "next/navigation";

/** Legacy country card route → unified Students page. */
export default async function LegacyCountryPage({ params }: { params: Promise<{ countryCode: string }> }) {
  const { countryCode } = await params;
  redirect(`/students?country=${encodeURIComponent(countryCode.toLowerCase())}`);
}
