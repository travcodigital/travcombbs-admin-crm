import { redirect } from "next/navigation";

/** Finance Master became Finance (/finance); old links and bookmarks land there. */
export default function FinanceMasterRedirect() {
  redirect("/finance");
}
