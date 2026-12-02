// Stupido Lite — client
const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem("sl:" + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem("sl:" + k, JSON.stringify(v)),
};

let todos = store.get("todos", []).map(normalize);
let history = []; // undo stack of previous lists
let fresh = new Set();
const seen = new Set(); // card ids already shown (for entrance animation)
let nav = store.get("nav", "all"); // "all" | "dated" | "done" | "cat:<name>"
let recorder = null, chunks = [], stream = null, audioCtx = null, raf = 0, startedAt = 0, timer = 0;
let busy = false;

function normalize(t) {
  return { due: "", subtasks: [], category: "General", status: "todo", createdAt: Date.now(), ...t };
}

// Each category gets the next unused color the first time it appears, and keeps it.
const PALETTE = ["#ff9a3c", "#5aa9ff", "#3fd99a", "#c084fc", "#ff6b9a", "#facc15", "#2dd4bf", "#a3e635", "#fb7185"];
const catColors = store.get("catColors", {});
function catColor(name) {
  if (!catColors[name]) {
    const used = new Set(Object.values(catColors));
    catColors[name] = PALETTE.find((c) => !used.has(c)) || PALETTE[Object.keys(catColors).length % PALETTE.length];
    store.set("catColors", catColors);
  }
  return catColors[name];
}

// ---------- settings ----------
$("vocab").value = store.get("vocab", "");
$("language").value = store.get("language", "auto");
setAppearance(store.get("appearance2", "dark"));

$("vocab").addEventListener("input", (e) => store.set("vocab", e.target.value));
$("language").addEventListener("change", (e) => store.set("language", e.target.value));
$("appearance").addEventListener("click", (e) => { const a = e.target.dataset.a; if (a) setAppearance(a); });
$("settingsBtn").onclick = () => $("settings").showModal();
$("clearDone").onclick = () => commit(todos.filter((t) => t.status !== "done"));

