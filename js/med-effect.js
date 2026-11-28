/**
 * Knowledge-aided medication adjustment for the five study models' two
 * time-to-event heads (time to kidney failure + time to transplant).
 *
 * The study models themselves are left untouched (they consume only the 12
 * biomarker features — that is how the study was published). This module
 * applies a transparent, evidence-graded post-model adjustment on top:
 *
 *   β_outcome = Σ_cls  w(cls) · ln HR_cls        (negative = protective)
 *   time multiplier M = exp(−κ_outcome · β)      (longer time = lower hazard)
 *
 *  - HR anchors come from the outcome trials the Pharmacology KB rubric
 *    already cites (DAPA-CKD, EMPA-KIDNEY, CREDENCE, FIDELIO-DKD, SHARP…).
 *  - w(cls) = α(cls) · PDC, with α the KB evidence confidence of the class's
 *    triplets (grade A ≈ 0.8–0.95 … grade C ≈ 0.3–0.59) and PDC = 0.85 a
 *    typical proportion-of-days-covered for CKD cohorts (steady-state PK).
 *  - Failure head uses κ_F = 0.55 and clips M to [0.60, 1.40]; the transplant
 *    head is damped (κ_T = 0.35, clip [0.80, 1.15]) because transplant timing
 *    is dominated by waitlist/allocator dynamics, and excludes CNI (standard
 *    post-transplant immunosuppression — not a native-kidney timing factor).
 *  - Hyperkalaemia logic penalty (KB rubric): MRA + ACEi/ARB together shave a
 *    further 3% off the protective extension.
 *
 * Demonstrator logic — sensitivity analysis, not a causal effect estimate.
 */

import { kb } from "./chronos.js";

export const PDC = 0.85;
const KAPPA_FAILURE = 0.55;
const KAPPA_TRANSPLANT = 0.35;

export const MED_CLASSES = [
  { cls: "SGLT2i", label: "SGLT2 inhibitor", hr: 0.63, grade: "A", trial: "DAPA-CKD · EMPA-KIDNEY", effectOnFailure: true, effectOnTransplant: true },
  { cls: "ACEiARB", label: "ACEi / ARB", hr: 0.84, grade: "A", trial: "RENAAL / IDNT · meta-analyses", effectOnFailure: true, effectOnTransplant: true },
  { cls: "MRA", label: "MRA (finerenone)", hr: 0.82, grade: "A", trial: "FIDELIO-DKD", effectOnFailure: true, effectOnTransplant: true },
  { cls: "Statin", label: "Statin", hr: 0.97, grade: "C", trial: "SHARP", effectOnFailure: true, effectOnTransplant: true },
  { cls: "CNI", label: "Calcineurin inhibitor", hr: 1.15, grade: "A", trial: "label — nephrotoxicity", effectOnFailure: true, effectOnTransplant: false },
  { cls: "LoopDiuretic", label: "Loop diuretic", hr: 1.0, grade: "B", trial: "symptom control — neutral", effectOnFailure: false, effectOnTransplant: false },
  { cls: "Thiazide", label: "Thiazide", hr: 1.0, grade: "B", trial: "BP control — neutral", effectOnFailure: false, effectOnTransplant: false },
  { cls: "PhosphateBinder", label: "Phosphate binder", hr: 1.0, grade: "B", trial: "metabolic control — neutral", effectOnFailure: false, effectOnTransplant: false },
  { cls: "ESA", label: "ESA", hr: 1.0, grade: "B", trial: "TREAT — Hb target, neutral", effectOnFailure: false, effectOnTransplant: false },
];

const CLS2KB = {
  ACEiARB: ["ACEi/ARB"], SGLT2i: ["SGLT2 inhibitor"], MRA: ["MRA"],
  LoopDiuretic: ["Loop diuretic"], Thiazide: ["Thiazide"],
  PhosphateBinder: ["Phosphate binder", "Calcium-based binder", "Sevelamer"],
  CNI: ["CNI"], ESA: ["ESA"], Statin: ["Statin"],
};

const GRADE_PRIOR = { A: 0.85, B: 0.7, C: 0.45 };

