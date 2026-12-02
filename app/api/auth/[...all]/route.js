import { toNextJsHandler } from "better-auth/next-js";
import { auth } from "@/lib/auth.mjs";

export const dynamic = "force-dynamic";

const off = () => Response.json({ error: "Accounts are off: set DATABASE_URL in .env" }, { status: 404 });
const handlers = auth ? toNextJsHandler(auth) : { GET: off, POST: off };

export const { GET, POST } = handlers;
