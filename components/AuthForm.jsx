"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { authClient } from "@/lib/auth-client";
import { paint } from "@/lib/themes";
import { store } from "@/lib/client";
import BrandArt from "./BrandArt";

export default function AuthForm({ initialMode = "signin", google = false }) {
  const [mode, setMode] = useState(initialMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shake, setShake] = useState(0);

  useEffect(() => { paint(store.get("theme", "original"), store.get("appearance", "light")); }, []);

  const signup = mode === "signup";

  const fail = (msg) => {
    setError(msg);
    setShake((n) => n + 1);
    setBusy(false);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    if (signup && !name.trim()) return fail("What should we call you?");
    if (password.length < 8) return fail("Use at least 8 characters for your password.");
    setBusy(true);
    const res = signup
      ? await authClient.signUp.email({ name: name.trim(), email: email.trim(), password })
      : await authClient.signIn.email({ email: email.trim(), password });
    if (res.error) {
      const code = res.error.code || "";
      return fail(
        code === "INVALID_EMAIL_OR_PASSWORD" ? "That email and password don't match."
          : code === "USER_ALREADY_EXISTS" || code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" ? "There's already an account with that email. Sign in instead?"
          : res.error.message
            || (res.error.status === 404 ? "Accounts aren't switched on for this site yet (DATABASE_URL isn't set on the server)."
              : res.error.status >= 500 ? `The server hit an error (${res.error.status}). Check /api/health for what's missing.`
              : `Something went wrong (${res.error.status || "no connection"}). Try again.`),
      );
    }
    store.set("onboarded", true);
    window.location.href = "/";
  };

  const withGoogle = async () => {
    setBusy(true);
    const res = await authClient.signIn.social({ provider: "google", callbackURL: "/" });
    if (res?.error) fail(res.error.message || "Google sign-in failed.");
  };

  return (
    <div className="auth-shell">
      <BrandArt />

      <main className="auth-side">
        <form className="auth-card" onSubmit={submit} key={shake} data-shake={shake > 0 || undefined}>
          <div className="auth-brand-mini"><span className="dot" /><span>blurt<em>.</em></span></div>
          <h1>{signup ? "Make your free space" : "Welcome back"}</h1>
          <p className="auth-lead">{signup ? "Your lists, your names, your theme — saved and synced." : "Pick up right where your brain left off."}</p>

          <div className="auth-tabs" data-mode={mode}>
            <i />
            <button type="button" className={!signup ? "on" : ""} onClick={() => { setMode("signin"); setError(""); }}>Sign in</button>
            <button type="button" className={signup ? "on" : ""} onClick={() => { setMode("signup"); setError(""); }}>Create account</button>
          </div>

          {google && (
            <>
              <button type="button" className="auth-google" onClick={withGoogle} disabled={busy}>
                <svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
                Continue with Google
              </button>
              <div className="auth-or"><span>or</span></div>
            </>
          )}

          <div className={`auth-name${signup ? " open" : ""}`}>
            <label className="auth-field">
              <span>Your name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Ajinkya" autoComplete="name" tabIndex={signup ? 0 : -1} />
            </label>
          </div>
          <label className="auth-field">
            <span>Email</span>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
          </label>
          <label className="auth-field">
            <span>Password</span>
            <div className="pw">
              <input
                type={show ? "text" : "password"} required minLength={8} value={password}
                onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters"
                autoComplete={signup ? "new-password" : "current-password"}
              />
              <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}>{show ? "Hide" : "Show"}</button>
            </div>
            {signup && <Strength value={password} />}
          </label>

          {error && <p className="auth-err" role="alert">{error}</p>}

          <button className="auth-submit" disabled={busy}>
            {busy ? <span className="spinner" /> : signup ? "Create my space" : "Sign in"}
          </button>

          <p className="auth-foot">
            {signup ? "Free forever. No card, no spam." : <>New here? <Link href="/welcome">Take the 30-second tour</Link></>}
          </p>
        </form>
      </main>
    </div>
  );
}

function Strength({ value }) {
  const score = [value.length >= 8, value.length >= 12, /[A-Z]/.test(value) && /[a-z]/.test(value), /\d|[^\w]/.test(value)].filter(Boolean).length;
  const label = ["Too short", "Okay", "Good", "Strong", "Great"][value.length < 8 ? 0 : score];
  return (
    <div className="strength" data-score={value.length < 8 ? 0 : score} aria-live="polite">
      <i /><i /><i /><i />
      <small>{value ? label : ""}</small>
    </div>
  );
}