/** α per class = max alpha over the class's KB triplets (falls back to grade prior). */
function alphaOf(cls, grade) {
  const KB = kb();
  const classes = CLS2KB[cls] ?? [cls];
  const hits = (KB?.triplets ?? []).filter((t) => classes.includes(t.drugClass));
  if (hits.length) return Math.max(...hits.map((t) => Number(t.alpha) || 0.6));
  return GRADE_PRIOR[grade] ?? 0.7;
}

const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r3 = (v) => Math.round(v * 1000) / 1000;

/**
 * Compute the regimen effect. `baseFailure`/`baseTransplant` are the raw
 * Attention-NN head outputs (months) used only for the per-med Δ display.
 */
export function computeMedEffect(selected, baseFailure, baseTransplant) {
  const chosen = MED_CLASSES.filter((m) => selected.includes(m.cls));
  const rows = chosen.map((m) => {
    const alpha = alphaOf(m.cls, m.grade);
    const w = alpha * PDC;
    const lnHr = Math.log(m.hr);
    return {
      cls: m.cls, label: m.label, hr: m.hr, grade: m.grade, trial: m.trial,
      alpha: r3(alpha), w: r3(w), lnHr: r3(lnHr),
      contribF: m.effectOnFailure ? w * lnHr : null,
      contribT: m.effectOnTransplant ? w * lnHr : null,
      deltaFailureMo: 0, deltaTransplantMo: 0,
    };
  });

  const rawBetaF = rows.reduce((s, r) => s + (r.contribF ?? 0), 0);
  const logicPenalty = selected.includes("MRA") && selected.includes("ACEiARB");
  const betaFailure = rawBetaF + (logicPenalty ? 0.06 : 0);
  const betaTransplant = rows.reduce((s, r) => s + (r.contribT ?? 0), 0);

  const multFailure = clip(Math.exp(-KAPPA_FAILURE * betaFailure), 0.60, 1.40);
  const multTransplant = clip(Math.exp(-KAPPA_TRANSPLANT * betaTransplant), 0.80, 1.15);

  for (const r of rows) {
    if (r.contribF !== null) {
      const solo = clip(Math.exp(-KAPPA_FAILURE * (r.contribF + (logicPenalty && (r.cls === "MRA" || r.cls === "ACEiARB") ? 0.06 : 0))), 0.60, 1.40);
      r.deltaFailureMo = Math.round(baseFailure * (solo - 1) * 10) / 10;
    }
    if (r.contribT !== null) {
      const solo = clip(Math.exp(-KAPPA_TRANSPLANT * r.contribT), 0.80, 1.15);
      r.deltaTransplantMo = Math.round(baseTransplant * (solo - 1) * 10) / 10;
    }
  }

  return {
    selected: [...selected],
    betaFailure: r3(betaFailure),
    betaTransplant: r3(betaTransplant),
    multFailure: r3(multFailure),
    multTransplant: r3(multTransplant),
    pctFailure: Math.round((multFailure - 1) * 1000) / 10,
    pctTransplant: Math.round((multTransplant - 1) * 1000) / 10,
    logicPenalty,
    rows,
    active: chosen.length > 0,
  };
}

const clampMonths = (v) => Math.round(Math.min(300, Math.max(3, v)));

/**
 * Apply the regimen multipliers to an engine result (all five models, both
 * heads). Returns a new predictions object plus the recomputed risk label.
 */
export function applyMedEffect(result, effect) {
  if (!effect.active) {
    return { predictions: result.predictions, riskLabel: result.attention.riskLabel, adjusted: false };
  }
  const p = { ...result.predictions };
  for (const key of Object.keys(p)) {
    if (key.endsWith("Failure")) p[key] = clampMonths(p[key] * effect.multFailure);
    else if (key.endsWith("Transplant")) p[key] = clampMonths(p[key] * effect.multTransplant);
  }
  const adjF = p.attnFailure ?? 60;
  const riskLabel = adjF < 24 ? "High" : adjF <= 60 ? "Moderate" : "Low";
  return { predictions: p, riskLabel, adjusted: true };
}
