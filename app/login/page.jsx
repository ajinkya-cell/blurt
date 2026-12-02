import { headers } from "next/headers";
import { redirect } from "next/navigation";
import AuthForm from "@/components/AuthForm";
import { DB_ENABLED, GOOGLE_ENABLED, getSession } from "@/lib/auth.mjs";
import "../auth.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in — Blurt" };

export default async function LoginPage({ searchParams }) {
  if (!DB_ENABLED) redirect("/");
  if (await getSession(await headers())) redirect("/");
  const { mode } = await searchParams;
  return <AuthForm initialMode={mode === "signup" ? "signup" : "signin"} google={GOOGLE_ENABLED} />;
}
