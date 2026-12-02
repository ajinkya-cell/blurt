"use client";
import { useCallback, useRef, useState } from "react";

/** toast("Saved") or toast("Deleted", { label: "Undo", run: fn }). Each one fades after a few seconds. */
export function useToasts() {
  const [toasts, setToasts] = useState([]);
  const id = useRef(0);

  const dismiss = useCallback((tid) => {
    setToasts((ts) => ts.map((t) => (t.id === tid ? { ...t, out: true } : t)));
    setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== tid)), 300);
  }, []);

  const toast = useCallback((msg, action) => {
    const tid = ++id.current;
    setToasts((ts) => [...ts.slice(-2), { id: tid, msg, action, dismiss: () => dismiss(tid) }]);
    setTimeout(() => dismiss(tid), action ? 5000 : 2600);
  }, [dismiss]);

  return { toasts, toast };
}

export default function Toasts({ toasts }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.out ? " out" : ""}`}>
          <span>{t.msg}</span>
          {t.action && (
            <button onClick={() => { t.action.run(); t.dismiss(); }}>{t.action.label}</button>
          )}
        </div>
      ))}
    </div>
  );
}