function setAppearance(a) {
  store.set("appearance2", a);
  const dark = a === "dark" || (a === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.appearance = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#0b0d12" : "#f6f4f0";
  document.querySelectorAll("#appearance button").forEach((b) => b.classList.toggle("on", b.dataset.a === a));
}

fetch("/api/health").then((r) => r.json()).then((h) => {
  $("engine").textContent = `Live STT: gemini-3.5-transcribe-live · fallback ${h.transcribe}${h.groq ? " + Groq" : ""} · brain ${h.brain}`;
  if (!h.gemini) setStatus("Add GEMINI_API_KEY to .env (free at aistudio.google.com/apikey), then restart.", true);
}).catch(() => {});

// ---------- state ----------
function save() { store.set("todos", todos); }

function commit(next) {
  history.push(todos);
  if (history.length > 30) history.shift();
  todos = next.map(normalize);
  save();
  render();
}

function undo() {
  if (!history.length) return;
  todos = history.pop();
  fresh.clear();
  save();
  render();
  $("heard").classList.add("hidden");
  flash("Undone.");
}
$("undoBtn").onclick = undo;
$("heardUndo").onclick = undo;

function setNav(key) { nav = key; store.set("nav", key); render(); }

// ---------- dates ----------
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function dueLabel(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const due = new Date(y, m - 1, d);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const days = Math.round((due - now) / 864e5);
  const pretty = due.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  if (days < 0) return { text: `Overdue · ${pretty}`, overdue: true };
  if (days === 0) return { text: "Today" };
  if (days === 1) return { text: "Tomorrow" };
  if (days < 7) return { text: due.toLocaleDateString(undefined, { weekday: "long" }) };
  return { text: pretty };
}
const CAL = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`;

// ---------- rendering ----------
const STATUS_NEXT = { todo: "doing", doing: "done", done: "todo" };
const ICONS = {
  all: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>`,
  dated: CAL.replace(/14/g, "18"),
  done: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>`,
};

function render() {
  const open = todos.filter((t) => t.status !== "done");
  const cats = [...new Set(open.map((t) => t.category))].sort();
  if (nav.startsWith("cat:") && !cats.includes(nav.slice(4))) nav = "all";

  // ---- nav (sidebar on desktop, scrolling pills on phone)
  const navEl = $("nav");
  navEl.innerHTML = "";
  const item = (key, name, count, { icon, color } = {}) => {
    const b = document.createElement("button");
    b.className = "nav-item" + (nav === key ? " on" : "");
    if (color) b.style.setProperty("--c", color);
    b.innerHTML = `${icon ? `<span class="nav-ico">${icon}</span>` : `<span class="nav-dot"></span>`}
      <span class="nav-name">${esc(name)}</span><span class="nav-count">${count || ""}</span>`;
    b.onclick = () => setNav(key);
    navEl.appendChild(b);
  };
  const label = (text) => { const p = document.createElement("p"); p.className = "nav-label"; p.textContent = text; navEl.appendChild(p); };
  item("all", "Everything", open.length, { icon: ICONS.all });
  item("dated", "Coming up", open.filter((t) => t.due).length, { icon: ICONS.dated });
  if (cats.length) label("Lists");
  cats.forEach((c) => item(`cat:${c}`, c, open.filter((t) => t.category === c).length, { color: catColor(c) }));
  label("Archive");
  item("done", "Completed", todos.length - open.length, { icon: ICONS.done });

  $("undoBtn").disabled = history.length === 0;

  // ---- header
  const now = new Date();
  $("dateLine").textContent = now.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  const overdue = open.filter((t) => t.due && t.due < todayISO()).length;
  const doing = open.filter((t) => t.status === "doing").length;
  const titles = { all: "Everything", dated: "Coming up", done: "Completed" };
  $("title").textContent = titles[nav] || nav.slice(4);
  $("subLine").textContent = [
    `${open.length} open`,
    doing && `${doing} in progress`,
    overdue && `${overdue} overdue`,
  ].filter(Boolean).join("  ·  ");

  // ---- items
  let items;
  if (nav === "done") items = todos.filter((t) => t.status === "done");
  else if (nav === "dated") items = open.filter((t) => t.due).sort((a, b) => a.due.localeCompare(b.due));
  else {
    items = nav.startsWith("cat:") ? open.filter((t) => t.category === nav.slice(4)) : open;
    const rank = { doing: 0, todo: 1 };
    const od = (x) => (x.due && x.due < todayISO() ? 0 : 1); // overdue first
    items = [...items].sort((a, b) => rank[a.status] - rank[b.status] || od(a) - od(b) || a.createdAt - b.createdAt);
  }

  const list = $("list");
  list.innerHTML = "";
  items.forEach((t, i) => list.appendChild(card(t, i)));

  const empty = items.length === 0;
  $("empty").classList.toggle("hidden", !empty);
  if (empty) {
    const copy = {
      done: ["Nothing finished yet.", "Tick something off and it lands here."],
      dated: ["No deadlines.", `Say things like "by Friday" or "tomorrow" and they'll show up here.`],
    }[nav] || (todos.length
      ? ["All clear.", "Nothing left here. Go touch grass — or talk to add more."]
      : ["Your head, emptied.", `Hit the ember button and talk like you would to a friend — pauses, "um"s and "no wait—" are all fine.`]);
    $("emptyTitle").textContent = copy[0];
    $("emptyText").textContent = copy[1];
  }
}

