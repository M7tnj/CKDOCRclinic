/**
 * Page 5 · Dynamic Knowledge Graph — patient-level graph G(τ) = (V, E(τ))
 * rebuilt by exact replay of the event log at a landmark time τ_LM.
 *
 * Visualizes Stage 2 (dynamic knowledge graph) + Stage 3 (neuro-symbolic
 * pharmacological gating): measured edges with a recency kernel, shared
 * physiology subgraph, and medication→analyte edges carrying evidence-
 * graded, PK-decaying weights w(Δτ) = α·exp(−λΔτ) with onset-lag/ramp states.
 */

import { store } from "../store.js";
import { ensureChronos, buildGraph, replayAt, forecast, kb, ANALYTE_NODES, MED_LABELS } from "../chronos.js";
import { el, icon, esc, makeChart, chartColors, fmtN } from "../ui.js";

export async function renderGraph(root) {
  await ensureChronos();
  const rows = store.allRows();
  root.innerHTML = "";

  const state = { pid: rows[0].patientId, tau: 0.0 };

  /* ---------- controls ---------- */
  const sel = el(`<select class="input" aria-label="Patient">
    ${rows.map((r) => `<option value="${r.patientId}">${r.patientId} · ${r.sex}, ${r.age} y · eGFR ${Number(r.egfr).toFixed(1)}${r.source === "portal" ? " · portal" : ""}</option>`).join("")}
  </select>`);
  const tauSlider = el(`<input type="range" class="slider" min="-24" max="60" step="0.5" value="0" aria-label="Landmark time" />`);
  const tauLabel = el(`<span class="badge badge-mono tabnum">τ = 0.0 mo</span>`);
  const head = el(`<div class="page-head">
    <div>
      <h1 class="page-title">Page 5 · Dynamic Knowledge Graph</h1>
      <p class="page-desc">The temporal query interface replays every event with τ ≤ τ<sub>LM</sub> and rebuilds the graph
        state exactly — replay error is zero by construction (proposal §5.2.2). Medication→analyte edges carry
        evidence-graded, PK-decaying weights that gate message passing.</p>
    </div>
    <div class="head-actions">
      <label class="xsmall muted">patient</label>
    </div>
  </div>`);
  head.querySelector(".head-actions").prepend(sel);

  const controls = el(`<div class="card"><div class="card-pad row" style="gap:1rem;flex-wrap:wrap;align-items:center;">
    <span class="small strong" data-tau-slot>${icon("clock")} Landmark time τ<sub>LM</sub></span>
    <div style="flex:1;min-width:12rem;" data-slider-slot></div>
    <span class="xsmall muted">−24 = start of baseline lookback · 0 = cohort index · +60 = horizon</span>
  </div></div>`);
  controls.querySelector("[data-slider-slot]").appendChild(tauSlider);
  controls.querySelector("[data-tau-slot]").appendChild(tauLabel);

  /* ---------- graph canvas ---------- */
  const graphCard = el(`<div class="card"><div class="card-head row-between">
      <div><h3 class="card-title">${icon("share")} G(τ<sub>LM</sub>) — patient subgraph</h3>
        <p class="card-desc" data-replay></p></div>
      <span class="badge badge-soft" data-badge></span>
    </div>
    <div class="card-pad" style="padding-top:0.2rem;">
      <div class="graph-wrap"><canvas data-canvas width="760" height="560" aria-label="Dynamic knowledge graph"></canvas></div>
      <div class="grid-2" style="gap:1rem;margin-top:0.8rem;">
        <div>
          <p class="small strong" style="margin:0 0 0.3rem;">Pharmacological gating channel (Stage 3)</p>
          <div class="table-scroll" style="max-height:18rem;"><table class="plain" data-gate-table></table></div>
        </div>
        <div>
          <p class="small strong" style="margin:0 0 0.3rem;">Temporal attention rollout (top events, neighbor cap 200)</p>
          <div class="table-scroll" style="max-height:18rem;"><table class="plain" data-att-table></table></div>
        </div>
      </div>
    </div>
  </div>`);

  const canvas = graphCard.querySelector("[data-canvas]");
  const ctx2d = canvas.getContext("2d");
  let layout = null;
  let hoverNode = null;

  function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  function computeLayout(g) {
    const cx = canvas.width / 2, cy = canvas.height / 2;
    const nodes = new Map();
    nodes.set("__patient__", { id: "__patient__", x: cx, y: cy, r: 26, kind: "patient" });
    const analytes = g.nodes.filter((n) => n.kind === "analyte");
    const meds = [...new Set(g.nodes.filter((n) => n.kind === "medication").map((n) => n.id))].map((id) => g.nodes.find((n) => n.id === id));
    const dx = g.nodes.filter((n) => n.kind === "diagnosis");
    const aki = g.nodes.filter((n) => n.kind === "procedure");
    const R1 = 150, R2 = 238;
    analytes.forEach((n, i) => {
      const a = (i / analytes.length) * Math.PI * 2 - Math.PI / 2;
      nodes.set(n.id, { ...n, x: cx + R1 * Math.cos(a), y: cy + R1 * Math.sin(a), r: 34, kind: "analyte" });
    });
    const outer = [...meds, ...dx, ...aki];
    outer.forEach((n, i) => {
      const a = (i / Math.max(outer.length, 1)) * Math.PI * 2 - Math.PI / 2 + 0.22;
      nodes.set(n.id, { ...n, x: cx + R2 * Math.cos(a), y: cy + R2 * Math.sin(a), r: 21, kind: n.kind });
    });
    return { cx, cy, nodes };
  }

  function draw() {
    const row = rows.find((r) => r.patientId === state.pid);
    const g = buildGraph(row, state.tau);
    const rep = replayAt(row, state.tau);
    const { replayHash, replayErrors } = rep;
    layout = computeLayout(g);
    const dark = document.documentElement.classList.contains("dark");
    const bg = "transparent", fg = cssVar("--foreground"), muted = cssVar("--muted-foreground");
    const border = cssVar("--border");
    const c1 = cssVar("--chart-1"), c2 = cssVar("--chart-2"), c3 = cssVar("--chart-3"), c4 = cssVar("--chart-4"), c5 = cssVar("--chart-5");
    ctx2d.clearRect(0, 0, canvas.width, canvas.height);
    ctx2d.font = "11px " + getComputedStyle(document.body).fontFamily;
    ctx2d.textAlign = "center";

    // edges: physiology chords first, then measured, then gated pharmacological
    for (const e of g.edges) {
      if (e.kind === "gate") continue;
      // pharmacological edges originate at the medication class node
      const fromId = e.rel === "affects" ? e.from.split(":").slice(0, 2).join(":") : e.from;
      const a = layout.nodes.get(fromId), b = layout.nodes.get(e.to);
      if (!a || !b) continue;
      const w = Math.max(0.06, Math.min(1, e.w));
      let color = muted, dash = [];
      if (e.kind === "physiology") { color = c5; dash = [2, 4]; }
      else if (e.kind === "measured") color = c1;
      else if (e.rel === "affects") color = e.direction < 0 ? c4 : c3;
      ctx2d.globalAlpha = 0.15 + 0.75 * w;
      ctx2d.strokeStyle = color;
      ctx2d.lineWidth = e.rel === "affects" ? 1 + 4.5 * w : 0.6 + 2.4 * w;
      ctx2d.setLineDash(dash);
      ctx2d.beginPath();
      if (e.rel === "affects") {
        // curved edge for readability
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        const nx = -(b.y - a.y), ny = (b.x - a.x);
        const len = Math.hypot(nx, ny) || 1;
        const cxq = mx + (nx / len) * 26, cyq = my + (ny / len) * 26;
        ctx2d.moveTo(a.x, a.y);
        ctx2d.quadraticCurveTo(cxq, cyq, b.x, b.y);
      } else {
        ctx2d.moveTo(a.x, a.y);
        ctx2d.lineTo(b.x, b.y);
      }
      ctx2d.stroke();
      ctx2d.setLineDash([]);
      // direction arrow for pharmacological edges
      if (e.rel === "affects") {
        const t = 0.86;
        const px = a.x + t * (b.x - a.x), py = a.y + t * (b.y - a.y);
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        ctx2d.globalAlpha = 0.2 + 0.8 * w;
        ctx2d.fillStyle = color;
        ctx2d.beginPath();
        ctx2d.moveTo(px, py);
        ctx2d.lineTo(px - 7 * Math.cos(ang - 0.4), py - 7 * Math.sin(ang - 0.4));
        ctx2d.lineTo(px - 7 * Math.cos(ang + 0.4), py - 7 * Math.sin(ang + 0.4));
        ctx2d.closePath();
        ctx2d.fill();
      }
    }
    ctx2d.globalAlpha = 1;

    // nodes
    for (const [id, n] of layout.nodes) {
      const isHover = hoverNode === id;
      if (n.kind === "patient") {
        ctx2d.fillStyle = c1;
        ctx2d.beginPath(); ctx2d.arc(n.x, n.y, n.r, 0, Math.PI * 2); ctx2d.fill();
        ctx2d.fillStyle = dark ? "#04211f" : "#ffffff";
        ctx2d.fillText("PATIENT", n.x, n.y + 4);
        ctx2d.fillStyle = fg;
        ctx2d.font = "bold 12px " + getComputedStyle(document.body).fontFamily;
        ctx2d.fillText(row.patientId, n.x, n.y - 34);
        ctx2d.font = "11px " + getComputedStyle(document.body).fontFamily;
      } else if (n.kind === "analyte") {
        const zAbs = n.z ? Math.abs(n.z.z) : 0;
        const rec = n.recency ?? 1;
        ctx2d.fillStyle = cssVar("--card");
        ctx2d.strokeStyle = c1;
        ctx2d.lineWidth = 1.5 + 3 * rec;
        ctx2d.globalAlpha = 0.35 + 0.65 * rec;
        ctx2d.beginPath(); ctx2d.arc(n.x, n.y, n.r * 0.62, 0, Math.PI * 2); ctx2d.fill(); ctx2d.stroke();
        ctx2d.globalAlpha = 1;
        ctx2d.fillStyle = fg;
        ctx2d.fillText(n.label, n.x, n.y + 3);
        ctx2d.fillStyle = muted;
        ctx2d.fillText(n.value !== undefined ? fmtN(n.value, n.value > 100 ? 0 : 1) : "—", n.x, n.y + 15);
        if (isHover && n.z) { ctx2d.fillStyle = Math.abs(n.z.z) > 2 ? c3 : c2; ctx2d.fillText(`z=${n.z.z.toFixed(2)}`, n.x, n.y - 18); }
      } else if (n.kind === "medication") {
        const active = (n.wMax ?? 0) > 0.05;
        ctx2d.globalAlpha = active ? 1 : 0.35;
        ctx2d.fillStyle = active ? (n.state === "washout" ? c2 : c4) : cssVar("--card");
        ctx2d.strokeStyle = border;
        ctx2d.beginPath();
        const w = 30 + (n.label.length > 12 ? 26 : 0);
        roundRect(ctx2d, n.x - w / 2, n.y - 11, w, 22, 8);
        ctx2d.fill(); ctx2d.stroke();
        ctx2d.globalAlpha = 1;
        ctx2d.fillStyle = active ? (dark ? "#04211f" : "#ffffff") : fg;
        const short = n.label.replace("Phosphate binder", "Binder").replace("Calcineurin inhibitor", "CNI").replace("Loop diuretic", "Loop").replace("SGLT2 inhibitor", "SGLT2i").replace("ACEi / ARB", "ACEi/ARB").replace("Mineralocorticoid receptor antagonist", "MRA").replace("Erythropoiesis-stimulating agent", "ESA");
        ctx2d.fillText(short.slice(0, 16), n.x, n.y + 4);
        if (isHover) {
          ctx2d.fillStyle = muted;
          ctx2d.fillText(`${n.agent} ${n.dose} · ${n.state}`, n.x, n.y + 24);
        }
      } else {
        ctx2d.fillStyle = n.kind === "diagnosis" ? c3 : c2;
        ctx2d.globalAlpha = 0.85;
        ctx2d.beginPath();
        ctx2d.arc(n.x, n.y, 5, 0, Math.PI * 2);
        ctx2d.fill();
        ctx2d.globalAlpha = 1;
        ctx2d.fillStyle = muted;
        ctx2d.fillText(n.label, n.x, n.y - 9);
      }
    }

    // legend
    ctx2d.textAlign = "left";
    ctx2d.fillStyle = muted;
    ctx2d.fillText("⟶ decreases analyte", 14, canvas.height - 46);
    ctx2d.fillText("⟶ increases analyte", 14, canvas.height - 30);
    ctx2d.fillStyle = c5;
    ctx2d.fillText("- - shared physiology (cohort Pearson)", 14, canvas.height - 14);
    ctx2d.textAlign = "center";

    // panels
    graphCard.querySelector("[data-replay]").innerHTML =
      `Replay: <b>${g.events.length}</b> of ${rep.total} events with τ ≤ ${fmtN(state.tau, 1)} mo · hash <span class="tabnum">${replayHash}</span> · errors <b class="sig">${replayErrors}</b> — exact, deterministic (§5.1.2 consistency rule)`;
    graphCard.querySelector("[data-badge]").textContent =
      `${g.nodes.length} nodes · ${g.edges.length} edges`;

    const gate = g.edges.filter((e) => e.rel === "affects" && e.w > 0.005)
      .sort((a, b) => b.w - a.w);
    graphCard.querySelector("[data-gate-table]").innerHTML = `
      <thead><tr><th>Edge</th><th>Grade</th><th>α</th><th>w(Δτ)</th><th>State</th><th>Δτ</th><th>t½</th></tr></thead>
      <tbody>${gate.length ? gate.map((e) => `
        <tr><td class="strong">${esc(labelOfTriplet(e))}</td>
          <td><span class="badge badge-soft grade-${e.grade}">${e.grade}</span></td>
          <td class="num">${e.alpha.toFixed(2)}</td>
          <td class="num sig">${e.w.toFixed(3)}</td>
          <td class="muted">${esc(e.state)}</td>
          <td class="num">${fmtN(e.dTau, 1)} mo</td>
          <td class="num muted">${e.pdHLd} d</td></tr>`).join("")
        : `<tr><td colspan="7" class="muted">No medication influence active at this landmark.</td></tr>`}</tbody>`;

    graphCard.querySelector("[data-att-table]").innerHTML = `
      <thead><tr><th>Event</th><th>τ</th><th>Δτ</th><th>Attention</th></tr></thead>
      <tbody>${g.attention.map(({ e, a }) => `
        <tr><td class="strong">${esc(e.relation)} ${esc(e.object)}</td>
          <td class="num">${fmtN(e.tau, 1)}</td>
          <td class="num">${fmtN(state.tau - e.tau, 1)} mo</td>
          <td class="num sig">${a.toFixed(3)}</td></tr>`).join("")}</tbody>`;
  }

  const labelOfTriplet = (e) => {
    const t = kb().triplets.find((x) => x.id === e.tripletId);
    return t ? `${t.drugClass} → ${t.analyte}` : e.tripletId;
  };

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  canvas.addEventListener("mousemove", (ev) => {
    if (!layout) return;
    const rect = canvas.getBoundingClientRect();
    const x = (ev.clientX - rect.left) * (canvas.width / rect.width);
    const y = (ev.clientY - rect.top) * (canvas.height / rect.height);
    let found = null;
    for (const [id, n] of layout.nodes) {
      if (Math.hypot(n.x - x, n.y - y) < Math.max(n.r, 18)) { found = id; break; }
    }
    if (found !== hoverNode) { hoverNode = found; draw(); }
    canvas.style.cursor = found ? "pointer" : "default";
  });
  canvas.addEventListener("mouseleave", () => { hoverNode = null; draw(); });

  /* forecast trigger at landmark */
  const fcCard = el(`<div class="card"><div class="card-head">
      <h3 class="card-title">${icon("brain")} Forecast triggered at this landmark (Stage 5 dual heads)</h3>
      <p class="card-desc">Consistency rule: the same observed history always yields the same forecast — changes are attributable to specific new events.</p>
    </div><div class="card-pad" style="padding-top:0.2rem;">
      <div class="stat-grid stat-grid-4" data-fc-stats></div>
      <div class="chart-box chart-h-220" style="margin-top:0.7rem;"><canvas id="ch-graph-fc"></canvas></div>
    </div></div>`);

  function drawForecast() {
    const row = rows.find((r) => r.patientId === state.pid);
    const f = forecast(row, state.tau);
    fcCard.querySelector("[data-fc-stats]").innerHTML = `
      ${[["RRT risk · 12 mo", (f.risk12 * 100).toFixed(1) + "%", `median ${f.medianRRT ? fmtN(f.medianRRT, 1) + " mo" : "> 60 mo"}`],
         ["RRT risk · 24 mo", (f.risk24 * 100).toFixed(1) + "%", `eGFR slope ${fmtN(f.slopeYr, 1)} mL/y`],
         ["Tx risk · 24 mo", (f.txRisk24 * 100).toFixed(1) + "%", f.waitlistedMonths !== null ? `waitlisted ${fmtN(f.waitlistedMonths, 0)} mo` : "not waitlisted"],
         ["Confidence", f.confidence, f.ood ? "OOD flag: |z| > 3" : "in-distribution"]].map(([l, v, s]) => `
        <div class="stat"><div class="stat-lbl">${icon("gauge")} ${l}</div><div class="stat-val">${v}</div><div class="stat-sub">${s}</div></div>`).join("")}
    `;
    const c = chartColors();
    makeChart("ch-graph-fc", {
      type: "line",
      data: {
        datasets: [
          { label: "Cumulative incidence — RRT", data: f.grid.map((t, j) => ({ x: t, y: f.cifRRT[j] })), borderColor: c.c3, borderWidth: 2, pointRadius: 0, fill: true, backgroundColor: "rgba(209,93,77,0.08)" },
          { label: "RRT ensemble band", data: f.grid.map((t, j) => ({ x: t, y: f.bandRRT[j][1] })), borderColor: "transparent", backgroundColor: "rgba(209,93,77,0.10)", pointRadius: 0, fill: 0 },
          { label: "Cumulative incidence — transplant", data: f.grid.map((t, j) => ({ x: t, y: f.cifTx[j] })), borderColor: c.c1, borderWidth: 2, pointRadius: 0 },
          { label: "Survival (event-free)", data: f.grid.map((t, j) => ({ x: t, y: f.surv[j] })), borderColor: c.c5, borderWidth: 2, borderDash: [5, 4], pointRadius: 0 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        interaction: { mode: "nearest", intersect: false },
        scales: {
          x: { type: "linear", title: { display: true, text: "Months from landmark" } },
          y: { min: 0, max: 1, ticks: { callback: (v) => `${Math.round(v * 100)}%` } },
        },
        plugins: { tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${fmtN(it.parsed.y, 3)} @ ${fmtN(it.parsed.x, 1)} mo` } } },
      },
    });
  }

  /* ---------- wiring ---------- */
  sel.addEventListener("change", () => { state.pid = sel.value; draw(); drawForecast(); });
  tauSlider.addEventListener("input", () => {
    state.tau = Number(tauSlider.value);
    tauLabel.textContent = `τ = ${fmtN(state.tau, 1)} mo`;
    draw();
  });
  tauSlider.addEventListener("change", drawForecast);
  window.addEventListener("portal:theme", () => { draw(); drawForecast(); });

  root.append(head, controls, graphCard, fcCard);
  draw();
  drawForecast();
}
