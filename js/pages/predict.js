/**
 * Page 4 · Prediction Platform — enter a new patient profile and receive
 * time-to-kidney-failure and time-to-transplant from each of the five
 * learning models. The Attention NN is computed architecture-faithfully;
 * RSF / GB / NN use calibrated kNN surrogates over the study's published
 * predictions. All inference runs locally in the browser.
 */

import { store } from "../store.js";
import { MODELS } from "../columns.js";
import { ensureReady, predictAll, rowToPool } from "../engine.js";
import { ensureChronos, forecast, setPortalMeds } from "../chronos.js";
import { MED_CLASSES, computeMedEffect, applyMedEffect, PDC } from "../med-effect.js";
import { el, icon, esc, toast, makeChart, chartColors, fmtN } from "../ui.js";

const FIELDS = [
  { key: "sex", label: "Sex", unit: "", def: "Male" },
  { key: "age", label: "Age", unit: "years", def: "64" },
  { key: "egfr", label: "eGFR", unit: "mL/min/1.73m²", def: "28.0", hint: "primary driver of the base median" },
  { key: "microalb", label: "MicroAlbumin", unit: "mg/L", def: "180.0", hint: "log₁₀-transformed by the models" },
  { key: "bun", label: "BUN", unit: "mg/dL", def: "34.0" },
  { key: "ca", label: "Calcium", unit: "mg/dL", def: "8.9" },
  { key: "p", label: "Phosphorus", unit: "mg/dL", def: "4.7" },
  { key: "alb", label: "Albumin", unit: "g/dL", def: "3.4" },
  { key: "cr", label: "Creatinine", unit: "mg/dL", def: "2.5" },
  { key: "hb", label: "Hemoglobin", unit: "g/dL", def: "11.2" },
  { key: "k", label: "Potassium", unit: "mEq/L", def: "4.7" },
  { key: "pro", label: "Proteinuria", unit: "g/24h", def: "1.5", hint: "0 allowed" },
];

let metricsJson = null;
let prospectCounter = 0;