function card(t, i) {
  const el = document.createElement("article");
  const isNew = !seen.has(t.id);
  seen.add(t.id);
  el.className = "todo" + (fresh.has(t.id) ? " fresh" : "") + (isNew ? " enter" : "");
  el.dataset.status = t.status;
  el.style.setProperty("--c", catColor(t.category));
  el.title = t.category;
  if (isNew) el.style.animationDelay = `${Math.min(i, 10) * 25}ms`;

  const left = t.subtasks.filter((s) => !s.done).length;
  el.innerHTML = `
    <div class="row">
      <button class="check" title="To do → in progress → done" aria-label="Change status"></button>
      <span class="todo-text" contenteditable="true" spellcheck="true">${esc(t.text)}</span>
      ${t.subtasks.length ? `<span class="count">${left}/${t.subtasks.length}</span>` : ""}
      <button class="del" aria-label="Delete">×</button>
    </div>`;

  if (t.subtasks.length) {
    const ul = document.createElement("ul");
    ul.className = "subs";
    t.subtasks.forEach((s, si) => {
      const li = document.createElement("li");
      li.className = "sub" + (s.done ? " done" : "");
      li.innerHTML = `<button class="sub-check" aria-label="Toggle item"></button><span>${esc(s.text)}</span>`;
      li.querySelector("button").onclick = () => update(t.id, (x) => {
        const subtasks = x.subtasks.map((y, yi) => (yi === si ? { ...y, done: !y.done } : y));
        return { ...x, subtasks, status: subtasks.every((y) => y.done) ? "done" : x.status === "done" ? "todo" : x.status };
      });
      ul.appendChild(li);
    });
    el.appendChild(ul);
  }

  const meta = document.createElement("div");
  meta.className = "meta";
  if (t.status === "doing") meta.innerHTML += `<span class="state">In progress</span>`;
  if (t.due) {
    const d = dueLabel(t.due);
    meta.innerHTML += `<span class="when${d.overdue && t.status !== "done" ? " overdue" : ""}">${CAL}${esc(d.text)}</span>`;
  }
  el.appendChild(meta);

  el.querySelector(".check").onclick = () => update(t.id, (x) => ({ ...x, status: STATUS_NEXT[x.status] }));
  el.querySelector(".del").onclick = () => commit(todos.filter((x) => x.id !== t.id));
  const txt = el.querySelector(".todo-text");
  txt.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); txt.blur(); } };
  txt.onblur = () => {
    const v = txt.textContent.trim();
    if (v && v !== t.text) update(t.id, (x) => ({ ...x, text: v }));
    else if (!v) render();
  };
  return el;
}

function update(id, fn) { commit(todos.map((t) => (t.id === id ? fn(t) : t))); }

function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function setStatus(msg, err = false) {
  $("status").textContent = msg;
  $("status").classList.toggle("err", err);
}
function flash(msg) { setStatus(msg); setTimeout(() => { if ($("status").textContent === msg) setStatus(""); }, 1400); }

function showHeard(text, summary) {
  $("heard").classList.remove("hidden");
  $("heardText").textContent = text;
  $("summaryText").textContent = summary || "";
  $("heardUndo").classList.toggle("hidden", !summary);
}

// ---------- capsule: typing <-> live waveform ----------
const BAR_N = 28;
$("bars").innerHTML = "<i></i>".repeat(BAR_N);
const bars = [...$("bars").children];
const levels = new Array(BAR_N).fill(0);

function showWave(on) {
  $("wave").classList.toggle("hidden", !on);
  $("typeForm").classList.toggle("hidden", on);
  $("capsule").classList.toggle("recording", on);
  if (on) { $("waveText").textContent = "Listening…"; $("waveText").classList.remove("live"); $("timer").textContent = "0:00"; }
}
function setWaveText(text, provisional) {
  $("waveText").textContent = text || "Listening…";
  $("waveText").classList.toggle("live", !!provisional);
}

// ---------- recording ----------
// LIVE mode: mic -> 16 kHz PCM -> /live WebSocket (text appears while you talk).
// A MediaRecorder clip is recorded in parallel; if live fails, that clip goes through /api/process instead.
const MAX_MS = 9.5 * 60 * 1000; // Gemini Live sessions cap at 10 min
let live = null;

