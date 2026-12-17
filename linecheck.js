// Line checker: compares a sportsbook line or price with the model.
// Yardage props use real graded history: every past projection near this
// player's number, and how far the actual result landed from it.
// Anytime TD uses the model probability against the price's implied chance.
(() => {
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[c]);
  const COMPS = 250;            // nearest past projections used for each check
  const MIN_PROJ = 5;           // projections under 5 yds are mostly zero-usage noise
  let historyPromise = null;

  // ---- odds math --------------------------------------------------------
  function parseAmerican(text) {
    const t = String(text ?? "").trim().replace(/\s+/g, "");
    if (!/^[+-]?\d{3,5}$/.test(t)) return null;
    const n = Number(t);
    if (Math.abs(n) < 100) return null;
    return n;
  }
  const impliedFromAmerican = n => n > 0 ? 100 / (n + 100) : -n / (-n + 100);
  function americanFromProb(p) {
    if (!(p > 0 && p < 1)) return "—";
    const n = p >= 0.5 ? -Math.round(p / (1 - p) * 100) : Math.round((1 - p) / p * 100);
    return n > 0 ? `+${n}` : String(n);
  }
  const pct = p => `${(p * 100).toFixed(1)}%`;

  // ---- graded history ---------------------------------------------------
  function loadHistory() {
    historyPromise = historyPromise || fetch(`data/results_detail.json?lc=${Date.now()}`, {cache: "no-store"})
      .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then(d => {
        const rows = (d.weeks || []).flatMap(w => w.players || []);
        const pick = (pk, ak) => rows
          .filter(x => x[pk] != null && x[ak] != null && Number(x[pk]) >= MIN_PROJ)
          .map(x => ({proj: Number(x[pk]), resid: Number(x[ak]) - Number(x[pk])}));
        return {
          rush: pick("projected_rushing_yards", "actual_rushing_yards"),
          rec: pick("projected_receiving_yards", "actual_receiving_yards"),
          weeks: (d.weeks || []).length
        };
      });
    return historyPromise;
  }

  // Share of comparable past projections whose result cleared the line.
  function overUnder(list, projection, line) {
    const comps = [...list]
      .sort((a, b) => Math.abs(a.proj - projection) - Math.abs(b.proj - projection))
      .slice(0, COMPS);
    if (comps.length < 50) return null;
    let over = 0, under = 0, push = 0;
    const outcomes = comps.map(c => Math.max(0, projection + c.resid));
    outcomes.forEach(v => { if (v > line) over++; else if (v < line) under++; else push++; });
    const sorted = outcomes.sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const lo = comps.reduce((m, c) => Math.min(m, c.proj), Infinity);
    const hi = comps.reduce((m, c) => Math.max(m, c.proj), -Infinity);
    const decided = over + under || 1;
    return {over: over / decided, under: under / decided, push, n: comps.length, median, lo, hi};
  }

  // ---- rendering --------------------------------------------------------
  function sideVerdict(probOver, probUnder, overOdds, underOdds) {
    const beOver = impliedFromAmerican(overOdds), beUnder = impliedFromAmerican(underOdds);
    const eOver = probOver - beOver, eUnder = probUnder - beUnder;
    const best = eOver >= eUnder ? {side: "Over", edge: eOver, be: beOver} : {side: "Under", edge: eUnder, be: beUnder};
    if (best.edge <= 0) return {tone: "pass", text: `Neither side clears the price. You'd need about ${pct(beOver)} on the over or ${pct(beUnder)} on the under to break even.`};
    const tone = best.edge >= 0.05 ? "strong" : "lean";
    return {tone, text: `${best.side} clears the break-even of ${pct(best.be)} by ${(best.edge * 100).toFixed(1)} points.`};
  }

  async function checkYards(box, player, kind) {
    const out = box.querySelector(`[data-out="${kind}"]`);
    const line = Number(String(box.querySelector(`[data-line="${kind}"]`).value).trim());
    const overOdds = parseAmerican(box.querySelector(`[data-over="${kind}"]`).value || "-110");
    const underOdds = parseAmerican(box.querySelector(`[data-under="${kind}"]`).value || "-110");
    if (!(line >= 0) || String(box.querySelector(`[data-line="${kind}"]`).value).trim() === "") { out.innerHTML = `<p class="lc-hint">Type the sportsbook's line, like 64.5.</p>`; return; }
    if (overOdds == null || underOdds == null) { out.innerHTML = `<p class="lc-hint">Odds look like -110 or +105.</p>`; return; }
    out.innerHTML = `<p class="lc-hint">Checking past results…</p>`;
    try {
      const hist = await loadHistory();
      const projection = Number(kind === "rush" ? player.rushing_yards : player.receiving_yards) || 0;
      const r = overUnder(hist[kind], projection, line);
      if (!r) { out.innerHTML = `<p class="lc-hint">Not enough graded history yet for this check.</p>`; return; }
      const v = sideVerdict(r.over, r.under, overOdds, underOdds);
      out.innerHTML = `
        <div class="lc-result">
          <div class="lc-split">
            <div class="${r.over >= r.under ? "lc-lead" : ""}"><span>Over ${line}</span><strong>${pct(r.over)}</strong><small>fair ${americanFromProb(r.over)}</small></div>
            <div class="${r.under > r.over ? "lc-lead" : ""}"><span>Under ${line}</span><strong>${pct(r.under)}</strong><small>fair ${americanFromProb(r.under)}</small></div>
          </div>
          <div class="lc-bar" aria-hidden="true"><i style="width:${(r.over * 100).toFixed(1)}%"></i></div>
          <p class="lc-verdict ${v.tone}">${esc(v.text)}</p>
          <p class="lc-proof">Based on the ${r.n} graded projections closest to his ${projection.toFixed(1)} (from ${r.lo.toFixed(0)} to ${r.hi.toFixed(0)} yds) over ${hist.weeks} weeks this season, shifted to his number. Model median: ${r.median.toFixed(1)} yds.${r.push ? ` ${r.push} landed exactly on the line and count as a push.` : ""}</p>
        </div>`;
    } catch (e) {
      out.innerHTML = `<p class="lc-hint">Couldn't load past results. Try again in a minute.</p>`;
    }
  }

  function checkTD(box, player) {
    const out = box.querySelector(`[data-out="td"]`);
    const raw = box.querySelector(`[data-odds="td"]`).value;
    const odds = parseAmerican(raw);
    const p = Number(player.td_probability || 0) / 100;
    if (String(raw).trim() === "") { out.innerHTML = `<p class="lc-hint">Model fair price: <b>${americanFromProb(p)}</b>. Type the book's anytime TD odds to compare.</p>`; return; }
    if (odds == null) { out.innerHTML = `<p class="lc-hint">Odds look like +150 or -120.</p>`; return; }
    const implied = impliedFromAmerican(odds);
    const edge = p - implied;
    const tone = edge >= 0.05 ? "strong" : edge > 0 ? "lean" : "pass";
    const text = edge > 0
      ? `The model's ${pct(p)} is ${(edge * 100).toFixed(1)} points above the ${pct(implied)} that ${odds > 0 ? "+" : ""}${odds} implies.`
      : `The price implies ${pct(implied)}, which is ${(Math.abs(edge) * 100).toFixed(1)} points more than the model's ${pct(p)}.`;
    out.innerHTML = `
      <div class="lc-result">
        <div class="lc-split">
          <div><span>Model chance</span><strong>${pct(p)}</strong><small>fair ${americanFromProb(p)}</small></div>
          <div><span>Price implies</span><strong>${pct(implied)}</strong><small>at ${odds > 0 ? "+" : ""}${odds}</small></div>
        </div>
        <p class="lc-verdict ${tone}">${esc(text)}</p>
        <p class="lc-proof">Graded TD estimates have matched real scoring rates closely all season. See the calibration chart in Results.</p>
      </div>`;
  }

  function panelHTML(player, opts = {}) {
    const rush = Number(player.rushing_yards || 0), rec = Number(player.receiving_yards || 0);
    const field = (kind, label, proj, hint) => proj < MIN_PROJ ? "" : `
      <div class="lc-market">
        <div class="lc-market-head"><b>${label}</b><span>Model ${proj.toFixed(1)} yds</span></div>
        <div class="lc-inputs">
          <label>Line<input inputmode="decimal" data-line="${kind}" placeholder="${hint}" autocomplete="off"></label>
          <label>Over odds<input inputmode="numeric" data-over="${kind}" placeholder="-110" autocomplete="off"></label>
          <label>Under odds<input inputmode="numeric" data-under="${kind}" placeholder="-110" autocomplete="off"></label>
        </div>
        <div data-out="${kind}"></div>
      </div>`;
    const round = v => (Math.round(v) + 0.5).toFixed(1);
    return `
      <div class="lc-head">
        <div><p class="eyebrow">LINE CHECKER</p><h2>${opts.title || "Check your sportsbook line"}</h2></div>
        <span class="lc-beta" title="This tool is free while it's new">Free during beta</span>
      </div>
      <p class="lc-intro">Type the line and odds from your sportsbook. You'll see how often players with a projection like ${esc(player.player)}'s actually went over or under, and whether that beats the price.</p>
      <div class="lc-grid">
        ${field("rush", "Rushing yards", rush, round(rush))}
        ${field("rec", "Receiving yards", rec, round(rec))}
        <div class="lc-market">
          <div class="lc-market-head"><b>Anytime touchdown</b><span>Model ${Number(player.td_probability || 0).toFixed(1)}%</span></div>
          <div class="lc-inputs one"><label>Book odds<input inputmode="numeric" data-odds="td" placeholder="+150" autocomplete="off"></label></div>
          <div data-out="td"></div>
        </div>
      </div>
      <p class="lc-foot">Estimates, not guarantees. Break-even at -110 is 52.4%.</p>`;
  }

  function mount(box, player, opts) {
    box.classList.add("line-checker");
    box.innerHTML = panelHTML(player, opts);
    const run = kind => kind === "td" ? checkTD(box, player) : checkYards(box, player, kind);
    box.querySelectorAll("input").forEach(input => {
      const kind = input.dataset.line || input.dataset.over || input.dataset.under || input.dataset.odds;
      input.addEventListener("input", () => run(kind));
    });
    checkTD(box, player);
  }

  window.LineCheck = {mount, americanFromProb, impliedFromAmerican, parseAmerican};
})();
