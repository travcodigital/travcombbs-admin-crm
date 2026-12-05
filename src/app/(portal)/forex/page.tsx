import { redirect } from "next/navigation";

/** The Forex Calculator now lives under Settings → Forex Calculator; old links land there. */
export default function ForexPage() {
  redirect("/settings?tab=forex");
}
