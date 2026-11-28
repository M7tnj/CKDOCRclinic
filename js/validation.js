/**
 * Aim 3 validation stack — IPCW-based evaluation metrics computed live over
 * the merged cohort (study rows + portal entries).
 *
 * Implements the proposal's Sec 5.4.6 estimands:
 *  - incident dynamic AUC(t) with a 12-month window under IPCW
 *  - Uno's C-index (IPCW concordance) at 24 months
 *  - time-dependent Brier score at 24 months
 *  - Integrated Calibration Index (ICI) at 24 months (decile calibration)
 *  - D-calibration (uniformity of predicted CIF at event times)
 *  - decision-curve analysis (net benefit, thresholds 10-60%, 24-month horizon)
 *  - Kaplan-Meier by predicted-risk quartile + log-rank
 *
 * Three scoring processes are compared, mirroring the proposal's simulation:
 *  1. CHRONOS-CKD head (knowledge-gated current-state tracker)
 *  2. Ablation — same head without the pharmacological channel
 *  3. Cox-like baseline — scores frozen at enrollment (index labs)
 */

import { store } from "./store.js";
import { forecast } from "./chronos.js";
import { kaplanMeier, logRank, mean } from "./stats.js";

const scoreCache = new Map();

export function scoreFor(row, tauLM, mode) {
  const key = `${row.patientId}|${tauLM}|${mode}`;
  if (scoreCache.has(key)) return scoreCache.get(key);
  let out;
  if (mode === "study") {
    // static study-model scores: shorter predicted failure time = higher risk
    const p = row.prediction || {};
    const s = -(p.attnFailure ?? 120);
    out = { risk12: s, risk24: s, eta: s };
  } else {
    const f = forecast(row, tauLM, { ablation: mode === "ablation", frozen: mode === "frozen" });
    out = { risk12: f.risk12, risk24: f.risk24, eta: f.eta };
  }
  scoreCache.set(key, out);
  return out;
}

function outcomeOf(row) {
  return null; // superseded by outcomeFor(); kept for API stability
}

/* outcomes resolved through the store's chronos hook */
export function outcomeFor(row) {
  return store.chronosOutcome(row);
}

/** KM of the censoring distribution for IPCW weights. */
function censoringKM(rows) {
  const times = [], ev = [];
  for (const r of rows) {
    const o = outcomeFor(r);
    const tEvt = o.rrt?.t ?? o.death?.t ?? o.transplant?.t ?? o.fu;
    const hadEvent = !!(o.rrt || o.death || o.transplant);
    times.push(Math.min(tEvt, o.fu));
    ev.push(!hadEvent); // censoring is the "event" for Ĉ
  }
  return kaplanMeier(times, ev);
}
function censorProb(km, t) {
  let p = 1;
  for (const s of km.steps) { if (s.time <= t) p = s.survival; else break; }
  return Math.max(p, 0.05);
}

/**
 * Incident dynamic AUC(t) with a 12-month window under IPCW.
 * endpoint: RRT initiation; death/loss-to-follow-up handled as censoring weights.
 */
export function incidentAUC(rows, landmark, mode) {
  const end = landmark + 12;
  const kmC = censoringKM(rows);
  const cases = [], controls = [];
  for (const r of rows) {
    const o = outcomeFor(r);
    const rrtT = o.rrt?.t ?? null;
    const deathT = o.death?.t ?? null;
    const fu = o.fu;
    if (fu < landmark) continue;                       // follow-up ended before landmark
    if (rrtT !== null && rrtT <= landmark) continue;   // already on RRT
    if (deathT !== null && deathT <= landmark) continue;
    const w = 1 / censorProb(kmC, Math.min(fu, end));
    const s = scoreFor(r, landmark, mode).risk12;
    if (rrtT !== null && rrtT <= end) cases.push({ s, w });
    else if (fu >= end || (deathT !== null && deathT >= end)) controls.push({ s, w });
    // censored inside the window (LTFU before end, no event): contributes to neither
  }
  let num = 0, den = 0;
  for (const c of cases) for (const k of controls) {
    den += c.w * k.w;
    num += c.w * k.w * (c.s > k.s ? 1 : c.s < k.s ? 0 : 0.5);
  }
  return { auc: den > 0 ? num / den : null, nCases: cases.length, nControls: controls.length };
}

/** Uno's C-index at horizon (months) under IPCW. */
export function unoC(rows, horizon, mode) {
  const kmC = censoringKM(rows);
  const recs = [];
  for (const r of rows) {
    const o = outcomeFor(r);
    const rrtT = o.rrt?.t ?? null;
    const deathT = o.death?.t ?? null;
    let t, e;
    if (rrtT !== null) { t = rrtT; e = rrtT <= horizon; }
    else if (deathT !== null && deathT <= horizon) { t = deathT; e = false; }
    else { t = Math.min(o.fu, horizon); e = false; }
    if (t <= 0) continue;
    recs.push({ t, e: e === true, s: scoreFor(r, 0, mode).risk24, w: 1 / censorProb(kmC, t) });
  }
  let num = 0, den = 0;
  for (let i = 0; i < recs.length; i++) {
    if (!recs[i].e || recs[i].t > horizon) continue;
    for (let j = 0; j < recs.length; j++) {
      if (i === j) continue;
      if (recs[j].t <= recs[i].t) continue;
      den += recs[i].w * recs[j].w;
      num += recs[i].w * recs[j].w * (recs[i].s > recs[j].s ? 1 : recs[i].s < recs[j].s ? 0 : 0.5);
    }
  }
  return { c: den > 0 ? num / den : null, comparable: den > 0, nEvents: recs.filter((r) => r.e).length };
}

