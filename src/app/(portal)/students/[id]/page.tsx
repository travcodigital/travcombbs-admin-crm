import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { requireStaff } from "@/lib/auth";
import { loadCockpit } from "@/lib/cockpit";
import { HeaderDetails } from "@/components/shell/header-details";
import { StudentCockpit } from "@/components/cockpit/cockpit";
import { resolveCockpitTab } from "@/components/cockpit/tabs";

export const metadata: Metadata = { title: "Student" };

export default async function StudentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, sp, profile] = await Promise.all([params, searchParams, requireStaff()]);
  if (!z.uuid().safeParse(id).success) notFound();
  const data = await loadCockpit(id);
  if (!data) notFound();
  const { overview, countryCode } = data;
  const countryHref = countryCode ? `/students?country=${countryCode.toLowerCase()}` : undefined;
  return (
    <>
      <HeaderDetails pathname={`/students/${id}`} student={{ id, name: overview.full_name, code: overview.student_code }} crumbs={[
        { label: "Students", href: "/students" },
        { label: overview.country_name, href: countryHref },
        { label: overview.university_short_name, href: countryHref ? `${countryHref}&university=${overview.university_code.toLowerCase()}` : undefined },
        { label: overview.student_code },
      ]} />
      <StudentCockpit data={data} viewer={{ id: profile.id, role: profile.role }} initialTab={resolveCockpitTab(sp.tab)} />
    </>
  );
}