export async function renderPredict(root) {
  if (!metricsJson) metricsJson = await fetch("data/metrics.json").then((r) => r.json());
  await ensureReady();
  await ensureChronos();

  root.innerHTML = "";

  /* ---------- head ---------- */
  const head = el(`<div class="page-head">
    <div>
      <h1 class="page-title">Page 4 · Prediction Platform</h1>
      <p class="page-desc">Enter the 12 model-input features of a new patient. Every learning model returns its own
        predicted <b>time to kidney failure</b> and <b>time to transplant</b> (months).</p>
    </div>
    <div class="head-actions">
      <button class="btn btn-outline btn-sm" data-example>${icon("wand")} Load example from study cohort</button>
    </div>
  </div>`);

  /* ---------- form ---------- */
  const inputs = {};
  const state = { meds: [] };
  const formCard = el(`<div class="card">
    <div class="card-head"><h3 class="card-title">${icon("userPlus")} New patient profile</h3>
      <p class="card-desc">The 12 normalized biomarker features used by all five models.</p></div>
    <div class="card-pad" style="padding-top:0.2rem;">
      <div class="form-grid form-grid-3"></div>
      <div class="med-regimen" style="margin-top:0.9rem;">
        <div class="row" style="justify-content:space-between;align-items:center;">
          <p class="small strong" style="margin:0;">${icon("pill")} Medication regimen — knowledge-aided</p>
          <button class="btn btn-ghost btn-sm" data-clear-meds hidden>clear</button>
        </div>
        <p class="xsmall muted" style="margin:0.2rem 0 0.45rem;">Optional. Adjusts <b>both</b> predicted time-to-event outputs with evidence-graded hazard
          ratios from the pharmacology KB (steady-state PK, adherence PDC = ${PDC}). None selected → raw study-model output.</p>
        <div class="toolbar" style="gap:0.35rem;flex-wrap:wrap;" data-med-chips></div>
      </div>
      <div class="right" style="margin-top:0.9rem;">
        <button class="btn btn-ghost" data-clear>Clear</button>
        <button class="btn btn-primary" data-run>${icon("brain")} Predict with all five models</button>
      </div>
    </div>
  </div>`);
  const grid = formCard.querySelector(".form-grid");

  for (const f of FIELDS) {
    const field = f.key === "sex"
      ? el(`<div class="field"><label class="lbl" for="p-${f.key}">${f.label}</label>
           <select id="p-${f.key}" class="input" aria-label="${f.label}"><option>Male</option><option>Female</option></select></div>`)
      : el(`<div class="field"><label class="lbl" for="p-${f.key}">${f.label}${f.unit ? `<span class="unit">(${f.unit})</span>` : ""}</label>
           <input id="p-${f.key}" class="input" type="number" inputmode="decimal" step="any" value="${f.def}" aria-label="${f.label}" />
           ${f.hint ? `<p class="field-hint">${f.hint}</p>` : ""}</div>`);
    inputs[f.key] = field.querySelector("input, select");
    grid.appendChild(field);
  }

  /* ---------- medication regimen chips ---------- */
  const chipsRoot = formCard.querySelector("[data-med-chips]");
  const clearMedsBtn = formCard.querySelector("[data-clear-meds]");
  let lastRun = null; // { input, result } — re-rendered when the regimen changes

  function drawMedChips() {
    chipsRoot.innerHTML = "";
    for (const m of MED_CLASSES) {
      const on = state.meds.includes(m.cls);
      const b = el(`<button type="button" class="btn ${on ? "btn-primary" : "btn-outline"} btn-sm"
        title="${esc(m.label)} · HR ${m.hr.toFixed(2)} · grade ${m.grade} · ${esc(m.trial)}"
        aria-pressed="${on}">${esc(m.label)} <span class="badge ${on ? "badge-solid" : "badge-soft"}" style="padding:0 0.35rem;font-size:0.6rem;">${m.grade}</span></button>`);
      b.addEventListener("click", () => {
        try {
          state.meds = on ? state.meds.filter((c) => c !== m.cls) : [...state.meds, m.cls];
          clearMedsBtn.hidden = state.meds.length === 0;
          drawMedChips();
          if (lastRun) renderResults(lastRun.input, lastRun.result);
        } catch (e) {
          console.error("med regimen toggle failed:", e);
          toast("Regimen error", String(e && e.message || e), true);
        }
      });
      chipsRoot.appendChild(b);
    }
  }
  drawMedChips();
  clearMedsBtn.addEventListener("click", () => {
    state.meds = [];
    clearMedsBtn.hidden = true;
    drawMedChips();
    if (lastRun) renderResults(lastRun.input, lastRun.result);
  });

  /* ---------- results ---------- */
  const results = el(`<div class="stack-sm" hidden></div>`);

  formCard.querySelector("[data-clear]").addEventListener("click", () => {
    for (const f of FIELDS) inputs[f.key].value = f.def;
    results.hidden = true;
    results.innerHTML = "";
  });

  head.querySelector("[data-example]").addEventListener("click", () => {
    const study = store.allRows().filter((r) => r.source === "study");
    const r = study[Math.floor(Math.random() * study.length)];
    const map = { sex: r.sex, age: r.age, egfr: r.egfr, microalb: r.microalb, bun: r.bun, ca: r.ca, p: r.p, alb: r.alb, cr: r.cr, hb: r.hb, k: r.k, pro: r.pro };
    for (const f of FIELDS) inputs[f.key].value = map[f.key];
    toast(`Loaded ${r.patientId}`, "A random study patient — press Predict to score this profile.");
  });

  formCard.querySelector("[data-run]").addEventListener("click", async () => {
    const btn = formCard.querySelector("[data-run]");
    btn.disabled = true;
    try {
      const input = {};
      for (const f of FIELDS) {
        const v = f.key === "sex" ? inputs.sex.value : Number(inputs[f.key].value);
        if (f.key !== "sex" && !Number.isFinite(v)) {
          toast("Invalid value", `${f.label} must be a number`, true);
          inputs[f.key].classList.add("invalid");
          return;
        }
        input[f.key] = v;
      }
      const pool = store.allRows().filter((r) => r.prediction).map(rowToPool);
      if (pool.length === 0) throw new Error("No reference predictions available");
      const result = predictAll(input, pool);
      lastRun = { input, result };
      renderResults(input, result);
    } catch (e) {
      toast("Prediction failed", String(e.message || e), true);
    } finally {
      btn.disabled = false;
    }
  });

  function renderResults(input, result) {
    const cix = (model, outcome) => {
      const row = metricsJson.find((x) => x.Model === model && x.Outcome === outcome);
      return row ? row["C-index"].toFixed(3) : null;
    };

    /* knowledge-aided medication adjustment for BOTH heads */
    const medEffect = computeMedEffect(state.meds, result.predictions.attnFailure, result.predictions.attnTransplant);
    const applied = applyMedEffect(result, medEffect);
    const preds = applied.predictions;

    const models = MODELS.map((m) => ({
      ...m,
      f: preds[`${m.key}Failure`],
      t: preds[`${m.key}Transplant`],
      fBase: result.predictions[`${m.key}Failure`],
      tBase: result.predictions[`${m.key}Transplant`],
      cF: cix(m.cKey, "Kidney Failure"),
      cT: cix(m.cKey, "Transplant"),
    }));

    /* ---------- CHRONOS-CKD dual-head forecast (Stage 5) ---------- */
    const prospect = {
      patientId: `PROSPECT-${String(++prospectCounter).padStart(3, "0")}`,
      source: "portal",
      sex: input.sex, age: input.age, egfr: input.egfr, microalb: input.microalb,
      bun: input.bun, ca: input.ca, p: input.p, alb: input.alb, cr: input.cr,
      hb: input.hb, k: input.k, pro: input.pro,
      hba1c: 6.0, fbs: 100,
      prediction: { attnFailure: preds.attnFailure, attnTransplant: preds.attnTransplant },
    };
    setPortalMeds(prospect, state.meds.length ? state.meds : null);
    const f = forecast(prospect, 0);
    const ablation24 = f.ablation24;
    const pct = (v) => (v * 100).toFixed(1) + "%";

    const medBreakdownCard = !medEffect.active ? "" : `
      <div class="card card-accent">
        <div class="card-head">
          <h3 class="card-title">${icon("pill")} Medication effect breakdown — both time-to-event heads</h3>
          <p class="card-desc">β<sub>failure</sub> = ${fmtN(medEffect.betaFailure, 3)} → time ×${medEffect.multFailure.toFixed(2)} (${medEffect.pctFailure >= 0 ? "+" : ""}${medEffect.pctFailure}%) ·
            β<sub>transplant</sub> = ${fmtN(medEffect.betaTransplant, 3)} → ×${medEffect.multTransplant.toFixed(2)} (${medEffect.pctTransplant >= 0 ? "+" : ""}${medEffect.pctTransplant}%, damped — waitlist dynamics dominate)
            ${medEffect.logicPenalty ? " · hyperkalaemia logic penalty applied (MRA + ACEi/ARB)" : ""}</p>
        </div>
        <div class="card-pad" style="padding-top:0.2rem;">
          <div class="table-scroll"><table class="plain">
            <thead><tr><th>Medication</th><th>HR (trial)</th><th>Grade</th><th>α·PDC</th><th>Δ time to failure</th><th>Δ time to transplant</th></tr></thead>
            <tbody>${medEffect.rows.map((r) => `
              <tr><td class="strong">${esc(r.label)}</td>
                <td class="num">${r.hr === 1 ? "1.00 (neutral)" : r.hr.toFixed(2)} · ${esc(r.trial)}</td>
                <td><span class="badge badge-soft">${r.grade}</span></td>
                <td class="num">${r.w.toFixed(2)}</td>
                <td class="num ${r.deltaFailureMo > 0 ? "sig" : r.deltaFailureMo < 0 ? "bad" : "muted"}">${r.contribF === null ? "—" : (r.deltaFailureMo >= 0 ? "+" : "") + r.deltaFailureMo + " mo"}</td>
                <td class="num ${r.deltaTransplantMo > 0 ? "sig" : "muted"}">${r.contribT === null ? "—" : (r.deltaTransplantMo >= 0 ? "+" : "") + r.deltaTransplantMo + " mo"}</td></tr>`).join("")}</tbody>
          </table></div>
          <p class="xsmall muted" style="margin:0.4rem 0 0;">Δ months are single-drug contributions on the Attention-NN head estimates (combined effect is multiplicative, capped at
            +40% / −40% failure and +15% / −20% transplant). Applied on top of all five models; the study models themselves are unchanged. See Page 5 for the evidence rubric.</p>
        </div>
      </div>`;

    results.innerHTML = `
      <!-- CHRONOS-CKD dual-head forecast -->
      <div class="card card-accent">
        <div class="card-head">
          <h3 class="card-title">${icon("network")} CHRONOS-CKD dual survival heads — continuous-time forecast</h3>
          <p class="card-desc">Knowledge-infused current-state tracker (Aim 2 head, Appendix B): full time-to-event distributions on a
            64-point log-spaced grid (0–60 months), competing death, 5-seed ensemble uncertainty. η = ${fmtN(f.eta, 3)} ·
            eGFR slope ${fmtN(f.slopeYr, 1)} mL/min/1.73m²/yr · knowledge-gating benefit η<sub>prot</sub> = −${fmtN(f.prot, 3)}
            ${f.cniW > 0 ? ` · CNI functional creatinine corrected (${(f.cniW * 28).toFixed(0)}% of Cr stripped)` : ""} ·
            ${medEffect.active ? `regimen synthesized: ${medEffect.selected.length} medication class${medEffect.selected.length > 1 ? "es" : ""}` : "no medication regimen selected"}.</p>
        </div>
        <div class="card-pad" style="padding-top:0.2rem;">
          <div class="stat-grid stat-grid-4" style="margin-bottom:0.9rem;">
            <div class="stat"><div class="stat-lbl">${icon("gauge")} RRT risk · 12 mo</div><div class="stat-val">${pct(f.risk12)}</div><div class="stat-sub">24 mo: ${pct(f.risk24)}</div></div>
            <div class="stat"><div class="stat-lbl">${icon("clock")} Median RRT-free</div><div class="stat-val">${f.medianRRT ? fmtN(f.medianRRT, 1) + " mo" : "&gt; 60 mo"}</div><div class="stat-sub">RMST ${fmtN(f.rmst, 1)} of 60 mo</div></div>
            <div class="stat"><div class="stat-lbl">${icon("users")} Transplant CIF · 24 mo</div><div class="stat-val">${pct(f.txRisk24)}</div><div class="stat-sub">median ${f.medianTx ? fmtN(f.medianTx, 1) + " mo" : "&gt; 60 mo"}</div></div>
            <div class="stat"><div class="stat-lbl">${icon("info")} Confidence</div><div class="stat-val">${f.confidence}</div><div class="stat-sub">${f.ood ? "OOD flag: |z| &gt; 3" : "in-distribution"} · abstention guardrails active</div></div>
          </div>
          <div class="chart-box chart-h-260"><canvas id="ch-chronos"></canvas></div>
          <p class="xsmall muted" style="margin:0.4rem 0 0;">Shaded band: 5-seed deep ensemble (10–90%); dashed: survival without competing risk. Distributional heads emit the full grid — quantiles and threshold risks derive from it.</p>
          <div class="grid-2" style="gap:1rem;margin-top:0.9rem;">
            <div>
              <p class="small strong" style="margin:0 0 0.3rem;">Knowledge-infusion ablation (Gate 2 contrast)</p>
              <div class="table-scroll"><table class="plain">
                <thead><tr><th>Process</th><th>CIF(24 mo)</th></tr></thead>
                <tbody>
                  <tr><td class="strong">CHRONOS-CKD (gated)</td><td class="num sig">${pct(f.risk24)}</td></tr>
                  <tr><td class="strong">Ablation — no pharmacological channel</td><td class="num">${ablation24 !== null ? pct(ablation24) : "—"}</td></tr>
                </tbody>
              </table></div>
              <p class="xsmall muted" style="margin:0.3rem 0 0;">The gated head prices in ACEi/ARB + SGLT2i + MRA renoprotection with PK-decayed weights; the ablation ignores it.</p>
            </div>
            <div>
              <p class="small strong" style="margin:0 0 0.3rem;">Top explanation edges (GNNExplainer-style)</p>
              <div class="table-scroll" style="max-height:11rem;"><table class="plain">
                <thead><tr><th>Edge</th><th>Type</th><th>Score</th></tr></thead>
                <tbody>${f.topEdges.slice(0, 5).map((x) => `
                  <tr><td class="strong">${esc(x.label)}</td><td class="muted">${x.type}</td><td class="num sig">${fmtN(x.score, 3)}</td></tr>`).join("")}</tbody>
              </table></div>
            </div>
          </div>
        </div>
      </div>

      <!-- attention interpretability -->
      <div class="card card-accent">
        <div class="card-head">
          <h3 class="card-title">${icon("network")} Attention NN — primary model (C-index 0.925 / 0.909)</h3>
          <p class="card-desc">Multi-head self-attention over four feature groups. Risk drives the time:
            <span class="inline-formula">time = base median(eGFR) × e^(−risk × 0.6)</span> ·
            risk = ${applied.riskLabel === result.attention.riskLabel ? result.attention.riskScore.toFixed(3) : result.attention.riskScore.toFixed(3) + " → med-adjusted " + applied.riskLabel}</p>
        </div>
        <div class="card-pad" style="padding-top:0.2rem;">
          <div class="stat-grid stat-grid-4" style="margin-bottom:0.9rem;">
            <div class="stat"><div class="stat-lbl">${icon("gauge")} Risk score</div><div class="stat-val">${result.attention.riskScore.toFixed(3)}</div><div class="stat-sub">${applied.riskLabel} risk (cap 0.42)${medEffect.active ? " · med-adjusted" : ""}</div></div>
            <div class="stat"><div class="stat-lbl">${icon("clock")} Base median — failure</div><div class="stat-val">${result.attention.baseMedianFailure} mo</div><div class="stat-sub">eGFR-only baseline</div></div>
            <div class="stat"><div class="stat-lbl">${icon("clock")} Base median — transplant</div><div class="stat-val">${result.attention.baseMedianTransplant} mo</div><div class="stat-sub">eGFR-only baseline</div></div>
            <div class="stat"><div class="stat-lbl">${icon("activity")} Risk multiplier e^−0.6r</div><div class="stat-val">×${result.attention.multiplier.toFixed(3)}</div><div class="stat-sub">applied to both baselines</div></div>
          </div>
          ${medEffect.active ? `
          <div class="stat-grid" style="margin-bottom:0.9rem;">
            <div class="stat"><div class="stat-lbl">${icon("clock")} Med-aided time to kidney failure</div><div class="stat-val">${preds.attnFailure} mo</div><div class="stat-sub">base ${result.predictions.attnFailure} mo (${medEffect.pctFailure >= 0 ? "+" : ""}${medEffect.pctFailure}%) · ±5% band ${Math.round(preds.attnFailure * 0.95)}–${Math.round(preds.attnFailure * 1.05)} mo</div></div>
            <div class="stat"><div class="stat-lbl">${icon("clock")} Med-aided time to transplant</div><div class="stat-val">${preds.attnTransplant} mo</div><div class="stat-sub">base ${result.predictions.attnTransplant} mo (${medEffect.pctTransplant >= 0 ? "+" : ""}${medEffect.pctTransplant}%) · ±5% band ${Math.round(preds.attnTransplant * 0.95)}–${Math.round(preds.attnTransplant * 1.05)} mo</div></div>
          </div>` : ""}
          <div class="grid-2" style="gap:1rem;">
            ${[["Head 1", result.attention.head1], ["Head 2", result.attention.head2]].map(([label, ws]) => `
              <div>
                <p class="small strong" style="margin:0 0 0.3rem;">${label}</p>
                ${ws.map((w, i) => `
                  <div class="wbar-row">
                    <span class="wbar-label" title="${esc(result.attention.groups[i])}">${esc(result.attention.groups[i])}</span>
                    <div class="wbar-track"><div class="wbar-fill" style="width:${(w * 100).toFixed(1)}%"></div></div>
                    <span class="wbar-val tabnum">${w.toFixed(3)}</span>
                  </div>`).join("")}
              </div>`).join("")}
          </div>
          <details style="margin-top:0.9rem;">
            <summary class="small strong" style="cursor:pointer;">Normalized model inputs (z-scores)</summary>
            <div class="toolbar" style="margin-top:0.5rem;gap:0.35rem;">
              ${Object.entries(result.normalized).map(([k, v]) => `
                <span class="badge badge-mono" title="${k}">${k.replace("LogMicroAlb", "lMicroAlb")}&nbsp;${fmtN(v, 2)}</span>`).join("")}
            </div>
            <p class="xsmall muted" style="margin-top:0.4rem;">Cox linear predictor η = ${result.coxLinearPredictor.toFixed(3)}</p>
          </details>
        </div>
      </div>

      ${medBreakdownCard}

      <!-- five models -->
      <div class="card">
        <div class="card-head"><h3 class="card-title">${icon("brain")} All five learning models</h3>
          <p class="card-desc">Predicted months (central estimates; each model carries ±5% stochastic variability)
            ${medEffect.active ? " — med-aided values shown; base value in brackets." : "."}</p></div>
        <div class="card-pad" style="padding-top:0.2rem;">
          <div class="model-grid">
            ${models.map((m) => `
              <div class="model-card${m.key === "attn" ? " primary-model" : ""}" title="${esc(m.label)}">
                <div class="m-name">${m.short}</div>
                <div class="m-val">${m.f}</div><div class="m-cap">failure (mo)${m.f !== m.fBase ? ` · base ${m.fBase}` : ""}</div>
                <div class="m-val" style="font-size:0.95rem;">${m.t}</div><div class="m-cap">transplant (mo)${m.t !== m.tBase ? ` · base ${m.tBase}` : ""}</div>
                ${m.cF ? `<div class="m-cix">C-index ${m.cF} / ${m.cT}</div>` : ""}
              </div>`).join("")}
          </div>
          <div class="chart-box chart-h-220" style="margin-top:0.9rem;"><canvas id="ch-pred"></canvas></div>
          <p class="xsmall muted" style="margin-top:0.6rem;">RSF / Gradient Boosted / Neural Network outputs are calibrated
            k-nearest-neighbour surrogates over the study's published predictions (k = 10, inverse-distance weighted) —
            see the reference set below for full transparency.</p>
        </div>
      </div>

      <!-- neighbours -->
      <div class="card">
        <div class="card-head"><h3 class="card-title">${icon("users")} Most similar cohort patients (kNN reference set)</h3>
          <p class="card-desc">Used by the RSF / GB / NN surrogates — transparency for the interpolated outputs.</p></div>
        <div class="card-pad" style="padding-top:0.2rem;">
          <div class="table-scroll" style="max-height:20rem;">
            <table class="plain">
              <thead><tr><th>Patient</th><th>Distance</th>
                <th>RSF F / T</th><th>GB F / T</th><th>NN F / T</th></tr></thead>
              <tbody>${result.neighbours.map((n) => `
                <tr><td class="strong">${esc(n.patientId)}</td>
                  <td class="num">${n.distance.toFixed(3)}</td>
                  <td class="num">${n.rsfFailure} / ${n.rsfTransplant}</td>
                  <td class="num">${n.gbFailure} / ${n.gbTransplant}</td>
                  <td class="num">${n.nnFailure} / ${n.nnTransplant}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    results.hidden = false;

    const c = chartColors();
    makeChart("ch-chronos", {
      type: "line",
      data: {
        datasets: [
          { label: "Cumulative incidence — RRT", data: f.grid.map((t, j) => ({ x: t, y: f.cifRRT[j] })), borderColor: c.c3, borderWidth: 2.5, pointRadius: 0, tension: 0.15, fill: true, backgroundColor: "rgba(209,93,77,0.07)" },
          { label: "Ensemble band (upper)", data: f.grid.map((t, j) => ({ x: t, y: f.bandRRT[j][1] })), borderColor: "transparent", pointRadius: 0, fill: 0, backgroundColor: "rgba(209,93,77,0.10)" },
          { label: "Cumulative incidence — transplant", data: f.grid.map((t, j) => ({ x: t, y: f.cifTx[j] })), borderColor: c.c1, borderWidth: 2, pointRadius: 0, tension: 0.15 },
          { label: "Event-free survival", data: f.grid.map((t, j) => ({ x: t, y: f.surv[j] })), borderColor: c.c5, borderWidth: 2, borderDash: [5, 4], pointRadius: 0, tension: 0.15 },
          { label: "Competing death", data: f.grid.map((t, j) => ({ x: t, y: f.cifDeath[j] })), borderColor: c.c2, borderWidth: 1.5, borderDash: [2, 3], pointRadius: 0, tension: 0.15 },
        ],
      },
      options: {
        maintainAspectRatio: false, animation: { duration: 300 },
        interaction: { mode: "nearest", intersect: false },
        scales: {
          x: { type: "linear", title: { display: true, text: "Months from index" } },
          y: { min: 0, max: 1, ticks: { callback: (v) => `${Math.round(v * 100)}%` } },
        },
        plugins: { tooltip: { callbacks: { label: (it) => ` ${it.dataset.label}: ${fmtN(it.parsed.y, 3)} @ ${fmtN(it.parsed.x, 1)} mo` } } },
      },
    });

    makeChart("ch-pred", {
      type: "bar",
      data: {
        labels: models.map((m) => m.short),
        datasets: [
          { label: "Time to kidney failure (mo)", data: models.map((m) => m.f), backgroundColor: c.c3, borderRadius: 4 },
          { label: "Time to transplant (mo)", data: models.map((m) => m.t), backgroundColor: c.c1, borderRadius: 4 },
        ],
      },
      options: {
        indexAxis: "y", maintainAspectRatio: false, animation: { duration: 300 },
        scales: { x: { beginAtZero: true, title: { display: true, text: "Months" } } },
      },
    });

    results.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  root.append(head, formCard, results);
}
