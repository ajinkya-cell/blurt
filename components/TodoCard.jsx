"use client";
import { useState } from "react";
import { dueLabel } from "@/lib/client";

export default function TodoCard({ todo: t, index, fresh, animateDone, onCycle, onDelete, onEdit, onToggleSub }) {
  const [leaving, setLeaving] = useState(false);
  // Finishing a task in the open list: tick it, slide it away, then actually mark it done.
  const cycle = () => {
    if (leaving) return;
    if (animateDone && t.status === "doing") {
      setLeaving(true);
      setTimeout(onCycle, 420);
    } else onCycle();
  };
  const open = t.subtasks.filter((s) => !s.done).length;
  const due = t.due ? dueLabel(t.due) : null;

  return (
    <article
      className={`todo${fresh ? " fresh" : ""}${leaving ? " leaving" : ""}`}
      data-status={t.status}
      style={{ animationDelay: `${Math.min(index, 8) * 25}ms` }}
    >
      <div className="row">
        <button key={t.status} className="check" title="todo → doing → done" aria-label="Change status" onClick={cycle} />
        <span
          key={t.text}
          className="todo-text"
          contentEditable
          suppressContentEditableWarning
          spellCheck
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
          onBlur={(e) => {
            const v = e.currentTarget.textContent.trim();
            if (v && v !== t.text) onEdit(v);
            else if (!v) e.currentTarget.textContent = t.text;
          }}
        >
          {t.text}
        </span>
        {t.subtasks.length > 0 && <span className="count">{open}</span>}
        <button className="del" aria-label="Delete" onClick={onDelete}>×</button>
      </div>

      {t.subtasks.length > 0 && (
        <ul className="subs">
          {t.subtasks.map((s, si) => (
            <li key={si} className={`sub${s.done ? " done" : ""}`}>
              <button className="sub-check" aria-label="Toggle item" onClick={() => onToggleSub(si)} />
              <span>{s.text}</span>
            </li>
          ))}
        </ul>
      )}
      {t.subtasks.length > 1 && (
        <div className="sub-bar"><i style={{ width: `${((t.subtasks.length - open) / t.subtasks.length) * 100}%` }} /></div>
      )}

      {/* Only the due date shows on the card. Category lives in the filter chips, "in progress" in the half-filled circle. */}
      {due && (
        <div className="meta">
          <span className={`tag${due.overdue && t.status !== "done" ? " overdue" : ""}`}>{due.text}</span>
        </div>
      )}
    </article>
  );
}
