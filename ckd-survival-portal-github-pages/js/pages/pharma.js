/**
 * Page 6 · Pharmacology Knowledge Base — the neuro-symbolic layer (proposal
 * §5.2.3): literature-derived drug→biomarker triplets with evidence-strength
 * grades α, PK decay kernels w(Δτ) = α·exp(−λΔτ) (λ = ln2/t½), onset lags,
 * direction-locking logic penalty, shared physiology subgraph and full
 * citations. Externally validated relationships (RCTs: DAPA-CKD,
 * EMPA-KIDNEY, CREDENCE, FIDELIO-DKD, SHARP, TREAT, CHOIR…).
 */

import { ensureChronos, kb } from "../chronos.js";
import { el, icon, esc, makeChart, chartColors, fmtN, openDialog } from "../ui.js";

const ANALYTE_LABEL = {
  egfr: "eGFR", cr: "Creatinine", pro: "Proteinuria", microalb: "uACR", k: "Potassium",
  hb: "Hemoglobin", p: "Phosphorus", ca: "Calcium", alb: "Albumin", bun: "BUN",
  hba1c: "HbA1c", fbs: "FBS", na: "Sodium",
};

export async function renderPharma(root) {
  await ensureChronos();
  const KB = kb();
  root.innerHTML = "";

  const head = el(`<div class="page-head">
    <div>
      <h1 class="page-title">Page 6 · Pharmacology Knowledge Base</h1>
      <p class="page-desc">${esc(KB.meta.title)} — v${esc(KB.meta.version)}. Qualitative drug–biomarker relations from drug labeling,
        DrugBank-style resources and curated nephrology reviews are converted into <b>evidence-strength-graded,
        pharmacokinetically decaying dynamic edge weights</b> that gate graph message passing.</p>
    </div>
    <div class="head-actions"><span class="badge badge-mono">${KB.triplets.length} triplets · ${KB.physiology.length} physiology edges</span></div>
  </div>`);

  /* ---------- rubric ---------- */
  const rubric = el(`<div class="card"><div class="card-head">
      <h3 class="card-title">${icon("book")} Evidence-strength grading rubric (fixed in advance)</h3>
      <p class="card-desc">${esc(KB.rubric.description)}</p>
    </div><div class="card-pad" style="padding-top:0.2rem;">
      <div class="stat-grid stat-grid-4">
        ${KB.rubric.grades.map((g) => `
          <div class="stat" style="text-align:left;"><div class="stat-lbl"><span class="badge grade-${g.grade}">Grade ${g.grade}</span> α = ${esc(g.alpha)}</div>
          <p class="xsmall muted" style="margin:0.35rem 0 0;">${esc(g.criteria)}</p></div>`).join("")}
      </div>
      <div class="row small muted" style="margin-top:0.8rem;gap:1.5rem;flex-wrap:wrap;">
        ${KB.rubric.halfLifeClasses.map((h) => `<span><b>${esc(h.cls)}</b> (${esc(h.range)}): ${esc(h.examples)}</span>`).join("")}
      </div>
      <div class="card card-accent" style="margin-top:0.9rem;"><div class="card-pad">
        <p class="small" style="margin:0;"><b>Logic-derived penalty</b> (λ<sub>logic</sub> = ${KB.rubric.logicPenalty.lambda}): ${esc(KB.rubric.logicPenalty.text)}</p>
      </div></div>
    </div></div>`);

  /* ---------- kernel explorer ---------- */
  const sel = el(`<select class="input" aria-label="Triplet">
    ${KB.triplets.map((t, i) => `<option value="${i}">${t.drugClass} → ${ANALYTE_LABEL[t.analyte] ?? t.analyte} (grade ${t.grade})</option>`).join("")}
  </select>`);
  const kernelCard = el(`<div class="card">
    <div class="card-head row-between">
      <div><h3 class="card-title">${icon("pill")} PK decay kernel w(Δτ) = α · exp(−λΔτ)</h3>
        <p class="card-desc">λ = ln2 / t½ from the drug's effective pharmacodynamic half-life class; onset-lag and ramp terms model delayed pharmacodynamic effects.</p></div>
      <div class="toolbar"><label class="xsmall muted">triplet</label></div>
    </div>
    <div class="card-pad" style="padding-top:0;">
      <div class="chart-box chart-h-260"><canvas id="ch-kernel"></canvas></div>
      <div class="row small muted" style="margin-top:0.4rem;gap:1.2rem;flex-wrap:wrap;" data-kernel-stats></div>
    </div>
  </div>`);
  kernelCard.querySelector(".toolbar").appendChild(sel);

  function drawKernel() {
    const t = KB.triplets[Number(sel.value)];
    const c = chartColors();
    const smooth = (x) => x * x * (3 - 2 * x);
    const STOP_AT = 8; // illustrative discontinuation marker
    const pts = [];
    for (let d = 0; d <= 36; d += 0.25) {
      let w;
      if (d <= t.onsetLagMonths) w = 0;                                   // onset lag
      else if (d <= t.onsetLagMonths + t.rampMonths) w = smooth((d - t.onsetLagMonths) / t.rampMonths) * t.alpha; // ramp
      else if (d <= STOP_AT) w = t.alpha;                                 // steady state on therapy
      else w = t.alpha * Math.exp(-t.lambdaPerMonth * (d - STOP_AT));     // PK washout after stop
      pts.push({ x: d, y: w });
    }
    const markers = [
      { x: t.onsetLagMonths, y: 0, label: "onset lag" },
      { x: STOP_AT, y: t.alpha, label: "discontinuation" },
    ];
    makeChart("ch-kernel", {
      type: "line",
      data: {
        datasets: [
          { label: `w(Δτ) — ${t.drugClass} → ${ANALYTE_LABEL[t.analyte]}`, data: pts, borderColor: c.c1, borderWidth: 2, pointRadius: 0, fill: true, backgroundColor: "rgba(8,141,132,0.10)", tension: 0.15 },
          { label: "Event markers", data: markers, showLine: false, pointStyle: "rectRot", pointRadius: 5, backgroundColor: c.c2 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 250 },
        scales: {
          x: { type: "linear", title: { display: true, text: "Δτ — months since initiation; after the marker, months since discontinuation (washout)" }, max: 36 },
          y: { min: 0, max: 1, title: { display: true, text: "Edge weight" } },
        },
        plugins: { tooltip: { filter: (it) => it.datasetIndex === 0, callbacks: { label: (it) => ` w = ${fmtN(it.parsed.y, 3)} @ Δτ ${fmtN(it.parsed.x, 1)} mo` } } },
      },
    });
    kernelCard.querySelector("[data-kernel-stats]").innerHTML = `
      <span>grade <b class="grade-${t.grade}">${t.grade}</b> · α = <b>${t.alpha.toFixed(2)}</b></span>
      <span>PD t½ = <b>${t.pdHalfLifeDays} d</b> → λ = <b>${t.lambdaPerMonth.toFixed(3)}</b> /mo</span>
      <span>onset lag <b>${t.onsetLagMonths} mo</b> · ramp <b>${t.rampMonths} mo</b></span>
      <span>direction <b>${t.direction < 0 ? "decreases" : t.direction > 0 ? "increases" : "no direction"}</b> ${t.directionLocked ? "(logic-locked)" : ""}</span>
      <span>effect <b>${t.effect !== null ? t.effect : "—"} ${esc(t.effectUnit)}</b></span>`;
  }
  sel.addEventListener("change", drawKernel);

  /* ---------- triplet table ---------- */
  const classFilter = el(`<select class="input" aria-label="Drug class">
    <option value="any">All drug classes</option>
    ${[...new Set(KB.triplets.map((t) => t.drugClass))].map((d) => `<option>${esc(d)}</option>`).join("")}
  </select>`);
  const gradeFilter = el(`<select class="input" aria-label="Grade">
    <option value="any">All grades</option>
    ${["A", "B", "C"].map((g) => `<option>${g}</option>`).join("")}
  </select>`);
  const tableCard = el(`<div class="card">
    <div class="card-head row-between">
      <div><h3 class="card-title">${icon("table")} Knowledge base — drug → biomarker triplets</h3>
        <p class="card-desc">Click a row for the full note and citations. Near-zero priors (grade C, α ≈ 0.05-0.10) demonstrate graceful degradation where the literature is silent.</p></div>
      <div class="toolbar"><label class="xsmall muted">class</label><label class="xsmall muted">grade</label></div>
    </div>
    <div class="card-pad" style="padding-top:0;">
      <div class="table-scroll" style="max-height:34rem;"><table class="plain clickable" data-triplets></table></div>
    </div>
  </div>`);
  tableCard.querySelector(".toolbar").appendChild(classFilter);
  tableCard.querySelector(".toolbar").appendChild(gradeFilter);
  const tTable = tableCard.querySelector("[data-triplets]");

  function renderTable() {
    const cls = classFilter.value, gr = gradeFilter.value;
    const list = KB.triplets.filter((t) => (cls === "any" || t.drugClass === cls) && (gr === "any" || t.grade === gr));
    tTable.innerHTML = `
      <thead><tr><th>Drug class</th><th>Biomarker</th><th>Direction</th><th>Effect</th><th>Grade</th><th>α</th><th>PD t½</th><th>λ /mo</th><th>Onset</th><th>Sources</th></tr></thead>
      <tbody>${list.map((t) => `
        <tr data-tid="${t.id}" title="Open details">
          <td class="strong">${esc(t.drugClass)}</td>
          <td>${esc(ANALYTE_LABEL[t.analyte] ?? t.analyte)}</td>
          <td class="${t.direction < 0 ? "sig" : t.direction > 0 ? "warn" : "muted"}">${t.direction < 0 ? "▼ decreases" : t.direction > 0 ? "▲ increases" : "— none"}</td>
          <td class="muted small">${t.effect !== null ? esc(String(t.effect)) + " " + esc(t.effectUnit) : "—"}</td>
          <td><span class="badge grade-${t.grade}">${t.grade}</span></td>
          <td class="num">${t.alpha.toFixed(2)}</td>
          <td class="num">${t.pdHalfLifeDays} d</td>
          <td class="num muted">${t.lambdaPerMonth.toFixed(3)}</td>
          <td class="num muted">${t.onsetLagMonths} mo</td>
          <td class="muted">${t.sources.length}</td>
        </tr>`).join("")}</tbody>`;
    tTable.querySelectorAll("tr[data-tid]").forEach((tr) =>
      tr.addEventListener("click", () => openTriplet(KB.triplets.find((x) => x.id === tr.dataset.tid))));
  }
  classFilter.addEventListener("change", renderTable);
  gradeFilter.addEventListener("change", renderTable);

  function openTriplet(t) {
    openDialog(
      `${esc(t.drugClass)} → ${esc(ANALYTE_LABEL[t.analyte] ?? t.analyte)}`,
      `Grade ${t.grade} · α = ${t.alpha.toFixed(2)} · PD t½ ${t.pdHalfLifeDays} d · λ = ${t.lambdaPerMonth.toFixed(3)} /mo · onset lag ${t.onsetLagMonths} mo · ramp ${t.rampMonths} mo · direction ${t.direction < 0 ? "decreases" : t.direction > 0 ? "increases" : "none"}${t.directionLocked ? " (logic-locked)" : ""}`,
      `
      <p class="small">${t.effect !== null ? `<b>Effect:</b> ${esc(String(t.effect))} ${esc(t.effectUnit)}. ` : ""}${esc(t.note)}</p>
      ${t.slopeMultiplier ? `<p class="small"><b>eGFR slope multiplier while fully active:</b> ${t.slopeMultiplier} (decline slows to ${Math.round((1 - t.slopeMultiplier) * 100)}% of untreated slope)${t.acuteDip ? `; acute reversible dip ≈ ${Math.round(Math.abs(t.acuteDip) * 100)}%` : ""}.</p>` : ""}
      <p class="small strong" style="margin-top:0.7rem;">Sources (${t.sources.length})</p>
      <ul class="list-plain small muted">${t.sources.map((s) => `
        <li>${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener" class="sig">${esc(s.name)}</a>` : `<b>${esc(s.name)}</b>`} <span class="xsmall">[${esc(s.kind)}]</span><br /><span class="xsmall">${esc(s.cite)}</span></li>`).join("")}</ul>
      `
    );
  }

  /* ---------- physiology subgraph ---------- */
  const physioCard = el(`<div class="card"><div class="card-head">
      <h3 class="card-title">${icon("share")} Shared physiology subgraph (analyte ↔ analyte)</h3>
      <p class="card-desc">Strengths are Pearson correlations estimated on the 500-patient cohort at build time — data-derived edges complement the literature-derived pharmacological edges.</p>
    </div><div class="card-pad" style="padding-top:0.2rem;">
      <div class="table-scroll" style="max-height:22rem;"><table class="plain">
        <thead><tr><th>Edge</th><th>Coupling</th><th>Cohort Pearson r</th></tr></thead>
        <tbody>${KB.physiology.map((p) => `
          <tr><td class="strong">${esc(ANALYTE_LABEL[p.a] ?? p.a)} ↔ ${esc(ANALYTE_LABEL[p.b] ?? p.b)}</td>
            <td class="muted">${esc(p.desc)}</td>
            <td class="num ${Math.abs(p.cohortPearson) > 0.4 ? "sig" : "muted"}">${p.cohortPearson.toFixed(3)}</td></tr>`).join("")}</tbody>
      </table></div>
    </div></div>`);

  /* ---------- ablation note ---------- */
  const ablCard = el(`<div class="card"><div class="card-head">
      <h3 class="card-title">${icon("info")} Why the knowledge layer matters (Aim 1 validation)</h3></div>
    <div class="card-pad" style="padding-top:0.2rem;">
      <p class="small muted">Removing or randomizing the pharmacological channel must measurably degrade the current-state tracker on
        medication-dense subpopulations (proposal §5.2.4). The live demonstration runs on the Validation page: the gated
        CHRONOS-CKD head is compared against a knowledge-free ablation of the same head.</p>
      <p class="small muted">Where the literature is silent the mechanism degrades gracefully: e.g. <b>sevelamer → calcium</b>
        (α = 0.05) and <b>statin → eGFR</b> (α = 0.10, SHARP showed no significant kidney-function effect) receive
        near-zero prior strength rather than wrong-direction constraints.</p>
    </div></div>`);

  root.append(head, rubric, kernelCard, tableCard, physioCard, ablCard);
  renderTable();
  drawKernel();
}
