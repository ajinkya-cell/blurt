"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { THEMES, paint } from "@/lib/themes";
import { store } from "@/lib/client";

const RANT = "ugh okay so I need to call mom, um, and buy milk and eggs — no wait, oat milk — and finish the deck by Friday";
const DEMO_CARDS = [
  { text: "Call Mom", tag: "Family" },
  { text: "Get groceries", subs: ["Oat milk", "Eggs"], tag: "Errands" },
  { text: "Finish the deck", tag: "Friday", hot: true },
];
const SUGGESTED = ["Mom", "Notion", "Figma", "Supabase", "Pune"];

export default function Onboarding({ accounts }) {
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [theme, setTheme] = useState("original");
  const [appearance, setAppearance] = useState("light");
  const [words, setWords] = useState([]);
  const [draft, setDraft] = useState("");
  const LAST = 4;

  useEffect(() => {
    const t = store.get("theme", "original");
    const a = store.get("appearance", "light");
    setTheme(t);
    setAppearance(a);
    setWords(String(store.get("vocab", "")).split("\n").map((s) => s.trim()).filter(Boolean));
    paint(t, a);
  }, []);

  const go = (n) => { setDir(n > step ? 1 : -1); setStep(Math.max(0, Math.min(LAST, n))); };

  const pickTheme = (id, e) => { setTheme(id); store.set("theme", id); paint(id, appearance, e); };
  const pickAppearance = (a, e) => { setAppearance(a); store.set("appearance", a); paint(theme, a, e); };

  const addWord = (w) => {
    const v = w.trim();
    if (!v || words.includes(v)) return;
    const next = [...words, v];
    setWords(next);
    store.set("vocab", next.join("\n"));
  };
  const removeWord = (w) => {
    const next = words.filter((x) => x !== w);
    setWords(next);
    store.set("vocab", next.join("\n"));
  };

  const finish = () => {
    store.set("onboarded", true);
    window.location.href = accounts ? "/login?mode=signup" : "/";
  };

  return (
    <div className="ob">
      <header className="ob-top">
        <div className="auth-brand-mini"><span className="dot" /><span>blurt<em>.</em></span></div>
        {step < LAST && <button className="ob-skip" onClick={() => go(LAST)}>Skip</button>}
      </header>

      <div className="ob-stage">
        <section className={`ob-slide ${dir > 0 ? "fwd" : "back"}`} key={step}>
          {step === 0 && (
            <div className="ob-hero">
              <div className="orb-big"><span /><i /><i /><i /></div>
              <h1>Blurt it.<br />We&apos;ll sort it.</h1>
              <p>The to-do list you talk to. Ramble, pause, change your mind mid-sentence. It still gets it right.</p>
            </div>
          )}

          {step === 1 && <Demo />}

          {step === 2 && (
            <div className="ob-pane">
              <span className="ob-kicker">Make it yours</span>
              <h1>Pick your vibe</h1>
              <p>Change it anytime with one tap on the colour dot.</p>
              <div className="ob-themes">
                {THEMES.map((t) => (
                  <button key={t.id} className={`ob-theme${theme === t.id ? " on" : ""}`} onClick={(e) => pickTheme(t.id, e)}>
                    <span className="mini" style={{ background: t.swatch[2] }}>
                      <i style={{ background: t.swatch[1] }} />
                      <i style={{ background: t.swatch[0] }} />
                    </span>
                    <b>{t.name}</b>
                  </button>
                ))}
              </div>
              <div className="seg ob-seg">
                {["light", "dark", "system"].map((a) => (
                  <button key={a} type="button" className={appearance === a ? "on" : ""} onClick={(e) => pickAppearance(a, e)}>
                    {a[0].toUpperCase() + a.slice(1)}
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="ob-pane">
              <span className="ob-kicker">The accuracy trick</span>
              <h1>Names we should nail</h1>
              <p>People, places, brands and jargon you say a lot. We&apos;ll spell them exactly right.</p>
              <form className="word-input" onSubmit={(e) => { e.preventDefault(); addWord(draft); setDraft(""); }}>
                <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Type a name, press Enter" />
                <button aria-label="Add">+</button>
              </form>
              <div className="word-chips">
                {words.map((w) => (
                  <button key={w} className="word on" onClick={() => removeWord(w)} title="Remove">{w} <span>×</span></button>
                ))}
                {SUGGESTED.filter((w) => !words.includes(w)).map((w) => (
                  <button key={w} className="word" onClick={() => addWord(w)}>+ {w}</button>
                ))}
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="ob-hero">
              <div className="ob-check"><svg viewBox="0 0 52 52"><path d="M14 27l8 8 16-17" /></svg></div>
              <h1>You&apos;re set.</h1>
              <p>{accounts ? "Make a free account so your lists follow you to any device." : "Hit the big button and start talking."}</p>
            </div>
          )}
        </section>
      </div>

      <footer className="ob-foot">
        <div className="ob-dots">
          {Array.from({ length: LAST + 1 }, (_, i) => (
            <button key={i} className={i === step ? "on" : ""} onClick={() => go(i)} aria-label={`Step ${i + 1}`} />
          ))}
        </div>
        <div className="ob-nav">
          {step > 0 && <button className="btn" onClick={() => go(step - 1)}>Back</button>}
          {step < LAST
            ? <button className="btn primary ob-next" onClick={() => go(step + 1)}>{step === 0 ? "Show me" : "Next"}</button>
            : <button className="btn primary ob-next" onClick={finish}>{accounts ? "Create my free space" : "Start talking"}</button>}
        </div>
        {accounts && step === LAST && <p className="ob-have">Already have an account? <Link href="/login">Sign in</Link></p>}
      </footer>
    </div>
  );
}

// Types out a messy rant, then pops in the tidy cards it becomes.
function Demo() {
  const [n, setN] = useState(0);
  const [cards, setCards] = useState(0);
  const timers = useRef([]);

  useEffect(() => {
    const t = timers.current;
    let i = 0;
    const type = setInterval(() => {
      i += 2;
      setN(Math.min(i, RANT.length));
      if (i >= RANT.length) {
        clearInterval(type);
        DEMO_CARDS.forEach((_, k) => t.push(setTimeout(() => setCards(k + 1), 450 + k * 380)));
      }
    }, 28);
    return () => { clearInterval(type); t.forEach(clearTimeout); };
  }, []);

  return (
    <div className="ob-pane">
      <span className="ob-kicker">How it works</span>
      <h1>Rant in. List out.</h1>
      <div className="demo">
        <div className="demo-rant">
          <span className="demo-mic" />
          <p>{RANT.slice(0, n)}<i className="caret" /></p>
        </div>
        <div className="demo-arrow" data-on={cards > 0 || undefined}>↓</div>
        <div className="demo-cards">
          {DEMO_CARDS.slice(0, cards).map((c) => (
            <div key={c.text} className="demo-card">
              <i className="c" />
              <div>
                <b>{c.text}</b>
                {c.subs && <small>{c.subs.join(" · ")}</small>}
              </div>
              <span className={`tag${c.hot ? " overdue" : ""}`}>{c.tag}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