$("micBtn").onclick = () => (recorder?.state === "recording" ? stopRec() : startRec());
document.addEventListener("keydown", (e) => {
  const typing = e.target.closest?.("input, textarea, [contenteditable='true']");
  if (e.code === "Space" && !typing && !e.repeat && !$("settings").open) { e.preventDefault(); $("micBtn").click(); }
  if ((e.ctrlKey || e.metaKey) && e.key === "z" && !typing) { e.preventDefault(); undo(); }
});

function pickMime() {
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"])
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  return "";
}

async function startRec() {
  if (busy) return;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch {
    return setStatus("Microphone blocked. Allow mic access and try again.", true);
  }
  const mimeType = pickMime();
  recorder = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 64000 } : undefined);
  chunks = [];
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.start(1000);
  $("micBtn").classList.add("rec");
  $("micBtn").setAttribute("aria-label", "Stop recording");
  startedAt = Date.now();
  showWave(true);
  setStatus("Tap the ember button (or Space) when you're done");
  timer = setInterval(() => {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    $("timer").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    if (Date.now() - startedAt > MAX_MS) stopRec();
  }, 250);

  audioCtx = new AudioContext({ sampleRate: 16000 });
  const src = audioCtx.createMediaStreamSource(stream);
  meter(src);
  startLive(src).catch((e) => { console.warn("[live] unavailable:", e); if (live) live.ok = false; });
}