/** IPCW Brier score at horizon. */
export function brier(rows, horizon, mode) {
  const kmC = censoringKM(rows);
  let sum = 0, n = 0;
  for (const r of rows) {
    const o = outcomeFor(r);
    const rrtT = o.rrt?.t ?? null;
    const y = rrtT !== null && rrtT <= horizon ? 1 : 0;
    const aliveAt = (o.fu >= horizon) || (rrtT !== null && rrtT <= horizon) || (o.death?.t ?? 1e9) >= horizon;
    if (!aliveAt && (o.death?.t ?? o.fu) < horizon) {
      // death before horizon: competing — contributes 0 target with its weight
      const w = 1 / censorProb(kmC, Math.min(o.death.t, horizon));
      sum += w * (0 - 0) ** 2; n += w; continue;
    }
    const s = scoreFor(r, 0, mode).risk24;
    const w = 1 / censorProb(kmC, Math.min(o.fu, horizon));
    sum += w * ((y ? 1 : 0) - s) ** 2;
    n += w;
  }
  return n > 0 ? sum / n : null;
}

/** Decile calibration at 24 months -> { points, ici }. */
export function calibration(rows, mode) {
  const scored = rows.map((r) => {
    const o = outcomeFor(r);
    const rrtT = o.rrt?.t ?? null;
    return { p: scoreFor(r, 0, mode).risk24, t: rrtT ?? Math.min(o.fu, 24), e: rrtT !== null && rrtT <= 24, r };
  }).filter((x) => Number.isFinite(x.p));
  scored.sort((a, b) => a.p - b.p);
  const deciles = [];
  const q = 10;
  for (let d = 0; d < q; d++) {
    const seg = scored.slice(Math.floor(d * scored.length / q), Math.floor((d + 1) * scored.length / q));
    if (seg.length < 5) continue;
    const km = kaplanMeier(seg.map((s) => s.t), seg.map((s) => s.e));
    const obs = km.steps.length ? 1 - (km.steps[km.steps.length - 1].survival) : 0;
    deciles.push({ pred: mean(seg.map((s) => s.p)), obs, n: seg.length });
  }
  const ici = deciles.length ? mean(deciles.map((d) => Math.abs(d.pred - d.obs))) : null;
  return { deciles, ici };
}

/** D-calibration: CIF at each event time should be uniform on [0,1]. */
export function dCalibration(rows, mode) {
  const bins = new Array(10).fill(0);
  let n = 0;
  for (const r of rows) {
    const o = outcomeFor(r);
    if (!o.rrt) continue;
    const s = scoreFor(r, 0, mode).risk24;
    bins[Math.min(9, Math.floor(s * 10))] += 1; n += 1;
  }
  if (!n) return { bins, n: 0, chi2: null, p: null };
  const exp = n / 10;
  const chi2 = bins.reduce((s, b) => s + ((b - exp) ** 2) / exp, 0);
  return { bins, n, chi2, p: chiSquareUpper(chi2, 9) };
}

/** chi-square upper tail p via Wilson-Hilferty approximation (df = 9). */
function chiSquareUpper(x, df) {
  const z = (Math.cbrt(x / df) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df));
  const { normalCdf } = require0();
  return 1 - normalCdf(z);
}
function require0() {
  // late import to dodge a module cycle with stats.js
  return { normalCdf: (z) => 0.5 * (1 + erfApprox(z / Math.SQRT2)) };
}
function erfApprox(x) {
  const s = x < 0 ? -1 : 1, ax = Math.abs(x), t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return s * y;
}

/** Decision-curve analysis at the 24-month horizon. */
export function decisionCurve(rows, mode) {
  const thresholds = [0.10, 0.15, 0.20, 0.25, 0.30, 0.35, 0.40, 0.45, 0.50, 0.60];
  const n = rows.length;
  let evN = 0;
  for (const r of rows) {
    const o = outcomeFor(r);
    if (o.rrt && o.rrt.t <= 24) evN += 1;
  }
  const pts = thresholds.map((pt) => {
    let flagged = 0, hit = 0;
    for (const r of rows) {
      const o = outcomeFor(r);
      const s = scoreFor(r, 0, mode).risk24;
      if (s >= pt) { flagged += 1; if (o.rrt && o.rrt.t <= 24) hit += 1; }
    }
    const nb = (hit / n) - ((flagged - hit) / n) * (pt / (1 - pt));
    return { pt, nb, netBenefitAll: evN / n, netBenefitNone: 0 };
  });
  return { pts, prevalence: evN / n };
}

/** KM curves by predicted-risk quartile (proposal panel d). */
export function kmByQuartile(rows, mode = "gated") {
  const scored = rows.map((r) => ({ r, s: scoreFor(r, 0, mode).risk24 }))
    .filter((x) => Number.isFinite(x.s)).sort((a, b) => a.s - b.s);
  const qn = Math.floor(scored.length / 4);
  const segs = [0, 1, 2, 3].map((q) => scored.slice(q * qn, q === 3 ? scored.length : (q + 1) * qn));
  const te = (seg) => {
    const times = seg.map(({ r }) => {
      const o = outcomeFor(r);
      return o.rrt ? o.rrt.t : Math.min(o.fu, 60);
    });
    const events = seg.map(({ r }) => {
      const o = outcomeFor(r);
      return !!(o.rrt && o.rrt.t <= 60);
    });
    return { times, events };
  };
  const labels = ["Q1 (lowest risk)", "Q2", "Q3", "Q4 (highest risk)"];
  const groups = segs.map((seg, q) => ({ q: labels[q], km: kaplanMeier(te(seg).times, te(seg).events), n: seg.length }));
  const t1 = te(segs[0]), t4 = te(segs[3]);
  const lr = logRank({ times: t1.times, events: t1.events }, { times: t4.times, events: t4.events });
  return { groups, lr };
}
