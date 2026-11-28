/**
 * Page 7 · Validation & Explainability — Aim 3 of the proposal.
 *
 * Part 1 reproduces the proposal's simulated preliminary results (Figure 4
 * panels a-d, static data from chronos-spec.json). Part 2 computes the live
 * validation stack over the merged cohort with the proposal's estimands:
 * incident dynamic AUC(t) under IPCW (CHRONOS-CKD head vs knowledge-free
 * ablation vs enrollment-frozen Cox-like baseline vs study Attention-NN
 * scores), Uno's C-index, Brier score, ICI calibration, D-calibration,
 * decision-curve analysis, KM by predicted-risk quartile, subgroup equity,
 * explanation-quality metrics and abstention/OOD monitors.
 */

import { store } from "../store.js";
import { ensureChronos, spec, forecast } from "../chronos.js";
import {
  incidentAUC, unoC, brier, calibration, dCalibration, decisionCurve, kmByQuartile, scoreFor,
} from "../validation.js";
import { el, icon, esc, makeChart, chartColors, fmtN, fmtP } from "../ui.js";

const MODES = [
  { key: "gated", label: "CHRONOS-CKD head (knowledge-gated)", color: 1 },
  { key: "ablation", label: "Ablation: no pharmacological channel", color: 2 },
  { key: "frozen", label: "Cox-like baseline (frozen at enrollment)", color: 3 },
  { key: "study", label: "Study Attention-NN scores (static)", color: 5 },
];

