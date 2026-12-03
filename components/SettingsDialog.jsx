"use client";
import { forwardRef, useEffect, useState } from "react";
import { THEMES } from "@/lib/themes";
import { store } from "@/lib/client";

const LANGUAGES = [
  ["auto", "Auto-detect (handles mixing)"],
  ["en-IN", "English (India)"],
  ["en-US", "English (US)"],
  ["en-GB", "English (UK)"],
  ["hi-IN", "Hindi"],
  ["mr-IN", "Marathi"],
  ["es-ES", "Spanish"],
  ["fr-FR", "French"],
  ["de-DE", "German"],
  ["ja-JP", "Japanese"],
];

const initials = (name = "") => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";

const SettingsDialog = forwardRef(function SettingsDialog(
  { user, openTick, vocab, setVocab, language, setLanguage, appearance, setAppearance, theme, setTheme, onClearDone, engine },
  ref,
) {
  const [leaving, setLeaving] = useState(false);

  const signOut = async () => {
    setLeaving(true);
    const { authClient } = await import("@/lib/auth-client");
    await authClient.signOut();
    store.set("todos", []); // don't leave this account's list on a shared device
    store.set("unsaved", false);
    store.set("deleted", {});
    window.location.href = "/login";
  };

  return (
    <dialog ref={ref} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
      <form method="dialog" className="sheet">
        <h2>Settings</h2>

        {user && (
          <div className="account-row">
            <span className="avatar">{initials(user.name)}</span>
            <span className="who"><b>{user.name}</b><small>{user.email}</small></span>
            <button type="button" className="btn" onClick={signOut} disabled={leaving}>{leaving ? "Signing out…" : "Sign out"}</button>
          </div>
        )}

        {user && <GeminiKey openTick={openTick} />}

        <div className="field">
          <span>Theme</span>
          <div className="theme-grid">
            {THEMES.map((t) => (
              <button key={t.id} type="button" className={`theme-opt${theme === t.id ? " on" : ""}`} onClick={(e) => setTheme(t.id, e)}>
                <span className="swatch">{t.swatch.slice(0, 2).map((c) => <i key={c} style={{ background: c }} />)}</span>
                {t.name}
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span>Appearance</span>
          <div className="seg">
            {["light", "dark", "system"].map((a) => (
              <button key={a} type="button" className={appearance === a ? "on" : ""} onClick={(e) => setAppearance(a, e)}>
                {a[0].toUpperCase() + a.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <label className="field">
          <span>Names &amp; words I should always get right</span>
          <small>One per line: people, places, brands, jargon. This is the biggest accuracy boost.</small>
          <textarea
            rows={5}
            value={vocab}
            onChange={(e) => setVocab(e.target.value)}
            placeholder={"Ajinkya\nMarcus Aurelius\nPune\nSupabase"}
          />
        </label>
        <label className="field">
          <span>Language</span>
          <select value={language} onChange={(e) => setLanguage(e.target.value)}>
            {LANGUAGES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>
        <div className="sheet-actions">
          <button type="button" className="btn" onClick={onClearDone}>Clear completed</button>
          <button className="btn primary" value="close">Done</button>
        </div>
        <p className="engine">{engine}</p>
      </form>
    </dialog>
  );
});

export default SettingsDialog;

// Bring-your-own Gemini key. Without one, rants come out of the shared free daily limit.
function GeminiKey({ openTick }) {
  const [info, setInfo] = useState(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch("/api/key").then((r) => (r.ok ? r.json() : null)).then(setInfo).catch(() => {});
  }, [openTick]);

  const send = async (method, body) => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/key", {
        method,
        headers: { "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return setError(j.error || "Something went wrong.");
      setInfo(j);
      setDraft("");
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };

  if (!info) return <div className="field"><span>Gemini key</span><div className="key-box skeleton-line" /></div>;
  const left = Math.max(0, info.limit - info.used);

  return (
    <div className="field">
      <span>Gemini key</span>
      <div className={`key-box${info.own ? " own" : ""}`}>
        {info.own ? (
          <div className="key-row">
            <span className="key-badge">Your key</span>
            <code>••••{info.last4}</code>
            <small>No daily limit</small>
            <button type="button" className="btn" disabled={busy} onClick={() => send("DELETE")}>Remove</button>
          </div>
        ) : (
          <>
            {info.shared && (
              <div className="key-usage">
                <div className="key-usage-top">
                  <b>{left} of {info.limit}</b> free rants left today
                </div>
                <div className="meter"><i style={{ width: `${Math.min(100, (info.used / Math.max(1, info.limit)) * 100)}%` }} /></div>
              </div>
            )}
            <small>
              {info.shared ? "Want no limit? " : "Add a key to start. "}
              Paste your own free key from{" "}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>. It takes a minute.
            </small>
            <div className="key-input">
              <input
                type="password" value={draft} onChange={(e) => setDraft(e.target.value)}
                placeholder="Paste your Gemini API key" autoComplete="off" spellCheck={false}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (draft.trim()) send("PUT", { key: draft }); } }}
              />
              <button type="button" className="btn primary" disabled={busy || !draft.trim()} onClick={() => send("PUT", { key: draft })}>
                {busy ? "Checking…" : "Save"}
              </button>
            </div>
          </>
        )}
        {error && <p className="key-err" role="alert">{error}</p>}
        <small className="key-fine">Stored encrypted and only used for your own rants. On Google&apos;s free tier, Google may use requests to improve its models.</small>
      </div>
    </div>
  );
}
