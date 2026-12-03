"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import TodoCard from "./TodoCard";
import SettingsDialog from "./SettingsDialog";
import Toasts, { useToasts } from "./Toasts";
import { BAR_N, useVoice } from "./useVoice";
import { STATUS_NEXT, forServer, normalize, postProcess, store, todayISO, todayLine } from "@/lib/client";
import { DEFAULT_THEME, nextTheme, paint, themeName } from "@/lib/themes";
import { merge, same, stamp } from "@/lib/sync.mjs";

const PULL_EVERY = 15_000; // check for changes from other devices while the page is on screen

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Up late?" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export const initials = (name = "") => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";

const BUSY_MSG = "AI is busy — I put what I heard in the box. Press Enter to retry.";
const TRY = ["Call mom tomorrow evening", "Buy milk, eggs and bread", "Finish the report by Friday, I already started it"];

/** user: {name, email} when signed in (list is saved to the database), null in local mode. */
export default function BlurtApp({ user }) {
  const cloud = !!user;
  const [loaded, setLoaded] = useState(false);
  const [todos, setTodos] = useState([]);
  const historyRef = useRef([]); // undo stack of previous lists
  const [canUndo, setCanUndo] = useState(false);
  const [fresh, setFresh] = useState(() => new Set());
  const [filter, setFilter] = useState("All");
  const [view, setView] = useState("open"); // open | done | dated
  const [query, setQuery] = useState("");
  const [status, setStatusState] = useState({ msg: "", err: false });
  const [heard, setHeard] = useState(null); // { text, summary }
  const [typeOpen, setTypeOpen] = useState(false);
  const [typeText, setTypeText] = useState("");
  const typeTextRef = useRef("");
  typeTextRef.current = typeText;
  const [busy, setBusy] = useState(false);
  const [vocab, setVocab] = useState("");
  const [language, setLanguage] = useState("auto");
  const [appearance, setAppearance] = useState("light");
  const [theme, setTheme] = useState(DEFAULT_THEME);
  const [engine, setEngine] = useState("");
  const [sync, setSync] = useState("ok"); // ok | saving | off

  const todosRef = useRef(todos);
  todosRef.current = todos;
  const settingsRef = useRef(null);
  const [settingsTick, setSettingsTick] = useState(0);
  const openSettings = () => { setSettingsTick((n) => n + 1); settingsRef.current?.showModal(); };
  const barsRef = useRef(null);
  const typeInputRef = useRef(null);
  const searchRef = useRef(null);
  const { toasts, toast } = useToasts();

  const setStatus = useCallback((msg, err = false) => setStatusState({ msg, err }), []);

  // ---------- persist (browser cache always, account when signed in) ----------
  // Tombstones for deleted tasks ({id: time}), so deletes reach other devices (lib/sync.mjs).
  const deletedRef = useRef({});
  const setDeleted = (d) => { deletedRef.current = d; store.set("deleted", d); };
  // The list exactly as it came from the account: showing it shouldn't trigger a save.
  const remoteRef = useRef(null);
  const adoptRemote = useCallback((list) => {
    remoteRef.current = list;
    todosRef.current = list;
    historyRef.current = []; // undoing past a change from another device could delete it
    setCanUndo(false);
    setTodos(list);
  }, []);
  // Bring in the account's copy: keep every task from both sides, newest version of each.
  const catchUp = useCallback((space) => {
    const m = merge(todosRef.current, (space.todos || []).map(normalize), deletedRef.current, space.deleted);
    setDeleted(m.deleted);
    if (!same(m.list, todosRef.current)) adoptRemote(m.list);
    return m.list;
  }, [adoptRemote]);

  const pending = useRef({});
  const saveTimer = useRef(0);
  const saving = useRef(0); // saves queued or in flight; don't pull over them
  const queueSave = useCallback((part) => {
    if (!cloud) return;
    Object.assign(pending.current, part);
    if (part.todos) store.set("unsaved", true);
    setSync("saving");
    if (!saveTimer.current) saving.current++;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      saveTimer.current = 0;
      const body = pending.current;
      pending.current = {};
      if (body.todos) body.deleted = deletedRef.current;
      try {
        const r = await fetch("/api/space", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        if (r.status === 401) { window.location.href = "/login"; return; }
        if (!r.ok) throw new Error(`save failed (${r.status})`);
        const saved = await r.json().catch(() => ({}));
        if (body.todos && saved.todos) catchUp(saved);
        if (!pending.current.todos) store.set("unsaved", false);
        setSync("ok");
      } catch {
        // Keep what didn't save; it goes out with the next change.
        pending.current = { ...body, ...pending.current };
        setSync("off");
      } finally {
        saving.current--;
      }
    }, 700);
  }, [cloud, catchUp]);

  // ---------- load ----------
  useEffect(() => {
    // This device's copy belongs to whoever was signed in last; never mix it into another account.
    const mine = !cloud || store.get("owner", null) === user.email;
    const local = {
      todos: mine ? store.get("todos", []).map(normalize) : [],
      vocab: store.get("vocab", ""),
      language: store.get("language", "auto"),
      appearance: store.get("appearance", "light"),
      theme: store.get("theme", DEFAULT_THEME),
    };
    deletedRef.current = mine ? store.get("deleted", {}) : {};
    const use = (s) => {
      setTodos(s.todos);
      setVocab(s.vocab);
      setLanguage(s.language);
      setAppearance(s.appearance);
      setTheme(s.theme);
      paint(s.theme, s.appearance);
      setLoaded(true);
    };

    if (!cloud) use(local);
    else {
      const owner = store.get("owner", null);
      const unsaved = store.get("unsaved", false) && (mine || owner === null);
      fetch("/api/space", { cache: "no-store" })
        .then((r) => {
          if (r.status === 401) { window.location.href = "/login"; throw new Error("signed out"); }
          if (!r.ok) throw new Error("load failed");
          return r.json();
        })
        .then((space) => {
          const s = space.settings || {};
          store.set("owner", user.email);
          const firstTime = space.todos == null;
          const server = (space.todos || []).map(normalize);
          // Changes made here that never reached the account get merged in, not dropped.
          const mineToo = firstTime || unsaved ? store.get("todos", []).map(normalize) : [];
          const m = merge(mineToo, server, deletedRef.current, space.deleted);
          setDeleted(m.deleted);
          if (same(m.list, server)) remoteRef.current = m.list;
          use({
            todos: m.list,
            vocab: s.vocab ?? local.vocab,
            language: s.language ?? local.language,
            appearance: s.appearance ?? local.appearance,
            theme: s.theme ?? local.theme,
          });
          if (firstTime && mineToo.length) toast(`Moved ${mineToo.length} task${mineToo.length > 1 ? "s" : ""} into your account`);
        })
        .catch((e) => {
          if (e.message === "signed out") return;
          setSync("off");
          use(local);
          toast("Couldn't reach your account. Working offline for now.");
        });
    }

    fetch("/api/health").then((r) => r.json()).then((h) => {
      setEngine(`Live STT: gemini-3.5-transcribe-live · fallback ${h.transcribe}${h.groq ? " + Groq" : ""} · brain ${h.brain}`);
      if (!h.gemini) setStatus("Add GEMINI_API_KEY to .env (free at aistudio.google.com/apikey), then restart.", true);
    }).catch(() => {});
  }, [cloud, user?.email, setStatus, toast]);

  useEffect(() => {
    if (!loaded) return;
    store.set("todos", todos);
    if (todos === remoteRef.current) return; // just came from the account
    queueSave({ todos });
  }, [loaded, todos, queueSave]);

  // Pick up changes from other devices: when this page comes back on screen, and every few seconds while it's open.
  useEffect(() => {
    if (!cloud || !loaded) return;
    let busy = false;
    const pull = async () => {
      if (busy || saving.current || document.visibilityState !== "visible") return;
      busy = true;
      try {
        const r = await fetch("/api/space", { cache: "no-store" });
        if (!r.ok) return;
        const space = await r.json();
        if (space.todos == null || saving.current) return; // a local change started meanwhile; it'll merge on save
        const list = catchUp(space);
        if (!same(list, space.todos.map(normalize))) queueSave({ todos: list }); // this device had something the account didn't
      } catch {
        // offline; try again next time
      } finally {
        busy = false;
      }
    };
    const onShow = () => { if (document.visibilityState === "visible") pull(); };
    const timer = setInterval(pull, PULL_EVERY);
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", pull);
    window.addEventListener("online", pull);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", pull);
      window.removeEventListener("online", pull);
    };
  }, [cloud, loaded, catchUp, queueSave]);

  useEffect(() => {
    if (!loaded) return;
    store.set("vocab", vocab);
    store.set("language", language);
    store.set("appearance", appearance);
    store.set("theme", theme);
    queueSave({ settings: { vocab, language, appearance, theme } });
  }, [loaded, vocab, language, appearance, theme, queueSave]);

  const changeTheme = (id, e) => { setTheme(id); paint(id, appearance, e); };
  const changeAppearance = (a, e) => { setAppearance(a); paint(theme, a, e); };
  const cycleTheme = (e) => {
    const id = nextTheme(theme);
    changeTheme(id, e);
    toast(`Theme: ${themeName(id)}`);
  };

  // ---------- state changes ----------
  // Apply a change that took the list from `base` to `next`. base is usually the current list; for an
  // AI result it's the list the AI saw, so tasks that arrived from another device meanwhile survive.
  const apply = useCallback((next, base = todosRef.current) => {
    const s = stamp(base, next.map(normalize), deletedRef.current);
    const m = merge(s.list, todosRef.current, s.deleted);
    setDeleted(m.deleted);
    todosRef.current = m.list;
    setTodos(m.list);
  }, []);

  const commit = useCallback((next, base) => {
    historyRef.current = [...historyRef.current.slice(-29), todosRef.current];
    setCanUndo(true);
    apply(next, base);
  }, [apply]);

  const update = (id, fn) => commit(todosRef.current.map((t) => (t.id === id ? fn(t) : t)));

  const undo = useCallback(() => {
    const h = historyRef.current;
    if (!h.length) return;
    const prev = h[h.length - 1];
    historyRef.current = h.slice(0, -1);
    setCanUndo(h.length > 1);
    apply(prev);
    setFresh(new Set());
    toast("Undone");
  }, [toast, apply]);

  const remove = (t) => {
    commit(todosRef.current.filter((x) => x.id !== t.id));
    toast(`Deleted “${t.text.length > 28 ? t.text.slice(0, 27) + "…" : t.text}”`, { label: "Undo", run: undo });
  };

  const clearDone = () => {
    const n = todosRef.current.filter((t) => t.status === "done").length;
    if (!n) return toast("Nothing completed to clear");
    commit(todosRef.current.filter((t) => t.status !== "done"));
    toast(`Cleared ${n} completed`, { label: "Undo", run: undo });
  };

  const openTypeWith = (text) => { setTypeOpen(true); setTypeText(text); };

  const applyResult = (data) => {
    const before = new Map(todosRef.current.map((t) => [t.id, t]));
    const sig = (x) => JSON.stringify([x.text, x.status, x.due || "", x.category, x.subtasks || []]);
    setFresh(new Set(data.todos.filter((t) => !before.has(t.id) || sig(before.get(t.id)) !== sig(t)).map((t) => t.id)));
    setView("open");
    setQuery("");
    commit(data.todos, sentRef.current);
    setHeard({ text: data.transcript || "", summary: data.summary || "" });
    console.info("[blurt] pipeline:", data.trace);
    setStatus("");
    if (!typeTextRef.current) setTypeOpen(false);
    setTimeout(() => setFresh(new Set()), 2800);
  };

  const onDraft = (text) => { setHeard({ text, summary: "" }); setStatus("Got it — updating your list…"); };

  const sentRef = useRef([]); // the list the AI is working from
  const context = () => {
    sentRef.current = todosRef.current;
    return { vocabulary: vocab, language, todos: forServer(todosRef.current), today: todayLine() };
  };

  const fail = (draft, error) => {
    if (draft) openTypeWith(draft);
    // Out of free rants (or no key at all): point them at Settings, where they can add their own key.
    if (cloud && /^Daily free limit|Add your free Gemini key/.test(error || "")) {
      setStatus(error, true);
      return toast("Add your own free Gemini key for no limit", { label: "Add key", run: openSettings });
    }
    setStatus(draft ? BUSY_MSG : error, true);
  };

  const process = async (payload) => {
    setBusy(true);
    setStatus(payload.audio ? "Transcribing…" : "Thinking…");
    try {
      applyResult(await postProcess({ ...payload, ...context() }, { onDraft }));
    } catch (e) {
      fail(e.draft || "", e.message);
    } finally {
      setBusy(false);
    }
  };

  const voice = useVoice(barsRef, {
    context,
    setStatus,
    onDraft,
    onDone: applyResult,
    onFail: (draft, error) => fail(draft, error),
    onAudio: process,
  });
  const recording = voice.phase === "recording";
  const working = busy || voice.phase === "finishing";

  const toggleMic = () => {
    if (recording) voice.stop();
    else if (!working) voice.start();
  };

  // ---------- keyboard ----------
  const keys = useRef({});
  keys.current = { toggleMic, undo, typeOpen, cycleTheme };
  useEffect(() => {
    const onKey = (e) => {
      const k = keys.current;
      const free = e.target === document.body && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (e.code === "Space" && free && !e.repeat) { e.preventDefault(); k.toggleMic(); }
      else if (e.key === "/" && free) { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key.toLowerCase() === "t" && free) k.cycleTheme();
      else if (e.key.toLowerCase() === "n" && free) { e.preventDefault(); setTypeOpen(true); }
      else if (e.key === "Escape" && k.typeOpen) setTypeOpen(false);
      else if ((e.ctrlKey || e.metaKey) && e.key === "z" && e.target === document.body) { e.preventDefault(); k.undo(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => { if (typeOpen) typeInputRef.current?.focus(); }, [typeOpen]);

  // ---------- derived ----------
  const catCounts = useMemo(() => {
    const m = new Map();
    for (const t of todos) if (t.status !== "done") m.set(t.category, (m.get(t.category) || 0) + 1);
    return m;
  }, [todos]);
  const cats = [...catCounts.keys()];
  const activeFilter = filter !== "All" && !catCounts.has(filter) ? "All" : filter;
  const doneN = todos.filter((t) => t.status === "done").length;
  const datedN = todos.filter((t) => t.status !== "done" && t.due).length;
  const openN = todos.length - doneN;
  const doingN = todos.filter((t) => t.status === "doing").length;
  const pct = todos.length ? Math.round((doneN / todos.length) * 100) : 0;

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = todos.filter((t) => activeFilter === "All" || t.category === activeFilter);
    if (q) list = list.filter((t) => t.text.toLowerCase().includes(q) || t.category.toLowerCase().includes(q) || t.subtasks.some((s) => s.text.toLowerCase().includes(q)));
    if (view === "done") return list.filter((t) => t.status === "done");
    if (view === "dated") return list.filter((t) => t.status !== "done" && t.due).sort((a, b) => a.due.localeCompare(b.due));
    const rank = { doing: 0, todo: 1 };
    const today = todayISO();
    const od = (x) => (x.due && x.due < today ? 0 : 1); // overdue first
    return list.filter((t) => t.status !== "done")
      .sort((a, b) => rank[a.status] - rank[b.status] || od(a) - od(b) || a.createdAt - b.createdAt);
  }, [todos, activeFilter, view, query]);

  const emptyTitle = query ? "No matches" : view === "done" ? "Nothing done yet" : view === "dated" ? "No dates yet" : todos.length ? "All clear!" : "What's on your plate?";
  const R = 24, C = 2 * Math.PI * R;

  return (
    <>
      <main className="app">
        <header className="top">
          {loaded && (
            <div className="hello">
              <p className="hello-date">{new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</p>
              <h1 className="hello-title">{greeting()}{user?.name ? `, ${user.name.split(" ")[0]}` : ""}</h1>
            </div>
          )}

          <div className="side-extra">
            <div className="progress">
              <div className="ring">
                <svg width="58" height="58" viewBox="0 0 58 58">
                  <circle className="track" cx="29" cy="29" r={R} />
                  <circle className="bar" cx="29" cy="29" r={R} strokeDasharray={C} strokeDashoffset={C * (1 - pct / 100)} />
                </svg>
                <b>{pct}%</b>
              </div>
              <div className="progress-text">
                <b>{doneN} of {todos.length} done</b>
                <small>{openN ? `${openN} open` : "Nothing open"}{doingN ? ` · ${doingN} in progress` : ""}{datedN ? ` · ${datedN} dated` : ""}</small>
              </div>
            </div>
            <label className="search">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
              <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tasks" onKeyDown={(e) => { if (e.key === "Escape") { setQuery(""); e.currentTarget.blur(); } }} />
              {!query && <kbd>/</kbd>}
            </label>
          </div>

          <nav className="chips" aria-label="Categories">
            {["All", ...cats].map((c) => (
              <button key={c} className={`chip${c === activeFilter ? " on" : ""}`} onClick={() => setFilter(c)}>
                {c}
                <span className="chip-n">{c === "All" ? openN : catCounts.get(c)}</span>
              </button>
            ))}
          </nav>
          <div className="top-actions">
            <button className="round undo" aria-label="Undo last change" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
            </button>
            <button className="round theme-dot" aria-label={`Theme: ${themeName(theme)}. Click for the next one`} title={`Theme: ${themeName(theme)} (T)`} onClick={cycleTheme}>
              <i />
            </button>
            <button className="round ghost" aria-label="Settings" title="Settings" onClick={openSettings}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" /></svg>
            </button>
          </div>

          <div className="side-extra">
            {user && (
              <button className="me" onClick={openSettings} title="Account and settings">
                <span className="avatar">{initials(user.name)}</span>
                <span className="who"><b>{user.name}</b>
                  {/* Sync status only appears while saving or when offline; when all is saved there's nothing to show. */}
                  {sync !== "ok" && <span className={`sync ${sync}`}>{sync === "saving" ? "Saving…" : "Offline"}</span>}
                </span>
              </button>
            )}
            <div className="keys">
              <span><kbd>Space</kbd> talk</span><span><kbd>N</kbd> type</span><span><kbd>/</kbd> search</span><span><kbd>T</kbd> theme</span>
            </div>
          </div>
        </header>

        {heard && (
          <section className="heard">
            <div className="heard-body">
              <p className="heard-text">{heard.text}</p>
              <p className="heard-summary">{heard.summary}</p>
            </div>
            <button className="heard-x" aria-label="Dismiss" onClick={() => setHeard(null)}>×</button>
          </section>
        )}

        <section className="panel">
          <div className="grabber" />
          <div className="list">
            {view !== "open" && <p className="section-label">{view === "done" ? "Completed" : "With a date"}</p>}
            {!loaded && [0, 1, 2].map((i) => <div key={i} className="skel" />)}
            {items.map((t, i) => (
              <TodoCard
                key={t.id}
                todo={t}
                index={i}
                fresh={fresh.has(t.id)}
                animateDone={view === "open"}
                onCycle={() => update(t.id, (x) => ({ ...x, status: STATUS_NEXT[x.status] }))}
                onDelete={() => remove(t)}
                onEdit={(text) => update(t.id, (x) => ({ ...x, text }))}
                onToggleSub={(si) => update(t.id, (x) => {
                  const subtasks = x.subtasks.map((y, yi) => (yi === si ? { ...y, done: !y.done } : y));
                  return { ...x, subtasks, status: subtasks.every((y) => y.done) ? "done" : x.status === "done" ? "todo" : x.status };
                })}
              />
            ))}
          </div>
          {loaded && items.length === 0 && (
            <div className="empty">
              <div className="empty-blob"><span /></div>
              <h1>{emptyTitle}</h1>
              {query && <p>Nothing matches “{query}”.</p>}
              {!query && view === "open" && !todos.length && (
                <>
                  <p>Hit the big button and just rant.<br />Ums, pauses, &quot;no wait—&quot; — all fine.</p>
                  <div className="try">
                    {TRY.map((t) => <button key={t} onClick={() => openTypeWith(t)}>“{t}”</button>)}
                  </div>
                </>
              )}
              {!query && view === "dated" && <p>Say things like &quot;by Friday&quot; and they&apos;ll show up here.</p>}
            </div>
          )}
        </section>
      </main>

      <Toasts toasts={toasts} />

      <footer className="dock">
        <div className={`status${status.err ? " err" : ""}`}>{status.msg}</div>

        <div className={`wave${recording || voice.phase === "finishing" ? "" : " hidden"}`}>
          <p className={`wave-text${voice.wave.live ? " live" : ""}${voice.wave.text ? "" : " idle"}`}>{voice.wave.text || "Listening…"}</p>
          <div className="bars" ref={barsRef}>
            {Array.from({ length: BAR_N }, (_, i) => <i key={i} />)}
          </div>
        </div>

        {typeOpen && (
          <form
            className="type-sheet"
            onSubmit={(e) => {
              e.preventDefault();
              const text = typeText.trim();
              if (!text || working) return;
              setTypeText("");
              process({ text });
            }}
          >
            <input
              ref={typeInputRef}
              value={typeText}
              onChange={(e) => setTypeText(e.target.value)}
              placeholder="Type it. You do you."
              autoComplete="off"
              enterKeyHint="send"
            />
            <button className="send" aria-label="Send">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
            </button>
          </form>
        )}

        <div className="dock-row">
          <button className="side" aria-pressed={view === "done"} title="Show completed" onClick={() => setView((v) => (v === "done" ? "open" : "done"))}>
            <span className="side-count">{doneN}</span>
            <span className="side-label">done</span>
          </button>
          <div className="pill">
            <button className={`plus${typeOpen ? " on" : ""}`} aria-label={typeOpen ? "Close the type box" : "Type a task"} title="Type (N)" onClick={() => setTypeOpen((o) => !o)}>
              <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
            </button>
            <button
              className={`mic${recording ? " rec" : ""}${working ? " busy" : ""}`}
              aria-label={recording ? "Stop recording" : "Start recording"}
              title="Talk (Space)"
              onClick={toggleMic}
            >
              <span className="mic-core" />
            </button>
          </div>
          <button className="side" aria-pressed={view === "dated"} title="Show tasks with due dates" onClick={() => setView((v) => (v === "dated" ? "open" : "dated"))}>
            <span className="side-count">{datedN}</span>
            <span className="side-label">dated</span>
          </button>
        </div>
      </footer>

      <SettingsDialog
        ref={settingsRef}
        user={user}
        openTick={settingsTick}
        vocab={vocab}
        setVocab={setVocab}
        language={language}
        setLanguage={setLanguage}
        appearance={appearance}
        setAppearance={changeAppearance}
        theme={theme}
        setTheme={changeTheme}
        onClearDone={clearDone}
        engine={engine}
      />
    </>
  );
}
