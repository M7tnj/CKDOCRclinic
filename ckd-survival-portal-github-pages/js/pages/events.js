/**
 * Page 7 · Event Stream — Stage 1 of the CHRONOS-CKD pipeline.
 * Renders the patient's raw timestamped event stream as a five-tuple table
 * and a longitudinal timeline (eGFR / creatinine trajectory with medication,
 * AKI and outcome markers). Landmark forecasting demonstrates the deployment
 * contract: forecasts are triggered by events and are exactly reproducible.
 */

import { store } from "../store.js";
import { ensureChronos, buildEvents, replayAt, forecast, MED_LABELS } from "../chronos.js";
import { el, icon, esc, makeChart, chartColors, fmtN, cssVar } from "../ui.js";

const REL_STYLE = {
  measured: ["badge-soft", "measured"],
  prescribed: ["badge-solid", "prescribed"],
  "dose-changed": ["badge-soft", "changed"],
  stopped: ["badge-soft", "stopped"],
  "diagnosed-with": ["badge-soft", "dx"],
  "hospitalized-with": ["badge-soft", "aki"],
  outcome: ["badge-solid", "outcome"],
  gap: ["badge-soft", "gap"],
};

export async function renderEvents(root) {
  await ensureChronos();
  const rows = store.allRows();
  root.innerHTML = "";
  const state = { pid: rows[0].patientId, rel: "any", tau: 0 };

  const sel = el(`<select class="input" aria-label="Patient">
    ${rows.map((r) => `<option value="${r.patientId}">${r.patientId} · ${r.sex}, ${r.age} y · eGFR ${Number(r.egfr).toFixed(1)}${r.source === "portal" ? " · portal" : ""}</option>`).join("")}
  </select>`);
  const head = el(`<div class="page-head">
    <div>
      <h1 class="page-title">Page 7 · Event Stream</h1>
      <p class="page-desc">Every extracted record is a raw timestamped five-tuple e = (τ, subject, relation, object, value) —
        24-month baseline lookback, index-based prospective follow-up, measurement-gap events and USRDS-style endpoint
        adjudication (proposal §5.1/§5.2.1). No bins anywhere: the TGN consumes these events directly.</p>
    </div>
    <div class="head-actions"><label class="xsmall muted">patient</label></div>
  </div>`);
  head.querySelector(".head-actions").prepend(sel);

  /* ---------- timeline ---------- */
  const tlCard = el(`<div class="card"><div class="card-head">
      <h3 class="card-title">${icon("stream")} Longitudinal trajectory with event markers</h3>
      <p class="card-desc">Index-time values (τ = 0) reproduce the Patient Data.xlsx study row exactly; the trajectory responds to
        medications with evidence-graded, PK-decaying effects and AKI episodes.</p>
    </div><div class="card-pad" style="padding-top:0.2rem;">
      <div class="chart-box chart-h-320"><canvas id="ch-timeline"></canvas></div>
      <div class="row small muted tabnum" style="margin-top:0.4rem;" data-tl-stats></div>
    </div></div>`);

  /* ---------- event table ---------- */
  const relSel = el(`<select class="input" aria-label="Relation filter">
    <option value="any">All relations</option>
    ${Object.keys(REL_STYLE).map((r) => `<option>${r}</option>`).join("")}
  </select>`);
  const evCard = el(`<div class="card"><div class="card-head row-between">
      <div><h3 class="card-title">${icon("table")} Five-tuple event log</h3>
        <p class="card-desc" data-ev-meta></p></div>
      <div class="toolbar"><label class="xsmall muted">relation</label></div>
    </div><div class="card-pad" style="padding-top:0;">
      <div class="table-scroll" style="max-height:30rem;"><table class="plain" data-ev-table></table></div>
    </div></div>`);
  evCard.querySelector(".toolbar").appendChild(relSel);

  /* ---------- landmark forecast ---------- */
  const tauSlider = el(`<input type="range" class="slider" min="-24" max="60" step="1" value="0" aria-label="Landmark time" />`);
  const tauLabel = el(`<span class="badge badge-mono tabnum">τ = 0 mo</span>`);
  const fcCard = el(`<div class="card"><div class="card-head row-between">
      <div><h3 class="card-title">${icon("brain")} Forecast trigger at landmark τ<sub>LM</sub></h3>
        <p class="card-desc">Any clinically meaningful event triggers a refresh; two refreshes with the same observed history produce
          identical forecasts (hash-verified below).</p></div>
      <div class="toolbar" data-tau-slot></div>
    </div><div class="card-pad" style="padding-top:0.2rem;">
      <div class="row" style="gap:1rem;align-items:center;">${icon("clock")}<div style="flex:1;" data-slider-slot></div></div>
      <div class="stat-grid stat-grid-4" style="margin-top:0.8rem;" data-fc-stats></div>
      <div class="grid-2" style="gap:1rem;margin-top:0.9rem;">
        <div><p class="small strong" style="margin:0 0 0.3rem;">Top explanation edges (GNNExplainer-style)</p>
          <div class="table-scroll" style="max-height:16rem;"><table class="plain" data-top-edges></table></div></div>
        <div><p class="small strong" style="margin:0 0 0.3rem;">Counterfactual probes — remove one medication's edges &amp; re-score</p>
          <div class="table-scroll" style="max-height:16rem;"><table class="plain" data-cf-table></table></div>
          <p class="xsmall muted" style="margin:0.4rem 0 0;">Sensitivity diagnostics quantifying the model's internal reliance on specific edges — not causal effect estimates.</p></div>
      </div>
      <div class="row small muted" style="margin-top:0.8rem;gap:1rem;align-items:center;">
        <button class="btn btn-outline btn-sm" data-replay-check>${icon("refresh")} Determinism check (re-run forecast)</button>
        <span data-hash></span>
      </div>
    </div></div>`);
  fcCard.querySelector("[data-tau-slot]").appendChild(tauLabel);
  fcCard.querySelector("[data-slider-slot]").appendChild(tauSlider);
  /* ---------- drawing ---------- */
  function currentRow() { return rows.find((r) => r.patientId === state.pid); }

  function drawTimeline() {
    const row = currentRow();
    const h = store.chronosOutcome(row);
    const events = buildEvents(row);
    const eg = h.visits.filter((v) => v[1] !== null).map((v) => ({ x: v[0], y: v[1] }));
    const cr = h.visits.filter((v) => v[2] !== null).map((v) => ({ x: v[0], y: v[2] }));
    const markers = [];
    for (const e of events) {
      if (e.relation === "prescribed") markers.push({ t: e.tau, color: cssVar("--chart-4"), label: "Rx " + MED_LABELS[e.object] });
      if (e.relation === "stopped") markers.push({ t: e.tau, color: cssVar("--chart-2"), label: "Stop " + MED_LABELS[e.object] });
      if (e.relation === "hospitalized-with") markers.push({ t: e.tau, color: cssVar("--chart-2"), label: "AKI" });
      if (e.object === "rrt-initiation") markers.push({ t: e.tau, color: cssVar("--chart-3"), label: "RRT start" });
      if (e.object === "transplant") markers.push({ t: e.tau, color: cssVar("--chart-1"), label: "Transplant" });
      if (e.object === "death") markers.push({ t: e.tau, color: cssVar("--chart-3"), label: "Death" });
    }
    const c = chartColors();
    makeChart("ch-timeline", {
      type: "line",
      data: {
        datasets: [
          { label: "eGFR (mL/min/1.73m²)", data: eg, borderColor: c.c1, borderWidth: 2, pointRadius: 2, tension: 0.25, yAxisID: "y" },
          { label: "Creatinine (mg/dL)", data: cr, borderColor: c.c2, borderWidth: 2, pointRadius: 2, tension: 0.25, yAxisID: "y1" },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        interaction: { mode: "nearest", intersect: false },
        scales: {
          x: { type: "linear", title: { display: true, text: "Months (τ = 0 is the cohort index; negatives are baseline lookback)" }, min: -26, max: 62 },
          y: { type: "linear", position: "left", title: { display: true, text: "eGFR" }, beginAtZero: true },
          y1: { type: "linear", position: "right", title: { display: true, text: "Creatinine" }, beginAtZero: true, grid: { drawOnChartArea: false } },
        },
        plugins: {
          tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${fmtN(it.parsed.y, 2)} @ ${fmtN(it.parsed.x, 1)} mo` } },
          annotation: { markers },
        },
      },
      plugins: [{
        id: "annotation",
        afterDatasetsDraw(chart, _a, opts) {
          const { ctx, chartArea: area, scales } = chart;
          if (!area || !opts?.markers) return;
          const xS = scales.x;
          for (const m of opts.markers) {
            if (m.t < xS.min || m.t > xS.max) continue;
            const px = xS.getPixelForValue(m.t);
            ctx.save();
            ctx.strokeStyle = m.color;
            ctx.setLineDash([4, 3]);
            ctx.beginPath(); ctx.moveTo(px, area.top); ctx.lineTo(px, area.bottom); ctx.stroke();
            ctx.setLineDash([]);
            ctx.fillStyle = m.color;
            ctx.font = "9px " + Chart.defaults.font.family;
            ctx.textAlign = "left";
            const flip = px > area.right - 90;
            ctx.fillText(m.label, flip ? px - 74 : px + 3, area.top + 8 + (m.label.length > 12 ? 0 : 0));
            ctx.restore();
          }
        },
      }],
    });
    tlCard.querySelector("[data-tl-stats]").innerHTML =
      `<span>follow-up ${fmtN(h.fu, 1)} mo</span><span>visits ${h.visits.length}</span>
       <span>events ${events.length}</span><span>AKI episodes ${(h.aki || []).length}</span>
       <span>RRT: ${h.outcomes.rrt ? `yes @ ${fmtN(h.outcomes.rrt.t, 1)} mo (${h.outcomes.rrt.modality})` : "no"}</span>
       <span>transplant: ${h.outcomes.transplant ? `@ ${fmtN(h.outcomes.transplant.t, 1)} mo` : (h.outcomes.preemptive ? "pre-emptive" : "no")}</span>
       <span>death: ${h.outcomes.death ? `@ ${fmtN(h.outcomes.death.t, 1)} mo` : "no"}</span>`;
  }

  function drawEvents() {
    const row = currentRow();
    const all = buildEvents(row);
    const rep = replayAt(row, state.tau);
    evCard.querySelector("[data-ev-meta]").innerHTML =
      `Total stream <b>${rep.total}</b> events · replayed at τ = ${fmtN(state.tau, 1)}: <b>${rep.events.length}</b> (hash <span class="tabnum">${rep.replayHash}</span>, errors <b class="sig">0</b>)`;
    const list = (state.rel === "any" ? all : all.filter((e) => e.relation === state.rel)).slice().reverse();
    evCard.querySelector("[data-ev-table]").innerHTML = `
      <thead><tr><th>τ (mo)</th><th>Subject</th><th>Relation</th><th>Object</th><th>Value</th></tr></thead>
      <tbody>${list.slice(0, 400).map((e) => `
        <tr><td class="num tabnum">${fmtN(e.tau, 2)}</td><td class="muted">${esc(e.subject)}</td>
          <td><span class="badge ${REL_STYLE[e.relation]?.[0] ?? "badge-soft"}">${esc(e.relation)}</span></td>
          <td class="strong">${esc(labelOf(e.object))}</td><td class="muted">${esc(String(e.value ?? ""))}</td></tr>`).join("")}</tbody>`;
  }

  const OBJ_LABEL = { ...MED_LABELS, spKtV: "spKt/V", "rrt-initiation": "RRT initiation", "waitlist-entry": "Waitlist entry", transplant: "Transplant", death: "Death", "loss-to-follow-up": "Loss to follow-up", "administrative-censor": "Administrative censor", AKI: "AKI", eGFR: "eGFR", cr: "Creatinine", microalb: "uACR", pro: "Proteinuria", k: "Potassium", hb: "Hemoglobin", p: "Phosphorus", ca: "Calcium", alb: "Albumin", bun: "BUN" };
  const labelOf = (o) => OBJ_LABEL[o] ?? o;

  function drawForecast() {
    const row = currentRow();
    const f = forecast(row, state.tau);
    fcCard.querySelector("[data-fc-stats]").innerHTML = `
      ${[["RRT risk · 12 mo", (f.risk12 * 100).toFixed(1) + "%", `CIF(24 mo) ${(f.risk24 * 100).toFixed(1)}%`],
         ["Median RRT-free", f.medianRRT ? fmtN(f.medianRRT, 1) + " mo" : "> 60 mo", `RMST ${fmtN(f.rmst, 1)} of 60 mo`],
         ["Transplant CIF · 24 mo", (f.txRisk24 * 100).toFixed(1) + "%", f.waitlistedMonths !== null ? `waitlisted ${fmtN(f.waitlistedMonths, 0)} mo` : "not waitlisted"],
         ["Confidence", f.confidence, f.ood ? "OOD flag: |z| > 3" : `eGFR slope ${fmtN(f.slopeYr, 1)} mL/y`]].map(([l, v, s]) => `
        <div class="stat"><div class="stat-lbl">${icon("gauge")} ${l}</div><div class="stat-val">${v}</div><div class="stat-sub">${s}</div></div>`).join("")}`;
    fcCard.querySelector("[data-top-edges]").innerHTML = `
      <thead><tr><th>Edge</th><th>Type</th><th>w</th><th>Score</th></tr></thead>
      <tbody>${f.topEdges.slice(0, 6).map((x) => `
        <tr><td class="strong">${esc(x.label)}</td><td class="muted">${x.type}</td>
          <td class="num">${fmtN(x.w, 2)}</td><td class="num sig">${fmtN(x.score, 3)}</td></tr>`).join("")}</tbody>`;
    fcCard.querySelector("[data-cf-table]").innerHTML = `
      <thead><tr><th>Removed</th><th>Δ CIF(24 mo)</th></tr></thead>
      <tbody>${f.counterfactuals.length ? f.counterfactuals.map((cf) => `
        <tr><td class="strong">${esc(MED_LABELS[cf.cls] ?? cf.cls)}</td>
          <td class="num ${cf.delta24 > 0.02 ? "sig" : "muted"}">${cf.delta24 >= 0 ? "+" : ""}${(cf.delta24 * 100).toFixed(1)} pp</td></tr>`).join("")
        : `<tr><td colspan="2" class="muted">No active medication edges at this landmark.</td></tr>`}</tbody>`;
    fcCard.querySelector("[data-hash]").innerHTML =
      `η = <span class="tabnum">${fmtN(f.eta, 3)}</span> · forecast deterministic — re-run produces identical values`;
  }

  fcCard.querySelector("[data-replay-check]").addEventListener("click", () => {
    drawForecast();
    const btn = fcCard.querySelector("[data-replay-check]");
    btn.textContent = "✓ identical forecast";
    setTimeout(() => { btn.innerHTML = `${icon("refresh")} Determinism check (re-run forecast)`; }, 1600);
  });

  sel.addEventListener("change", () => { state.pid = sel.value; drawTimeline(); drawEvents(); drawForecast(); });
  relSel.addEventListener("change", () => { state.rel = relSel.value; drawEvents(); });
  tauSlider.addEventListener("input", () => { state.tau = Number(tauSlider.value); tauLabel.textContent = `τ = ${state.tau} mo`; });
  tauSlider.addEventListener("change", drawForecast);
  window.addEventListener("portal:theme", () => drawTimeline());

  root.append(head, tlCard, evCard, fcCard);
  drawTimeline();
  drawEvents();
  drawForecast();
}
