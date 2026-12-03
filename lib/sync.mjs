// Keeping one to-do list in step across devices.
// Every task carries updatedAt. Deleting a task leaves a tombstone ({id: time}) so the delete
// reaches other devices too. Two copies of the list are merged task by task (newest version wins),
// so a device that hasn't seen a task yet can never wipe it just by saving its own list.

const TOMBSTONE_DAYS = 30;

const sig = (t) => JSON.stringify([t.text, t.status, t.due || "", t.category, t.subtasks || []]);
const stampOf = (t) => t.updatedAt || t.createdAt || 0;

/**
 * A local change took the list from `base` to `next`: stamp the tasks that are new or changed,
 * and leave tombstones for the ones that were removed. Returns { list, deleted }.
 */
export function stamp(base, next, deleted = {}, now = Date.now()) {
  const before = new Map(base.map((t) => [t.id, t]));
  const kept = new Set(next.map((t) => t.id));
  const tomb = { ...deleted };
  // max(...) so a delete or edit still wins over a copy stamped by a device whose clock runs ahead.
  for (const t of base) if (!kept.has(t.id)) tomb[t.id] = Math.max(now, stampOf(t) + 1);
  const list = next.map((t) => {
    const old = before.get(t.id);
    if (old && sig(old) === sig(t)) return old;
    delete tomb[t.id]; // brought back (undo) or newly added
    return { ...t, createdAt: old?.createdAt ?? t.createdAt, updatedAt: Math.max(now, old ? stampOf(old) + 1 : 0) };
  });
  return { list, deleted: tomb };
}

/**
 * Merge two copies of the list. Keeps every task either side has, the newest version of each,
 * minus the ones deleted after their last change. Order follows `a`, then tasks only `b` has.
 */
export function merge(a, b, ...tombs) {
  const cutoff = Date.now() - TOMBSTONE_DAYS * 864e5;
  const deleted = {};
  for (const set of tombs) {
    for (const [id, at] of Object.entries(set || {})) {
      if (typeof at === "number" && at > cutoff && !(deleted[id] >= at)) deleted[id] = at;
    }
  }
  const byId = new Map();
  for (const t of [...a, ...b]) {
    if (!t || typeof t.id !== "string") continue;
    const have = byId.get(t.id);
    if (!have || stampOf(t) > stampOf(have)) byId.set(t.id, t);
  }
  const list = [...byId.values()].filter((t) => !(deleted[t.id] >= stampOf(t)));
  return { list, deleted };
}

/** Same tasks in the same versions (order doesn't matter). */
export function same(a, b) {
  if (a.length !== b.length) return false;
  const key = (t) => `${stampOf(t)}|${sig(t)}`;
  const m = new Map(a.map((t) => [t.id, key(t)]));
  return b.every((t) => m.get(t.id) === key(t));
}
