import { redirect } from "next/navigation";

/** Legacy university roster route → unified Students page. */
export default async function LegacyUniversityPage({ params }: { params: Promise<{ countryCode: string; universityCode: string }> }) {
  const { countryCode, universityCode } = await params;
  redirect(`/students?country=${encodeURIComponent(countryCode.toLowerCase())}&university=${encodeURIComponent(universityCode.toLowerCase())}`);
}
