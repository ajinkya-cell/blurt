// Browser-side helpers: storage, dates and the /api/process stream reader.
const PREFIX = "sl:";

export const store = {
  get(k, d) {
    try { return JSON.parse(localStorage.getItem(PREFIX + k)) ?? d; } catch { return d; }
  },
  set(k, v) { localStorage.setItem(PREFIX + k, JSON.stringify(v)); },
};

export function normalize(t) {
  return { due: "", subtasks: [], category: "General", status: "todo", createdAt: Date.now(), ...t };
}

export const STATUS_NEXT = { todo: "doing", doing: "done", done: "todo" };

export function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const todayLine = () => `${new Date().toDateString()} (${todayISO()})`;

export function dueLabel(iso) {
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

export const forServer = (todos) =>
  todos.map(({ id, text, category, status, due, subtasks }) => ({ id, text, category, status, due, subtasks }));

export function blobToBase64(blob) {
  return new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(",")[1]);
    r.readAsDataURL(blob);
  });
}

// POST to /api/process and read the NDJSON stream. Resolves with the "done" event.
// Throws an Error; if the AI was busy, err.draft holds what was heard so it isn't lost.
export async function postProcess(body, { onDraft } = {}) {
  const r = await fetch("/api/process", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Something went wrong");

  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.type === "draft") onDraft?.(ev.draft);
      else if (ev.type === "error") throw Object.assign(new Error(ev.error), { draft: ev.draft });
      else if (ev.type === "done") { reader.cancel().catch(() => {}); return ev; }
    }
  }
  throw new Error("Connection dropped — try again.");
}
