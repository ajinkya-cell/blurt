// Decorative left panel for the sign-in page: brand, tagline and floating example cards.
export default function BrandArt() {
  return (
    <aside className="brand-art" aria-hidden="true">
      <div className="blob b1" />
      <div className="blob b2" />
      <div className="brand-top"><span className="dot" /><span>blurt<em>.</em></span></div>
      <div className="brand-copy">
        <h2>Blurt it.<br />We&apos;ll sort it.</h2>
        <p>Rant about your day. Get a clean to-do list back in about a second.</p>
      </div>
      <div className="float-cards">
        <div className="fc fc1"><i className="c doing" /> Finish the pitch deck <span>Friday</span></div>
        <div className="fc fc2"><i className="c" /> Call mom</div>
        <div className="fc fc3"><i className="c" /> Groceries <span>3 items</span></div>
      </div>
    </aside>
  );
}