async function startLive(src) {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/live`);
  ws.binaryType = "arraybuffer";
  live = { ws, ok: true, final: "", interim: "", resolve: null, queue: [] };
  const L = live;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "start", vocabulary: $("vocab").value, language: $("language").value }));
    L.queue.splice(0).forEach((b) => ws.send(b));
  };
  ws.onmessage = (e) => {
    const ev = JSON.parse(e.data);
    if (ev.type === "interim") { L.interim = ev.text; paintLive(L); }
    else if (ev.type === "final") { L.final = ev.text; L.interim = ""; paintLive(L); }
    else if (ev.type === "draft") { showHeard(ev.draft, ""); setStatus("Got it — updating your list…"); }
    else if (ev.type === "done" || ev.type === "error") {
      if (ev.type === "error" && ev.fallback) L.ok = false;
      L.resolve?.(ev);
    }
  };
  ws.onclose = () => { if (L.resolve) L.resolve({ type: "error", error: "Live connection closed", fallback: true }); else L.ok = false; };

  await audioCtx.audioWorklet.addModule("/pcm-worklet.js");
  const node = new AudioWorkletNode(audioCtx, "pcm-worklet");
  L.node = node;
  node.port.onmessage = (e) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(e.data);
    else if (ws.readyState === WebSocket.CONNECTING) L.queue.push(e.data);
  };
  src.connect(node);
}

function paintLive(L) {
  const text = L.interim && !L.final.includes(L.interim) ? `${L.final} ${L.interim}`.trim() : L.final || L.interim;
  setWaveText(text, !!L.interim);
}

function meter(src) {
  const an = audioCtx.createAnalyser();
  an.fftSize = 512;
  src.connect(an);
  const buf = new Uint8Array(an.fftSize);
  let tick = 0;
  const loop = () => {
    an.getByteTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += ((v - 128) / 128) ** 2;
    const rms = Math.min(Math.sqrt(sum / buf.length) * 5, 1);
    if (++tick % 3 === 0) { levels.shift(); levels.push(rms); } // scroll the waveform
    bars.forEach((b, i) => { b.style.height = `${6 + levels[i] * 32 * (0.75 + 0.25 * Math.sin(i * 1.7 + tick / 6))}px`; });
    raf = requestAnimationFrame(loop);
  };
  loop();
}

async function stopRec() {
  clearInterval(timer);
  cancelAnimationFrame(raf);
  levels.fill(0);
  $("micBtn").classList.remove("rec");
  $("micBtn").setAttribute("aria-label", "Start recording");
  const recorded = new Promise((r) => (recorder.onstop = r));
  recorder.stop();
  live?.node?.port.postMessage("flush");
  stream.getTracks().forEach((t) => t.stop());
  setTimeout(() => audioCtx?.close(), 300);

  if (Date.now() - startedAt < 600) {
    live?.ws.close();
    showWave(false);
    return setStatus("That was quick — hold on a bit longer.");
  }

  busy = true;
  $("micBtn").classList.add("busy");
  const L = live;
  live = null;
  let result = null;
  if (L?.ok && L.ws.readyState === WebSocket.OPEN) {
    setStatus("Finishing up…");
    result = await new Promise((resolve) => {
      L.resolve = resolve;
      setTimeout(() => L.ws.send(JSON.stringify({ type: "stop", todos: todosForServer(), today: todayLine() })), 150);
      setTimeout(() => resolve({ type: "error", error: "Live timed out", fallback: true }), 20000);
    });
  }
  L?.ws.close();
  showWave(false);

  if (result?.type === "done") { applyResult(result); return done(); }
  if (result?.type === "error" && !result.fallback) {
    if (result.draft) $("typeInput").value = result.draft;
    setStatus(result.draft ? "AI is busy — I put what I heard in the box. Press Enter to retry." : result.error, true);
    return done();
  }
  console.warn("[live] falling back to file transcription", result);
  await recorded;
  const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
  done();
  if (blob.size < 2000) return setStatus("I didn't catch that — try again.", true);
  await process({ audio: await blobToBase64(blob), mimeType: blob.type });
}

function done() {
  busy = false;
  $("micBtn").classList.remove("busy");
}

function blobToBase64(blob) {
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1]);
    r.readAsDataURL(blob);
  });
}

const todosForServer = () => todos.map(({ id, text, category, status, due, subtasks }) => ({ id, text, category, status, due, subtasks }));
const todayLine = () => `${new Date().toDateString()} (${todayISO()})`;

// ---------- typing ----------
if (matchMedia("(max-width: 860px)").matches) $("typeInput").placeholder = "Talk or type…";
$("typeForm").onsubmit = (e) => {
  e.preventDefault();
  const text = $("typeInput").value.trim();
  if (!text || busy) return;
  $("typeInput").value = "";
  process({ text });
};

// ---------- file / text path ----------
async function process(payload) {
  busy = true;
  $("micBtn").classList.add("busy");
  setStatus(payload.audio ? "Transcribing…" : "Thinking…");
  try {
    const r = await fetch("/api/process", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, todos: todosForServer(), today: todayLine(), vocabulary: $("vocab").value, language: $("language").value }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Something went wrong");

    // Server streams NDJSON: {type:"draft"} as soon as speech is transcribed, then {type:"done"}.
    let data = null;
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (!data) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === "draft") { showHeard(ev.draft, ""); setStatus("Got it — updating your list…"); }
        else if (ev.type === "error") {
          if (ev.draft) $("typeInput").value = ev.draft;
          throw new Error(ev.draft ? "AI is busy — I put what I heard in the box. Press Enter to retry." : ev.error);
        } else if (ev.type === "done") data = ev;
      }
    }
    if (!data) throw new Error("Connection dropped — try again.");
    applyResult(data);
  } catch (e) {
    setStatus(e.message, true);
  } finally {
    done();
  }
}

function applyResult(data) {
  const before = new Map(todos.map((t) => [t.id, t]));
  fresh = new Set(data.todos.filter((t) => {
    const b = before.get(t.id);
    const sig = (x) => JSON.stringify([x.text, x.status, x.due || "", x.category, x.subtasks || []]);
    return !b || sig(b) !== sig(t);
  }).map((t) => t.id));
  if (nav === "done") nav = "all";
  commit(data.todos);
  showHeard(data.transcript || "", data.summary || "");
  console.info("[stupido-lite] pipeline:", data.trace);
  setStatus("");
  setTimeout(() => { fresh.clear(); document.querySelectorAll(".todo.fresh").forEach((n) => n.classList.remove("fresh")); }, 2500);
}

render();