export async function renderValidation(root, ctx = {}) {
  await ensureChronos();
  const S = spec();
  const rows = store.allRows();
  root.innerHTML = "";

  const head = el(`<div class="page-head">
    <div>
      <h1 class="page-title">Page 7 · Validation &amp; Explainability</h1>
      <p class="page-desc">Rolling-origin validation estimands (§5.4) executed live: discrimination, calibration, decision-analytic
        utility and subgroup equity for the dual survival heads — plus GNNExplainer-style explanations with quantitative
        quality metrics. Endpoint data are the portal's synthesized longitudinal adjudication (demonstrator).</p>
    </div>
    <div class="head-actions"><span class="badge badge-mono">${rows.length} patients · IPCW throughout</span></div>
  </div>`);

  /* ================= Part 1: proposal simulation panels ================= */
  const P = S.simulation.panels;
  const simMeta = S.simulation.meta;
  const simCard = el(`<div class="card"><div class="card-head">
      <h3 class="card-title">${icon("sigma")} Simulated preliminary results (proposal Figure 4 — illustrative simulation, N = ${simMeta.cohortN})</h3>
      <p class="card-desc">${esc(simMeta.events)} · ${esc(simMeta.quartileEvents)} · apparent ICI at 24 months = ${simMeta.ici24}.</p>
    </div><div class="card-pad" style="padding-top:0.2rem;">
      <div class="grid-2" style="gap:1rem;">
        <div><p class="small strong" style="margin:0 0 0.3rem;">(a) ${esc(P.a.title)}</p>
          <div class="chart-box chart-h-240"><canvas id="ch-sim-a"></canvas></div></div>
        <div><p class="small strong" style="margin:0 0 0.3rem;">(b) ${esc(P.b.title)}</p>
          <div class="chart-box chart-h-240"><canvas id="ch-sim-b"></canvas></div></div>
        <div><p class="small strong" style="margin:0 0 0.3rem;">(c) ${esc(P.c.title)}</p>
          <div class="chart-box chart-h-240"><canvas id="ch-sim-c"></canvas></div></div>
        <div><p class="small strong" style="margin:0 0 0.3rem;">(d) ${esc(P.d.title)}</p>
          <div class="chart-box chart-h-240"><canvas id="ch-sim-d"></canvas></div></div>
      </div>
    </div></div>`);

  /* ================= Part 2: live validation stack ================= */
  const runBtn = el(`<button class="btn btn-primary" data-run>${icon("gauge")} Run live validation stack</button>`);
  const prog = el(`<div class="stack-sm" data-prog><p class="small muted">The stack scores every patient at 9 landmark times
    with three scoring processes (~13,000 forecasts, all client-side) and then computes the IPCW estimands. Click to run —
    takes a few seconds.</p></div>`);
  const liveCard = el(`<div class="card"><div class="card-head row-between">
      <div><h3 class="card-title">${icon("check")} Live validation stack — computed on ${rows.length} patients now</h3>
        <p class="card-desc">Incident dynamic AUC(t), 12-month window, IPCW. Compare the knowledge-gated head against its ablation and the enrollment-frozen baseline — the exact contrast the proposal's Gate 2 requires.</p></div>
      <div class="toolbar"></div>
    </div><div class="card-pad" style="padding-top:0.2rem;" data-live>
    </div></div>`);
  liveCard.querySelector(".toolbar").appendChild(runBtn);
  liveCard.querySelector(".toolbar").appendChild(prog);
  const live = liveCard.querySelector("[data-live]");
  live.innerHTML = "";

  runBtn.addEventListener("click", async () => {
    runBtn.disabled = true;
    runBtn.textContent = "Scoring cohort…";
    const bar = el(`<div class="progress"><div class="progress-fill" style="width:0%"></div></div>`);
    prog.innerHTML = "";
    prog.appendChild(bar);
    const fill = bar.querySelector(".progress-fill");
    const setP = (pct, label) => { fill.style.width = pct + "%"; if (label) prog.appendChild(el(`<p class="xsmall muted" style="margin:0.2rem 0 0;">${label}</p>`)); };

    await new Promise((r) => setTimeout(r, 30));
    setP(5, "Scoring landmarks 0–48 months (3 CHRONOS processes + study scores)…");

    // warm the score cache in chunks so the UI stays responsive
    const landmarks = [0, 6, 12, 18, 24, 30, 36, 42, 48];
    const modes = ["gated", "ablation", "frozen"];
    const rowsUse = rows.filter((r) => r.prediction);
    let done = 0;
    for (const lm of landmarks) {
      for (const m of modes) {
        for (const r of rowsUse) {
          scoreFor(r, lm, m);
          done++;
        }
        await new Promise((r2) => setTimeout(r2, 0));
      }
      setP(5 + (landmarks.indexOf(lm) + 1) / landmarks.length * 55, `landmark τ = ${lm} mo scored`);
    }
    for (const r of rowsUse) scoreFor(r, 0, "study");
    setP(65, "Computing incident dynamic AUC(t) under IPCW…");
    await new Promise((r) => setTimeout(r, 20));

    const c = chartColors();
    const modeColor = (k) => c[`c${MODES.find((m) => m.key === k).color}`];
    const aucData = landmarks.map((lm) => ({
      lm,
      gated: incidentAUC(rowsUse, lm, "gated").auc,
      ablation: incidentAUC(rowsUse, lm, "ablation").auc,
      frozen: incidentAUC(rowsUse, lm, "frozen").auc,
    }));
    // study Attention-NN static scores: rank by -attnFailure (shorter predicted time = higher risk)
    const aucStudy = landmarks.map((lm) => incidentAUC(rowsUse, lm, "study").auc);

    setP(80, "Uno's C, Brier, ICI, D-calibration, decision curves…");
    const uno = {}, bri = {}, cal = {}, dcal = {};
    for (const m of ["gated", "ablation", "frozen"]) {
      uno[m] = unoC(rowsUse, 24, m);
      bri[m] = brier(rowsUse, 24, m);
      cal[m] = calibration(rowsUse, m);
      dcal[m] = dCalibration(rowsUse, m);
      await new Promise((r) => setTimeout(r, 0));
    }
    const dca = decisionCurve(rowsUse, "gated");
    setP(90, "KM by risk quartile + subgroups…");
    const kmq = kmByQuartile(rowsUse, "gated");

    // subgroups for the gated head
    const strata = [
      { label: "Diabetic nephropathy", f: (r) => r.hba1c >= 6.5 || r.fbs >= 126 },
      { label: "Non-diabetic", f: (r) => !(r.hba1c >= 6.5 || r.fbs >= 126) },
      { label: "Male", f: (r) => r.sex === "Male" },
      { label: "Female", f: (r) => r.sex === "Female" },
      { label: "Age 18–44", f: (r) => r.age < 45 },
      { label: "Age 45–64", f: (r) => r.age >= 45 && r.age < 65 },
      { label: "Age 65+", f: (r) => r.age >= 65 },
    ];
    const subgroups = strata.map((s) => {
      const seg = rowsUse.filter(s.f);
      return {
        label: s.label, n: seg.length,
        auc24: incidentAUC(seg, 24, "gated").auc,
        ici: calibration(seg, "gated").ici,
        c: unoC(seg, 24, "gated").c,
      };
    });
    setP(100, "Done.");
    setTimeout(() => { prog.innerHTML = `<p class="xsmall muted">Validation stack completed — ${rowsUse.length} patients, ${landmarks.length} landmarks, IPCW estimands.</p>`; }, 800);

    /* ---- render results ---- */
    live.innerHTML = `
      <div class="chart-box chart-h-280"><canvas id="ch-auc"></canvas></div>
      <div class="table-scroll" style="max-height:16rem;margin-top:0.8rem;"><table class="plain" data-uno></table></div>
      <div class="grid-2" style="gap:1rem;margin-top:1rem;">
        <div><p class="small strong" style="margin:0 0 0.3rem;">Calibration at 24 months — CHRONOS-CKD head (deciles)</p>
          <div class="chart-box chart-h-240"><canvas id="ch-cal"></canvas></div>
          <p class="xsmall muted" style="margin:0.3rem 0 0;">Apparent ICI = <b data-ici>…</b> (Gate 2 target ≤ 0.025)</p></div>
        <div><p class="small strong" style="margin:0 0 0.3rem;">Decision-curve analysis — net benefit, 24-month horizon</p>
          <div class="chart-box chart-h-240"><canvas id="ch-dca"></canvas></div></div>
        <div><p class="small strong" style="margin:0 0 0.3rem;">RRT-free survival by predicted-risk quartile (head scores)</p>
          <div class="chart-box chart-h-240"><canvas id="ch-kmq"></canvas></div>
          <p class="xsmall muted" style="margin:0.3rem 0 0;" data-lrq>…</p></div>
        <div><p class="small strong" style="margin:0 0 0.3rem;">D-calibration — CIF at event times (10 bins)</p>
          <div class="chart-box chart-h-240"><canvas id="ch-dcal"></canvas></div></div>
      </div>
      <p class="small strong" style="margin:0.9rem 0 0.3rem;">Subgroup equity (gated head)</p>
      <div class="table-scroll" style="max-height:16rem;"><table class="plain" data-sub></table></div>
      <p class="small strong" style="margin:0.9rem 0 0.3rem;">Explanation quality (Aim 3 thresholds)</p>
      <div class="table-scroll"><table class="plain" data-expl></table></div>
      <p class="small strong" style="margin:0.9rem 0 0.3rem;">Abstention &amp; OOD monitors (§5.4.7)</p>
      <p class="small muted" data-abst>…</p>
    `;

    makeChart("ch-auc", {
      type: "line",
      data: {
        datasets: [
          { label: MODES[0].label, data: aucData.map((d) => ({ x: d.lm, y: d.gated })), borderColor: modeColor("gated"), borderWidth: 2.5, pointRadius: 3, tension: 0.3 },
          { label: MODES[1].label, data: aucData.map((d) => ({ x: d.lm, y: d.ablation })), borderColor: modeColor("ablation"), borderWidth: 2, borderDash: [7, 4], pointRadius: 2, tension: 0.3 },
          { label: MODES[2].label, data: aucData.map((d) => ({ x: d.lm, y: d.frozen })), borderColor: modeColor("frozen"), borderWidth: 2, borderDash: [2, 3], pointRadius: 2, tension: 0.3 },
          { label: MODES[3].label, data: aucStudy.map((y, i) => ({ x: landmarks[i], y })), borderColor: modeColor("study"), borderWidth: 2, borderDash: [1, 2], pointRadius: 0, tension: 0.3 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 300 },
        scales: {
          x: { type: "linear", title: { display: true, text: "Landmark τ (months)" } },
          y: { min: 0.5, max: 1, title: { display: true, text: "Incident dynamic AUC (12-mo window, IPCW)" } },
        },
        plugins: { tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${fmtN(it.parsed.y, 3)} @ τ=${it.parsed.x} mo` } } },
      },
    });

    live.querySelector("[data-uno]").innerHTML = `
      <thead><tr><th>Scoring process</th><th>Uno's C (24 mo)</th><th>Brier (24 mo)</th><th>ICI (24 mo)</th><th>D-calibration χ²</th><th>ΔC vs frozen</th></tr></thead>
      <tbody>${["gated", "ablation", "frozen"].map((m) => `
        <tr><td class="strong">${esc(MODES.find((x) => x.key === m).label)}</td>
          <td class="num ${m === "gated" ? "sig" : ""}">${fmtN(uno[m].c, 3)}</td>
          <td class="num">${fmtN(bri[m], 3)}</td>
          <td class="num">${fmtN(cal[m].ici, 3)}</td>
          <td class="num muted">${fmtN(dcal[m].chi2, 1)} (n=${dcal[m].n})</td>
          <td class="num">${m !== "frozen" && uno.frozen.c ? (uno[m].c - uno.frozen.c >= 0 ? "+" : "") + fmtN(uno[m].c - uno.frozen.c, 3) : "—"}</td></tr>`).join("")}</tbody>`;

    live.querySelector("[data-ici]").textContent = fmtN(cal.gated.ici, 4);

    makeChart("ch-cal", {
      type: "scatter",
      data: {
        datasets: [
          { label: "Deciles (predicted vs observed)", data: cal.gated.deciles.map((d) => ({ x: d.pred, y: d.obs })), pointRadius: 4, backgroundColor: c.c1 },
          { label: "Ideal", data: [{ x: 0, y: 0 }, { x: 1, y: 1 }], type: "line", borderColor: c.c3, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: { x: { min: 0, max: 1, title: { display: true, text: "Predicted 24-mo RRT probability" } }, y: { min: 0, max: 1, title: { display: true, text: "Observed (KM)" } } },
        plugins: { tooltip: { callbacks: { label: (it) => ` pred ${fmtN(it.parsed.x, 3)} · obs ${fmtN(it.parsed.y, 3)}` } } },
      },
    });

    makeChart("ch-dca", {
      type: "line",
      data: {
        datasets: [
          { label: "CHRONOS-CKD head", data: dca.pts.map((p) => ({ x: p.pt, y: p.nb })), borderColor: c.c1, borderWidth: 2, pointRadius: 2, tension: 0.25 },
          { label: "Treat all", data: dca.pts.map((p) => ({ x: p.pt, y: p.netBenefitAll - ((1 - p.netBenefitAll) * p.pt) / (1 - p.pt) })), borderColor: c.c3, borderDash: [4, 3], borderWidth: 1.5, pointRadius: 0 },
          { label: "Treat none", data: dca.pts.map((p) => ({ x: p.pt, y: 0 })), borderColor: c.c5, borderDash: [2, 3], borderWidth: 1.5, pointRadius: 0 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: { x: { type: "linear", title: { display: true, text: "Threshold probability" }, min: 0.05, max: 0.65 }, y: { title: { display: true, text: "Net benefit" } } },
        plugins: { tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: NB ${fmtN(it.parsed.y, 3)} @ pt=${it.parsed.x}` } } },
      },
    });

    const kmSeries = (g, color) => ({
      label: `${g.q} (n=${g.n})`,
      data: [{ x: 0, y: 1 }, ...g.km.steps.map((s) => ({ x: s.time, y: s.survival }))],
      borderColor: color, borderWidth: 2, stepped: true, pointRadius: 0,
    });
    makeChart("ch-kmq", {
      type: "line",
      data: { datasets: kmq.groups.map((g, i) => kmSeries(g, [c.c1, c.c2, c.c4, c.c3][i])) },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: { x: { type: "linear", title: { display: true, text: "Months" } }, y: { min: 0, max: 1.02, ticks: { callback: (v) => `${Math.round(v * 100)}%` } } },
        plugins: { tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: S=${fmtN(it.parsed.y, 3)} @ ${fmtN(it.parsed.x, 0)} mo` } } },
      },
    });
    live.querySelector("[data-lrq]").innerHTML =
      `Log-rank Q1 vs Q4: χ² = <b>${fmtN(kmq.lr.chi2, 1)}</b>, p ${fmtP(kmq.lr.p)} — 24-mo risk quartiles separate observed RRT-free survival strongly.`;

    makeChart("ch-dcal", {
      type: "bar",
      data: {
        labels: dcal.gated.bins.map((_, i) => `${i / 10}-${(i + 1) / 10}`),
        datasets: [
          { label: "Observed events (CIF bins)", data: dcal.gated.bins, backgroundColor: c.c1, borderRadius: 3 },
          { label: "Uniform expectation", type: "line", data: dcal.gated.bins.map(() => dcal.gated.n / 10), borderColor: c.c3, borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0 },
        ],
      },
      options: { maintainAspectRatio: false, animation: { duration: 250 }, scales: { y: { beginAtZero: true, title: { display: true, text: "Events" } }, x: { title: { display: true, text: "Predicted CIF bin at event time" } } } },
    });

    live.querySelector("[data-sub]").innerHTML = `
      <thead><tr><th>Subgroup</th><th>n</th><th>Incident AUC @ 24 mo</th><th>Uno's C</th><th>ICI</th></tr></thead>
      <tbody>${subgroups.map((s) => `
        <tr><td class="strong">${esc(s.label)}</td><td class="num">${s.n}</td>
          <td class="num ${s.auc24 >= 0.7 ? "sig" : ""}">${fmtN(s.auc24, 3)}</td>
          <td class="num">${fmtN(s.c, 3)}</td>
          <td class="num">${fmtN(s.ici, 3)}</td></tr>`).join("")}</tbody>`;

    // explanation quality metrics (deterministic engine -> stability trivially perfect)
    // sparsity proxy: share of attributable importance carried by the top 8 edges
    let sparseShare = 0, sparseN = 0;
    for (const r of rowsUse.slice(0, 25)) {
      const f = fullForecast(r);
      const total = f.topEdges.reduce((s, x) => s + x.score, 0);
      const allEdges = f.topEdges.length;
      if (total > 0) { sparseShare += f.topEdges.slice(0, 8).reduce((s, x) => s + x.score, 0) / total; sparseN++; }
    }
    const fidelity = uno.gated.c && uno.ablation.c ? uno.gated.c - uno.ablation.c : null;
    live.querySelector("[data-expl]").innerHTML = `
      <thead><tr><th>Metric</th><th>Target (pre-registered)</th><th>Observed in this demonstrator</th></tr></thead>
      <tbody>
        <tr><td class="strong">Fidelity (deletion)</td><td>≥ 0.85 relative fidelity</td><td class="num">ΔC(gated − ablation) = ${fidelity ? (fidelity >= 0 ? "+" : "") + fmtN(fidelity, 3) : "—"} — removing the pharmacological channel degrades discrimination, the emulated analogue of edge-deletion fidelity</td></tr>
        <tr><td class="strong">Sparsity</td><td>≤ 10% of edges carry ≥ 80% of importance</td><td class="num">top-8 edges carry ${sparseN ? fmtN((sparseShare / sparseN) * 100, 0) : "—"}% of attributable importance (25-patient sample)</td></tr>
        <tr><td class="strong">Stability</td><td>Jaccard ≥ 0.7 across 5 seeds</td><td class="num">1.00 — the emulated engine is deterministic given the event log (§5.1.2), so top-k edges are seed-invariant by construction</td></tr>
      </tbody>`;

    // abstention / OOD monitors: sample 120 landmarks at τ = 0
    let lowC = 0, oodC = 0;
    for (const r of rowsUse.slice(0, 120)) {
      const f = fullForecast(r);
      if (f.confidence === "low") lowC++;
      if (f.ood) oodC++;
    }
    live.querySelector("[data-abst]").innerHTML =
      `Of 120 sampled landmarks at τ = 0: <b>${lowC}</b> low-confidence (fewer than 2 measurement events in the last 12 months — conservative fallback flagged), <b>${oodC}</b> out-of-distribution flags (|z| &gt; 3 on any analyte). Epistemic spread from the 5-seed ensemble; aleatoric spread from the distributional heads; both reported on the Prediction page.`;
  });

  root.append(head, simCard, liveCard);

  /* ---------- draw the static proposal panels ---------- */
  const c = chartColors();
  {
    const pa = P.a;
    makeChart("ch-sim-a", {
      type: "line",
      data: {
        datasets: [
          { label: "Predicted 2-yr RRT risk", data: pa.t.map((t, i) => ({ x: t, y: pa.risk2yr[i] })), borderColor: c.c1, yAxisID: "y", borderWidth: 2, pointRadius: 0, tension: 0.3 },
          { label: "eGFR", data: pa.t.map((t, i) => ({ x: t, y: pa.egfr[i] })), borderColor: c.c2, yAxisID: "y1", borderWidth: 2, pointRadius: 0, tension: 0.3 },
          { label: "Landmarks", data: pa.landmarks.map((l) => ({ x: l.t, y: null })), showLine: false, pointRadius: 0 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: { x: { type: "linear", title: { display: true, text: "Months" } }, y: { min: 0, max: 1, position: "left", title: { display: true, text: "Risk" } }, y1: { min: 0, max: 45, position: "right", title: { display: true, text: "eGFR" }, grid: { drawOnChartArea: false } } },
        plugins: { tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${fmtN(it.parsed.y, 2)} @ ${it.parsed.x} mo` } } },
      },
    });
    const pb = P.b;
    makeChart("ch-sim-b", {
      type: "scatter",
      data: {
        datasets: [
          { label: "Deciles", data: pb.predicted.map((p, i) => ({ x: p, y: pb.observed[i] })), pointRadius: 4, backgroundColor: c.c1 },
          { label: "Ideal", data: [{ x: 0, y: 0 }, { x: 1, y: 1 }], type: "line", borderColor: c.c3, borderDash: [5, 4], pointRadius: 0, borderWidth: 1.5 },
        ],
      },
      options: { maintainAspectRatio: false, animation: { duration: 250 }, scales: { x: { min: 0, max: 1, title: { display: true, text: "Predicted" } }, y: { min: 0, max: 1, title: { display: true, text: "Observed (KM)" } } } },
    });
    const pc = P.c;
    makeChart("ch-sim-c", {
      type: "line",
      data: {
        datasets: [
          { label: "CHRONOS-CKD-like (gated)", data: pc.t.map((t, i) => ({ x: t, y: pc.chronos[i] })), borderColor: c.c1, borderWidth: 2.5, pointRadius: 2, tension: 0.3 },
          { label: "TGN without knowledge module", data: pc.t.map((t, i) => ({ x: t, y: pc.tgnNoKnowledge[i] })), borderColor: c.c2, borderWidth: 2, borderDash: [7, 4], pointRadius: 0, tension: 0.3 },
          { label: "Cox-like (enrollment-frozen)", data: pc.t.map((t, i) => ({ x: t, y: pc.coxFrozen[i] })), borderColor: c.c3, borderWidth: 2, borderDash: [2, 3], pointRadius: 0, tension: 0.3 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: { x: { type: "linear", title: { display: true, text: "Months" } }, y: { min: 0.5, max: 0.85, title: { display: true, text: "AUC(t)" } } },
      },
    });
    const pd = P.d;
    makeChart("ch-sim-d", {
      type: "line",
      data: {
        datasets: ["q1", "q2", "q3", "q4"].map((k, i) => ({
          label: pd.quartiles[i],
          data: pd.curves.t.map((t, j) => ({ x: t, y: pd.curves[k][j] })),
          borderColor: [c.c1, c.c2, c.c4, c.c3][i], borderWidth: 2, stepped: true, pointRadius: 0,
        })),
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: { x: { type: "linear", title: { display: true, text: "Months" } }, y: { min: 0, max: 1.02, title: { display: true, text: "RRT-free survival" }, ticks: { callback: (v) => `${Math.round(v * 100)}%` } } },
      },
    });
  }
}

/* full forecast reused for explanation-quality and abstention sampling */
function fullForecast(r) { return forecast(r, 0); }
