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
let filter = "All";
let view = "open"; // open | done | dated
let recorder = null, chunks = [], stream = null, audioCtx = null, raf = 0, startedAt = 0, timer = 0;
let busy = false;

function normalize(t) {
  return { due: "", subtasks: [], category: "General", status: "todo", createdAt: Date.now(), ...t };
}

// ---------- settings ----------
$("vocab").value = store.get("vocab", "");
$("language").value = store.get("language", "auto");
setAppearance(store.get("appearance", "light"));

$("vocab").addEventListener("input", (e) => store.set("vocab", e.target.value));
$("language").addEventListener("change", (e) => store.set("language", e.target.value));
$("appearance").addEventListener("click", (e) => { const a = e.target.dataset.a; if (a) setAppearance(a); });
$("settingsBtn").onclick = () => $("settings").showModal();
$("clearDone").onclick = () => commit(todos.filter((t) => t.status !== "done"));

function setAppearance(a) {
  store.set("appearance", a);
  const dark = a === "dark" || (a === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.appearance = dark ? "dark" : "light";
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

$("undoBtn").onclick = () => {
  if (!history.length) return;
  todos = history.pop();
  fresh.clear();
  save();
  render();
  setStatus("Undone.");
  setTimeout(() => setStatus(""), 1200);
};

$("doneBtn").onclick = () => { view = view === "done" ? "open" : "done"; render(); };
$("upcomingBtn").onclick = () => { view = view === "dated" ? "open" : "dated"; render(); };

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

// ---------- rendering ----------
const STATUS_NEXT = { todo: "doing", doing: "done", done: "todo" };

function render() {
  // chips
  const cats = [...new Set(todos.filter((t) => t.status !== "done").map((t) => t.category))];
  if (filter !== "All" && !cats.includes(filter)) filter = "All";
  $("chips").innerHTML = "";
  for (const c of ["All", ...cats]) {
    const b = document.createElement("button");
    b.className = "chip" + (c === filter ? " on" : "");
    b.textContent = c;
    b.onclick = () => { filter = c; render(); };
    $("chips").appendChild(b);
  }

  // counts + view toggles
  const doneN = todos.filter((t) => t.status === "done").length;
  const datedN = todos.filter((t) => t.status !== "done" && t.due).length;
  $("doneCount").textContent = doneN;
  $("dueCount").textContent = datedN;
  $("doneBtn").setAttribute("aria-pressed", view === "done");
  $("upcomingBtn").setAttribute("aria-pressed", view === "dated");
  $("undoBtn").disabled = history.length === 0;

  // items
  let items = todos.filter((t) => filter === "All" || t.category === filter);
  if (view === "done") items = items.filter((t) => t.status === "done");
  else if (view === "dated") items = items.filter((t) => t.status !== "done" && t.due).sort((a, b) => a.due.localeCompare(b.due));
  else {
    const rank = { doing: 0, todo: 1 };
    items = items.filter((t) => t.status !== "done").sort((a, b) => {
      const od = (x) => (x.due && x.due < todayISO() ? 0 : 1); // overdue first
      return rank[a.status] - rank[b.status] || od(a) - od(b) || a.createdAt - b.createdAt;
    });
  }

  const list = $("list");
  list.innerHTML = "";
  if (view !== "open") {
    const l = document.createElement("p");
    l.className = "section-label";
    l.textContent = view === "done" ? "Completed" : "With a date";
    list.appendChild(l);
  }
  items.forEach((t, i) => list.appendChild(card(t, i)));

  const empty = items.length === 0;
  $("empty").classList.toggle("hidden", !empty);
  if (empty) {
    $("empty").querySelector("h1").textContent = view === "done" ? "Nothing done yet" : view === "dated" ? "No dates yet" : todos.length ? "All clear!" : "What's on your plate?";
    $("empty").querySelector("p").innerHTML = view === "open" && !todos.length
      ? `Hit the red button and just rant.<br/>Ums, pauses, "no wait—" — all fine.`
      : view === "dated" ? `Say things like "by Friday" and they'll show up here.` : "";
  }
}

function card(t, i) {
  const el = document.createElement("article");
  // Only animate cards the user hasn't seen yet, so taps don't make the whole list flicker.
  const isNew = !seen.has(t.id);
  seen.add(t.id);
  el.className = "todo" + (fresh.has(t.id) ? " fresh" : "") + (isNew ? " enter" : "");
  el.dataset.status = t.status;
  if (isNew) el.style.animationDelay = `${Math.min(i, 8) * 25}ms`;

  const open = t.subtasks.filter((s) => !s.done).length;
  el.innerHTML = `
    <div class="row">
      <button class="check" title="todo → doing → done" aria-label="Change status"></button>
      <span class="todo-text" contenteditable="true" spellcheck="true">${esc(t.text)}</span>
      ${t.subtasks.length ? `<span class="count">${open}</span>` : ""}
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
  if (t.status === "doing") meta.innerHTML += `<span class="tag doing">In progress</span>`;
  if (t.due) { const d = dueLabel(t.due); meta.innerHTML += `<span class="tag${d.overdue && t.status !== "done" ? " overdue" : ""}">${esc(d.text)}</span>`; }
  if (filter === "All") meta.innerHTML += `<span class="tag">${esc(t.category)}</span>`;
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

function showHeard(text, summary) {
  $("heard").classList.remove("hidden");
  $("heardText").textContent = text;
  $("summaryText").textContent = summary || "";
}

// ---------- waveform panel ----------
const BAR_N = 36;
$("bars").innerHTML = "<i></i>".repeat(BAR_N);
const bars = [...$("bars").children];
const levels = new Array(BAR_N).fill(0);

function showWave(on) {
  $("wave").classList.toggle("hidden", !on);
  if (on) { $("waveText").textContent = "Listening…"; $("waveText").classList.remove("live"); }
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
$("plusBtn").onclick = () => {
  const open = $("typeForm").classList.toggle("hidden") === false;
  $("plusBtn").classList.toggle("on", open);
  if (open) $("typeInput").focus();
};
document.addEventListener("keydown", (e) => {
  if (e.code === "Space" && e.target === document.body && !e.repeat) { e.preventDefault(); $("micBtn").click(); }
  if (e.key === "Escape" && !$("typeForm").classList.contains("hidden")) $("plusBtn").click();
  if ((e.ctrlKey || e.metaKey) && e.key === "z" && e.target === document.body) { e.preventDefault(); $("undoBtn").click(); }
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
  timer = setInterval(() => {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    setStatus(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · tap the red button when you're done`);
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
    bars.forEach((b, i) => { b.style.height = `${10 + levels[i] * 42 * (0.75 + 0.25 * Math.sin(i * 1.7 + tick / 6))}px`; });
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
    if (result.draft) openTypeWith(result.draft);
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

function openTypeWith(text) {
  $("typeForm").classList.remove("hidden");
  $("plusBtn").classList.add("on");
  $("typeInput").value = text;
}

// ---------- typing ----------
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
          if (ev.draft) openTypeWith(ev.draft);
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
  view = "open";
  commit(data.todos);
  showHeard(data.transcript || "", data.summary || "");
  console.info("[stupido-lite] pipeline:", data.trace);
  setStatus("");
  if (!$("typeForm").classList.contains("hidden") && !$("typeInput").value) $("plusBtn").click();
  setTimeout(() => { fresh.clear(); document.querySelectorAll(".todo.fresh").forEach((n) => n.classList.remove("fresh")); }, 2500);
}

render();
