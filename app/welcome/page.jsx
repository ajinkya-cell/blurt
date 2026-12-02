import { headers } from "next/headers";
import { redirect } from "next/navigation";
import Onboarding from "@/components/Onboarding";
import { DB_ENABLED, getSession } from "@/lib/auth.mjs";
import "../auth.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Welcome — Blurt" };

export default async function WelcomePage() {
  if (DB_ENABLED && (await getSession(await headers()))) redirect("/");
  return <Onboarding accounts={DB_ENABLED} />;
}
