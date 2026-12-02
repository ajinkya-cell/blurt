import { headers } from "next/headers";
import { redirect } from "next/navigation";
import BlurtApp from "@/components/BlurtApp";
import { DB_ENABLED, getSession } from "@/lib/auth.mjs";

export const dynamic = "force-dynamic";

export default async function Page() {
  if (!DB_ENABLED) return <BlurtApp user={null} />;
  const session = await getSession(await headers());
  if (!session) redirect("/welcome");
  const { name, email, image } = session.user;
  return <BlurtApp user={{ name, email, image }} />;
}
