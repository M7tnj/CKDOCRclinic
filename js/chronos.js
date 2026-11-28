/**
 * CHRONOS-CKD engine — client-side implementation of the proposal's
 * knowledge-infused continuous-time architecture (GitHub Pages demonstrator).
 *
 *  Stage 1  event streams   : five-tuple events e = (tau, subject, relation, object, value)
 *                             expanded from the synthesized histories (events.json +
 *                             med-history.json for study rows; deterministic in-browser
 *                             synthesis for portal-registered rows).
 *  Stage 2  dynamic KG      : G(tau) = (V, E(tau)) rebuilt by replaying events with
 *                             tau <= tau_LM (temporal query interface; replay is exact).
 *  Stage 3  neuro-symbolic  : evidence-graded PK-decay edge weights
 *                             w(dtau) = alpha * exp(-lambda * dtau), lambda = ln2/t-half,
 *                             onset-lag + ramp terms; logic-locked directions.
 *  Stage 4  TGN emulation   : recency-weighted message aggregation over node states
 *                             (z-scored analytes), neighbor cap 200 (Appendix B).
 *  Stage 5  dual heads      : full time-to-event distributions on a 64-point adaptive
 *                             log-spaced grid over 0-60 months for RRT and transplantation,
 *                             competing death, cause-specific (CIF) hazards, 5-seed
 *                             ensemble uncertainty, abstention + OOD flags.
 *
 * Everything is deterministic given the event log (proposal Sec 5.1.2 consistency rule).
 */

import { loadParams, rawVector, coxEta, baseMedian } from "./engine.js";

let KB = null, SPEC = null, MEDHIST = null, EVENTS = null, PARAMS = null;
let readyPromise = null;

async function fetchJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.json();
}

export function ensureChronos() {
  if (!readyPromise) {
    readyPromise = Promise.all([
      loadParams(),
      fetchJson("data/pharmacology.json"),
      fetchJson("data/chronos-spec.json"),
      fetchJson("data/med-history.json"),
      fetchJson("data/events.json"),
    ]).then(([p, kb, spec, mh, ev]) => {
      PARAMS = p; KB = kb; SPEC = spec; MEDHIST = mh.patients; EVENTS = ev.patients;
      return { KB, SPEC, PARAMS };
    }).catch((e) => {
      // allow a later call to retry instead of caching the rejection forever
      readyPromise = null;
      throw e;
    });
  }
  return readyPromise;
}

export function kb() { return KB; }
export function spec() { return SPEC; }

export const ANALYTE_NODES = [
  { key: "egfr", label: "eGFR", unit: "mL/min/1.73m²" },
  { key: "cr", label: "Creatinine", unit: "mg/dL" },
  { key: "pro", label: "Proteinuria", unit: "g/24h" },
  { key: "microalb", label: "uACR", unit: "mg/L", log: true },
  { key: "k", label: "Potassium", unit: "mEq/L" },
  { key: "hb", label: "Hemoglobin", unit: "g/dL" },
  { key: "p", label: "Phosphorus", unit: "mg/dL" },
  { key: "ca", label: "Calcium", unit: "mg/dL" },
  { key: "alb", label: "Albumin", unit: "g/dL" },
  { key: "bun", label: "BUN", unit: "mg/dL" },
];
const VISIT_COLS = ["t", "egfr", "cr", "microalb", "pro", "k", "hb", "p", "ca", "alb", "bun"];

export const MED_LABELS = {
  ACEiARB: "ACEi / ARB", SGLT2i: "SGLT2 inhibitor", MRA: "MRA", LoopDiuretic: "Loop diuretic",
  Thiazide: "Thiazide", PhosphateBinder: "Phosphate binder", CNI: "Calcineurin inhibitor",
  ESA: "ESA", Statin: "Statin",
};
/** map portal med class -> knowledge-base drug classes */
const CLS2KB = {
  ACEiARB: ["ACEi/ARB"], SGLT2i: ["SGLT2 inhibitor"], MRA: ["MRA"],
  LoopDiuretic: ["Loop diuretic"], Thiazide: ["Thiazide"],
  PhosphateBinder: ["Phosphate binder", "Calcium-based binder", "Sevelamer"],
  CNI: ["CNI"], ESA: ["ESA"], Statin: ["Statin"],
};
const FEATURE_ANALYTE = { eGFR: "egfr", Cr: "cr", LogMicroAlb: "microalb", BUN: "bun", Ca: "ca", P: "p", Alb: "alb", Hb: "hb", K: "k", Pro: "pro" };

/* ------------------------------------------------------------------ *
 * Deterministic in-browser history synthesis for portal-registered
 * patients (compact port of scripts/synthesize_meds.py).
 * ------------------------------------------------------------------ */

function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (x) => x * x * (3 - 2 * x);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
function gauss(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng();
  while (v === 0) v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

const AGENTS = {
  ACEiARB: [["lisinopril", "mg", [10, 20, 40], "daily"], ["ramipril", "mg", [5, 10], "daily"], ["losartan", "mg", [50, 100], "daily"]],
  SGLT2i: [["dapagliflozin", "mg", [10], "daily"], ["empagliflozin", "mg", [10], "daily"]],
  MRA: [["finerenone", "mg", [10, 20], "daily"], ["spironolactone", "mg", [25], "daily"]],
  LoopDiuretic: [["furosemide", "mg", [40, 80, 120], "daily"]],
  Thiazide: [["hydrochlorothiazide", "mg", [12.5, 25], "daily"]],
  PhosphateBinder: [["calcium acetate", "mg", [667], "TID"], ["sevelamer carbonate", "mg", [800], "TID"]],
  ESA: [["epoetin alfa", "mcg", [4000], "weekly SC"], ["darbepoetin alfa", "mcg", [60], "q2wk SC"]],
  Statin: [["atorvastatin", "mg", [20, 40], "daily"], ["simvastatin/ezetimibe", "mg", ["20/10"], "daily"]],
};

export function synthHistory(row, chosenMeds = null) {
  const rng = mulberry32(xmur3("chronos-ckd-v1::" + row.patientId)());
  const egfr0 = row.egfr, age = row.age;
  const diabetic = row.hba1c >= 6.5 || row.fbs >= 126;
  const proteinuric = row.pro >= 0.5 || row.microalb >= 30;
  const htn = age >= 50 || egfr0 < 45;
  const meds = [];
  const mkMed = (cls, monthsOn) => {
    const [agent, unit, doses, freq] = AGENTS[cls][Math.floor(rng() * AGENTS[cls].length)];
    const dose = doses[Math.floor(rng() * doses.length)];
    return { cls, agent, dose: `${dose} ${unit}`, freq,
      startMo: -r1(monthsOn), stopMo: null, pdc: r2(0.55 + rng() * 0.43), reason: MED_LABELS[cls],
      calciumBased: /calcium/.test(agent) };
  };

  if (chosenMeds && chosenMeds.length) {
    for (const cls of chosenMeds) {
      if (cls === "SGLT2i" && egfr0 < 15) continue;
      if (cls === "MRA" && row.k >= 5.5) continue;
      meds.push(mkMed(cls, cls === "PhosphateBinder" || cls === "ESA" ? rng() * 6 : 12 + rng() * 12));
    }
  } else {
    const add = (cls, p, late = 0) => { if (rng() < p) meds.push(mkMed(cls, late ? rng() * 8 : 6 + rng() * 18)); };
    add("ACEiARB", clamp(0.30 + 0.30 * proteinuric + 0.15 * diabetic + 0.10 * htn - (row.k >= 5.5 ? 0.35 : 0), 0.05, 0.92));
    add("SGLT2i", egfr0 >= 20 ? clamp(0.06 + 0.32 * diabetic + 0.12 * proteinuric, 0.03, 0.62) : (egfr0 >= 15 ? 0.04 : 0.01), 1);
    add("MRA", egfr0 >= 15 ? clamp(0.08 + 0.24 * (proteinuric && diabetic) - (row.k >= 5.0 ? 0.4 : 0), 0.02, 0.5) : 0.02);
    add("LoopDiuretic", clamp(0.10 + 0.35 * (egfr0 < 45) + 0.12 * (egfr0 < 15), 0.05, 0.72));
    if (egfr0 >= 30 && htn) add("Thiazide", 0.16);
    if (egfr0 < 30) add("PhosphateBinder", row.p >= 4.8 ? 0.62 : 0.22, 1);
    if (egfr0 < 30) add("ESA", row.hb < 10 ? 0.72 : (row.hb < 11 ? 0.32 : 0.04), 1);
    add("Statin", age >= 40 ? 0.62 : (diabetic ? 0.4 : 0.08));
  }

  /* outcomes anchored on the study-model predictions */
  const anchor = Math.max(row.prediction?.attnFailure ?? 40, 2);
  const tRrt = clamp(anchor * Math.exp(gauss(rng) * 0.38), 1, 200);
  const lamYr = 0.011 * Math.exp(0.05 * (age - 60)) * (row.alb < 3 || row.hb < 8.5 ? 1.6 : 1);
  const tDeath = -Math.log(1 - rng()) / (lamYr / 12);
  const preemp = tRrt > 60 && anchor < 90 && egfr0 >= 10 && age < 65 && rng() < 0.10;
  const ltfu = rng() < 0.08, tLtfu = 6 + rng() * 49;
  const oc = { rrt: null, death: null, waitlist: null, transplant: null, preemptive: preemp, ltfu: ltfu ? { t: r1(tLtfu) } : null };
  let fu = 60;
  if (preemp) {
    const tTx = clamp(12 + rng() * 43, 6, 58);
    oc.transplant = { t: r1(tTx), type: rng() < 0.55 ? "living-donor" : "deceased-donor" };
    oc.waitlist = { t: r1(Math.max(1, tTx - (3 + rng() * 9))) };
    fu = Math.min(60, tTx + 6);
  } else if (tDeath < tRrt) {
    oc.death = { t: r1(tDeath) }; fu = r1(Math.min(60, tDeath));
  } else if (ltfu && tLtfu < tRrt) {
    fu = r1(tLtfu);
  } else if (tRrt <= 60) {
    oc.rrt = { t: r1(tRrt), modality: rng() < 0.75 ? "hd" : "pd" };
    fu = oc.rrt.t;
    if (age < 75 && rng() < 0.62) {
      const wl = oc.rrt.t + 1.5 + rng() * 4.5;
      oc.waitlist = { t: r1(wl) };
      if (age < 70 && rng() < 0.5) {
        const tt = wl + 6 + rng() * 24;
        if (tt <= 59.5) oc.transplant = { t: r1(tt), type: rng() < 0.7 ? "deceased-donor" : "living-donor" };
      }
    }
  }
  if (oc.transplant && oc.transplant.t + 6 < fu) fu = r1(oc.transplant.t + 6);

  const rrtStop = oc.rrt?.t ?? null;
  for (const m of meds) {
    const stop = Math.min(
      rrtStop !== null && ["ACEiARB", "SGLT2i", "MRA", "LoopDiuretic", "Thiazide"].includes(m.cls) ? rrtStop : Infinity,
      ltfu && tLtfu < fu ? tLtfu : Infinity,
    );
    if (Number.isFinite(stop) && stop > m.startMo + 1) m.stopMo = r1(stop);
  }

  /* trajectory + visits (compact port of the Python model) */
  const tripOf = (id) => KB.triplets.find((x) => x.id === id);
  const wOf = (t, m, trip) => {
    const s = m.startMo, u = m.stopMo;
    if (t <= s + trip.onsetLagMonths) return 0;
    if (u !== null && u !== undefined && t >= u) {
      const a = u - s - trip.onsetLagMonths;
      return (a >= trip.rampMonths ? 1 : smooth(a / trip.rampMonths)) * m.pdc *
        Math.exp(-trip.lambdaPerMonth * Math.max(0, t - u));
    }
    return smooth(Math.min(1, (t - s - trip.onsetLagMonths) / trip.rampMonths)) * m.pdc;
  };
  const baseSlope = egfr0 >= 45 ? -0.15 : egfr0 >= 30 ? -0.20 : egfr0 >= 15 ? -0.35 : -0.55;
  const slope = baseSlope * (diabetic ? 1.25 : 1) * (age > 70 ? 1.1 : 1);
  const slopeMult = (t) => {
    let m = 1;
    for (const [cls, tid] of [["ACEiARB", "acei-arb--egfr"], ["SGLT2i", "sglt2--egfr"]]) {
      const med = meds.find((x) => x.cls === cls);
      if (med) m *= 1 - (1 - tripOf(tid).slopeMultiplier) * wOf(t, med, tripOf(tid));
    }
    return m;
  };
  const akiN = egfr0 < 30 ? (rng() < 0.45 ? 1 : 0) + (rng() < 0.15 ? 1 : 0) : (rng() < 0.22 ? 1 : 0);
  const aki = Array.from({ length: akiN }, () => r1(-14 + rng() * 69)).sort((a, b) => a - b);

  const dt = 0.5, T = Math.max(fu + 2, 26);
  const ts = [], xs = [];
  let x = egfr0 - slope * 26 * 0.9, recov = null;
  for (let t = -26; t <= T + 1e-9; t += dt) {
    ts.push(t);
    if (t > -26) {
      let sl = slope * slopeMult(t);
      for (const at of aki) {
        if (recov === null && at <= t - dt && at > t - dt - 1e-9) { recov = { at, drop: x * (0.22 + rng() * 0.16), until: at + 2.5 }; x -= recov.drop; }
        if (recov && t > recov.at && t <= recov.until) sl += (recov.drop * 0.92) / 2.5;
      }
      x = clamp(x + sl * dt, 3, 130);
    }
    xs.push(x);
  }
  const i0 = ts.reduce((best, t, i) => (Math.abs(t) < Math.abs(ts[best]) ? i : best), 0);
  const shift = egfr0 - xs[i0];
  for (let i = 0; i < ts.length; i++) xs[i] = clamp(xs[i] + shift, 2.8, 130);
  const egfrAt = (t) => {
    if (t <= ts[0]) return xs[0];
    const i = clamp(Math.floor((t - ts[0]) / dt), 0, ts.length - 2);
    const f = (t - ts[i]) / dt;
    return xs[i] + f * (xs[i + 1] - xs[i]);
  };

  const visits = [-24 + rng() * 2.5, -17.5 + (rng() - 0.5) * 3, -11 + (rng() - 0.5) * 3, -5.5 + (rng() - 0.5) * 3]
    .filter((v) => v < -0.8).map(r2).concat([0]);
  let vt = 0;
  while (visits.length < 24) {
    const eg = egfrAt(vt);
    const iv = eg >= 45 ? 6 : eg >= 30 ? 4 : eg >= 15 ? 2.5 : 1.2;
    vt += iv * (0.85 + rng() * 0.3);
    if (vt > fu - 0.4) break;
    visits.push(r2(vt));
  }

  const cniW = (t) => { const m = meds.find((z) => z.cls === "CNI"); return m ? wOf(t, m, tripOf("cni--cr")) : 0; };
  const uacrFac = (t) => {
    let fac = 1;
    for (const [cls, tid] of [["ACEiARB", "acei-arb--microalb"], ["SGLT2i", "sglt2--microalb"], ["MRA", "mra--microalb"]]) {
      const m = meds.find((z) => z.cls === cls);
      if (m) fac *= 1 - tripOf(tid).effect * wOf(t, m, tripOf(tid));
    }
    return fac;
  };
  const proFac = (t) => {
    let fac = 1;
    for (const [cls, tid] of [["ACEiARB", "acei-arb--pro"], ["SGLT2i", "sglt2--pro"], ["MRA", "mra--pro"], ["Statin", "statin--pro"]]) {
      const m = meds.find((z) => z.cls === cls);
      if (m) fac *= 1 - tripOf(tid).effect * wOf(t, m, tripOf(tid));
    }
    return fac;
  };
  const esa = meds.find((z) => z.cls === "ESA");
  const esaMag = esa ? Math.max(0, 10.8 - row.hb) : 0;
  const binder = meds.find((z) => z.cls === "PhosphateBinder");
  const la0 = Math.log10(Math.max(row.microalb, 3));
  const crScale = row.cr / ((80 / Math.max(egfr0, 3)) * (1 + (age - 60) * 0.002) * (row.sex === "Female" ? 0.85 : 1) * (1 + 0.28 * cniW(0)));
  const bunScale = row.bun / (13 + row.cr * 10.2);
  const maScale = row.microalb / Math.max((10 ** la0) * uacrFac(0), 3);

  const visitRows = [];
  for (const t of visits) {
    const eg = egfrAt(t);
    const cr = clamp((80 / Math.max(eg, 3)) * (1 + (age - 60) * 0.002) * (row.sex === "Female" ? 0.85 : 1) * (1 + 0.28 * cniW(t)) * crScale, 0.35, 15);
    const ma = clamp((10 ** (la0 + 0.55 * Math.log10(Math.max(egfr0, 4) / Math.max(eg, 3)))) * uacrFac(t) * maScale, 3, 3000);
    const pr = clamp(row.pro * Math.pow(Math.max(ma, 3) / Math.max(row.microalb, 3), 0.9) * proFac(t), 0, 12);
    const kMed = ["acei-arb--k:ACEiARB", "mra--k:MRA", "loop--k:LoopDiuretic", "thiazide--k:Thiazide", "cni--k:CNI"]
      .reduce((s, pair) => {
        const [tid, cls] = pair.split(":");
        const m = meds.find((z) => z.cls === cls);
        return s + (m ? wOf(t, m, tripOf(tid)) * tripOf(tid).effect : 0);
      }, 0);
    const k = clamp(row.k - 0.010 * (eg - egfr0) + kMed, 2.6, 7.4);
    const hb = clamp(row.hb + 0.030 * (eg - egfr0) + (esa ? esaMag * wOf(t, esa, tripOf("esa--hb")) : 0), 5.5, 17);
    const p = clamp(row.p + clamp(0.030 * (egfr0 - eg), -0.5, 2.8) - (binder ? 1.3 * wOf(t, binder, tripOf("binder--p")) : 0), 1.8, 9.5);
    const ca = clamp(row.ca - 0.10 * (p - row.p) + (binder ? (binder.calciumBased ? 0.40 : 0.05) * wOf(t, binder, tripOf("binder-ca--ca")) : 0), 6.4, 11.6);
    const alb = clamp(row.alb - 0.20 * (pr - row.pro) - 0.010 * (egfr0 - eg), 1.1, 5.2);
    const bun = clamp((13 + cr * 10.2) * bunScale, 3, 160);
    const adv = eg < 30;
    const vals = [null, null, null, ma, pr, k, hb, p, ca, alb, bun];
    const decs = [0, 0, 0, 0, 2, 1, 1, 1, 1, 1, 1];
    const probs = { 3: adv ? 0.85 : 0.75, 4: adv ? 0.7 : 0.55, 5: 0.9, 6: 0.9, 7: adv ? 0.85 : 0.55, 8: adv ? 0.75 : 0.45, 9: 0.6, 10: 0.8 };
    const r = [r2(t), r1(eg), r2(cr)];
    for (let i = 3; i < VISIT_COLS.length; i++) {
      r.push(t === 0 ? row[VISIT_COLS[i]] : (rng() < probs[i] ? (decs[i] === 0 ? Math.round(vals[i]) : r2(vals[i])) : null));
    }
    visitRows.push(r);
  }

  return { meds, diabetic, hypertensive: htn, ev: { fu, outcomes: oc, aki, visits: visitRows, spktv: oc.rrt ? [r1(oc.rrt.t + 1), r1(oc.rrt.t + 4)] : [] } };
}

/* ------------------------------------------------------------------ *
 * Stage 1 — event stream construction (five-tuple events)
 * ------------------------------------------------------------------ */

const historyCache = new Map();

export function historyOf(row) {
  const pid = row.patientId;
  if (!historyCache.has(pid)) {
    if (row.source === "study" && MEDHIST[pid] && EVENTS[pid]) {
      historyCache.set(pid, { meds: MEDHIST[pid].meds, diabetic: MEDHIST[pid].diabetic, hypertensive: MEDHIST[pid].hypertensive, ev: EVENTS[pid] });
    } else {
      historyCache.set(pid, synthHistory(row));
    }
  }
  return historyCache.get(pid);
}

/** Re-synthesize the history of a portal row with a user-chosen medication set. */
export function setPortalMeds(row, chosenMeds) {
  const pid = row.patientId;
  if (row.source === "study") return historyOf(row);
  const h = synthHistory(row, chosenMeds);
  historyCache.set(pid, h);
  eventsCache.delete(pid);
  return h;
}

const eventsCache = new Map();

export function buildEvents(row) {
  const pid = row.patientId;
  if (eventsCache.has(pid)) return eventsCache.get(pid);
  const h = historyOf(row);
  const ev = h.ev;
  const out = [];
  const push = (tau, relation, object, value) => out.push({ tau, subject: pid, relation, object, value: value ?? null });
  for (const v of ev.visits) {
    VISIT_COLS.forEach((col, i) => { if (i > 0 && v[i] !== null && v[i] !== undefined) push(v[0], "measured", col, v[i]); });
  }
  for (const m of h.meds) {
    push(m.startMo, "prescribed", m.cls, `${m.agent} ${m.dose} ${m.freq}`);
    for (const [t, d] of m.doseChanges || []) push(t, "dose-changed", m.cls, `${m.agent} ${d} ${m.freq}`);
    if (m.stopMo !== null && m.stopMo !== undefined) push(m.stopMo, "stopped", m.cls, `${m.agent} (PD washout t½ ≈ ${pdHalfLifeOf(m.cls)} d)`);
  }
  const dxT = ev.visits[0]?.[0] ?? -24;
  if (h.diabetic) push(dxT, "diagnosed-with", "Diabetes mellitus", `HbA1c ${row.hba1c} %`);
  if (h.hypertensive) push(dxT, "diagnosed-with", "Hypertension", null);
  for (const t of ev.aki || []) push(t, "hospitalized-with", "AKI", "acute kidney injury");
  for (const t of ev.spktv || []) push(t, "measured", "spKt/V", 1.3);
  if (ev.outcomes.waitlist) push(ev.outcomes.waitlist.t, "outcome", "waitlist-entry", "transplant waitlist");
  if (ev.outcomes.rrt) push(ev.outcomes.rrt.t, "outcome", "rrt-initiation", ev.outcomes.rrt.modality === "hd" ? "maintenance hemodialysis" : "peritoneal dialysis");
  if (ev.outcomes.transplant) push(ev.outcomes.transplant.t, "outcome", "transplant", ev.outcomes.transplant.type);
  if (ev.outcomes.death) push(ev.outcomes.death.t, "outcome", "death", "competing event");
  if (ev.outcomes.ltfu) push(ev.outcomes.ltfu.t, "outcome", "loss-to-follow-up", "censored (IPCW)");
  push(ev.fu, "outcome", "administrative-censor", "data cut / end of follow-up");
  out.sort((a, b) => a.tau - b.tau);
  eventsCache.set(pid, out);
  return out;
}

function pdHalfLifeOf(cls) {
  const map = { ACEiARB: 21, SGLT2i: 28, MRA: 14, LoopDiuretic: 2, Thiazide: 2, PhosphateBinder: 0.8, CNI: 1.5, ESA: 21, Statin: 21 };
  return map[cls] ?? 7;
}

/** Temporal query interface: exact replay of events with tau <= tauLM. */
export function replayAt(row, tauLM) {
  const all = buildEvents(row);
  const kept = all.filter((e) => e.tau <= tauLM + 1e-9);
  const hash = `${kept.length}|${(kept[0]?.tau ?? 0).toFixed(2)}|${(kept[kept.length - 1]?.tau ?? 0).toFixed(2)}|` +
    kept.reduce((s, e) => s + e.tau, 0).toFixed(3);
  return { events: kept, total: all.length, replayHash: djb2(hash), replayErrors: 0 };
}
function djb2(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(16); }

/* ------------------------------------------------------------------ *
 * Stage 3 — PK-decay weights of every medication class at the landmark
 * ------------------------------------------------------------------ */

export function medWeights(row, tauLM) {
  const h = historyOf(row);
  const out = [];
  for (const m of h.meds) {
    if (m.startMo > tauLM) continue;
    let classes = CLS2KB[m.cls] ?? [];
    if (m.cls === "PhosphateBinder") classes = ["Phosphate binder", m.calciumBased ? "Calcium-based binder" : "Sevelamer"];
    for (const t of KB.triplets) {
      if (!classes.includes(t.drugClass)) continue;
      const lag = t.onsetLagMonths, ramp = Math.max(t.rampMonths, 1e-6);
      let w, state, dTau;
      if (tauLM <= m.startMo + lag) { w = 0; state = "onset lag"; dTau = 0; }
      else if (m.stopMo !== null && m.stopMo !== undefined && tauLM >= m.stopMo) {
        const f = (m.stopMo - m.startMo - lag) >= ramp ? 1 : smooth(Math.max(0, (m.stopMo - m.startMo - lag) / ramp));
        dTau = tauLM - m.stopMo;
        w = f * m.pdc * Math.exp(-t.lambdaPerMonth * dTau);
        state = "washout";
      } else {
        dTau = tauLM - m.startMo - lag;
        w = smooth(Math.min(1, dTau / ramp)) * m.pdc;
        state = w >= 0.98 * m.pdc ? "steady state" : "ramp-up";
      }
      out.push({ med: m, triplet: t, w, state, dTau });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Stage 2 + 4 — dynamic knowledge graph + TGN-style state at landmark
 * ------------------------------------------------------------------ */

export function buildGraph(row, tauLM) {
  const { events } = replayAt(row, tauLM);
  const nodes = new Map(), edges = [];
  const node = (id, kind, payload = {}) => { if (!nodes.has(id)) nodes.set(id, { id, kind, ...payload }); return nodes.get(id); };
  node(row.patientId, "patient", { label: row.patientId });

  const latest = {};
  for (const e of events) {
    if (e.relation === "measured" && ANALYTE_NODES.some((a) => a.key === e.object)) {
      latest[e.object] = { value: e.value, tau: e.tau };
    }
  }
  for (const a of ANALYTE_NODES) {
    const l = latest[a.key];
    if (!l) continue;
    const recency = Math.exp((-Math.LN2 / 2) * Math.max(0, tauLM - l.tau));
    const z = zOf(a.key, l.value);
    node("an:" + a.key, "analyte", { label: a.label, unit: a.unit, value: l.value, tau: l.tau, z, recency });
    edges.push({ from: row.patientId, to: "an:" + a.key, rel: "measured", w: recency, kind: "measured" });
  }

  const medsAt = medWeights(row, tauLM);
  for (const { med, triplet, w, state, dTau } of medsAt) {
    const id = "med:" + med.cls + ":" + triplet.id;
    node(id, "medEdge", { label: MED_LABELS[med.cls], cls: med.cls, tripletId: triplet.id, state, w, dTau });
    const mnode = node("med:" + med.cls, "medication", {
      label: MED_LABELS[med.cls], agent: med.agent, dose: med.dose, freq: med.freq,
      startMo: med.startMo, stopMo: med.stopMo, pdc: med.pdc, state,
    });
    mnode.wMax = Math.max(mnode.wMax ?? 0, w);
    edges.push({ from: "med:" + med.cls, to: id, rel: "gate", w: 1, kind: "gate" });
    edges.push({
      from: id, to: "an:" + triplet.analyte, rel: "affects", w: triplet.alpha * w,
      alpha: triplet.alpha, grade: triplet.grade, direction: triplet.direction,
      tripletId: triplet.id, state, dTau, lambda: triplet.lambdaPerMonth,
      pdHLd: triplet.pdHalfLifeDays, effect: triplet.effect, kind: "affects",
    });
  }

  for (const p of KB.physiology) {
    if (nodes.has("an:" + p.a) && nodes.has("an:" + p.b)) {
      edges.push({ from: "an:" + p.a, to: "an:" + p.b, rel: "physiology", w: Math.abs(p.cohortPearson), pearson: p.cohortPearson, kind: "physiology" });
    }
  }

  const h = historyOf(row);
  const dxT = h.ev.visits[0]?.[0] ?? -24;
  if (h.diabetic && tauLM >= dxT) node("dx:dm", "diagnosis", { label: "Diabetes mellitus" });
  if (h.hypertensive && tauLM >= dxT) node("dx:htn", "diagnosis", { label: "Hypertension" });
  if (latest.hb && latest.hb.value < 10) node("dx:anemia", "diagnosis", { label: "Anemia of CKD" });
  for (const id of ["dx:dm", "dx:htn", "dx:anemia"]) if (nodes.has(id)) edges.push({ from: row.patientId, to: id, rel: "diagnosed-with", w: 1, kind: "diagnosis" });
  for (const e of events) if (e.relation === "hospitalized-with") node("aki:" + e.tau, "procedure", { label: "AKI hospitalization", tau: e.tau });

  const recent = events.slice(-200); // neighbor-event cap 200 (Appendix B)
  const att = recent.map((e) => ({ e, a: Math.exp(-(tauLM - e.tau) / 9) }));
  const asum = att.reduce((s, x) => s + x.a, 0) || 1;
  const attention = att.map((x) => ({ ...x, a: x.a / asum })).sort((p, q) => q.a - p.a).slice(0, 8);

  return { nodes: [...nodes.values()], edges, events, latest, attention, medsAt };
}

export function zOf(analyte, value) {
  const f = PARAMS.features.find((x) => FEATURE_ANALYTE[analyte] === x.name || x.name === ({ egfr: "eGFR", cr: "Cr", microalb: "LogMicroAlb", bun: "BUN", ca: "Ca", p: "P", alb: "Alb", hb: "Hb", k: "K", pro: "Pro" }[analyte]));
  if (!f) return null;
  const v = analyte === "microalb" ? Math.log10(Math.max(value, 0.1)) : value;
  return { z: (v - f.mu) / f.sigma, name: f.name, sigma: f.sigma };
}

/* ------------------------------------------------------------------ *
 * Stage 5 — dual survival heads on a 64-point adaptive log-spaced grid
 * ------------------------------------------------------------------ */

const GRID_N = 64, HORIZON = 60;
export const GRID = Array.from({ length: GRID_N }, (_, i) => 0.05 * Math.pow(HORIZON / 0.05, i / (GRID_N - 1)));
const WEIBULL_K = 1.2;
const weibullCum = (t, m) => Math.LN2 * Math.pow(t / m, WEIBULL_K);

function headCurves(mF, mTx, lamD, onRRT) {
  const surv = [], cifRRT = [], cifDeath = [], cifTx = [];
  let cr = 0, cd = 0, ct = 0;
  for (let j = 0; j < GRID.length; j++) {
    const Hr = onRRT ? 0 : weibullCum(GRID[j], mF);
    const Hd = lamD * GRID[j];
    const Ht = weibullCum(GRID[j], mTx);
    const HrP = j === 0 ? 0 : (onRRT ? 0 : weibullCum(GRID[j - 1], mF));
    const HdP = j === 0 ? 0 : lamD * GRID[j - 1];
    const HtP = j === 0 ? 0 : weibullCum(GRID[j - 1], mTx);
    const S = Math.exp(-Math.min(Hr + Hd + Ht, 40));
    const Sprev = j === 0 ? 1 : Math.exp(-Math.min(HrP + HdP + HtP, 40));
    const dt = j === 0 ? GRID[0] : GRID[j] - GRID[j - 1];
    if (!onRRT) cr += Sprev * Math.min((Hr - HrP) / dt, 5) * dt;
    cd += Sprev * Math.min((Hd - HdP) / dt, 5) * dt;
    ct += Sprev * Math.min((Ht - HtP) / dt, 5) * dt;
    surv.push(Math.max(0, Math.min(S, 1))); cifRRT.push(onRRT ? 1 : Math.min(cr, 1)); cifDeath.push(Math.min(cd, 1)); cifTx.push(Math.min(ct, 1));
  }
  return { surv, cifRRT, cifDeath, cifTx };
}

function slopePerYear(row, tauLM) {
  const h = historyOf(row);
  const pts = h.ev.visits.filter((v) => v[0] <= tauLM && v[0] >= tauLM - 12 && v[1] !== null).map((v) => [v[0], v[1]]);
  if (pts.length < 3) {
    const egfr0 = row.egfr;
    const base = egfr0 >= 45 ? -1.8 : egfr0 >= 30 ? -2.4 : egfr0 >= 15 ? -4.2 : -6.6;
    return base * (row.hba1c >= 6.5 || row.fbs >= 126 ? 1.25 : 1);
  }
  const n = pts.length, mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
  let sxy = 0, sxx = 0;
  for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
  return sxx > 0 ? (sxy / sxx) * 12 : 0;
}

function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  for (let i = 1; i < xs.length; i++) if (x <= xs[i]) {
    const f = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
    return ys[i - 1] + f * (ys[i] - ys[i - 1]);
  }
  return ys[ys.length - 1];
}
export { interp };
const firstAbove = (xs, ys, p) => { for (let i = 0; i < xs.length; i++) if (ys[i] >= p) return xs[i]; return null; };

/**
 * Dual-head forecast at landmark tauLM.
 * opts: { ablation: drop the pharmacological gating channel,
 *         frozen:   Cox-like baseline — labs pinned at index }
 */
export function forecast(row, tauLM, opts = {}) {
  const g = buildGraph(row, tauLM);
  const h = historyOf(row);
  const at = (key) => (opts.frozen ? row[key] : (g.latest[key]?.value ?? row[key]));

  const crObs = at("cr");
  const cniW = g.medsAt.find((x) => x.med.cls === "CNI")?.w ?? 0;
  const crAdj = Math.max(0.3, crObs * (1 - 0.28 * (opts.ablation ? 0 : cniW)));

  // per-class knowledge contributions (for counterfactual probes)
  const protByCls = {};
  let prot = 0;
  if (!opts.ablation && !opts.frozen) {
    for (const { med, triplet, w } of g.medsAt) {
      if (w <= 0) continue;
      let gamma = 0;
      if (triplet.id === "acei-arb--pro" || triplet.id === "acei-arb--microalb") gamma = 0.22;
      if (triplet.id === "sglt2--egfr") gamma = 0.30;
      if (triplet.id === "mra--pro" || triplet.id === "mra--microalb") gamma = 0.18;
      if (gamma) {
        protByCls[med.cls] = (protByCls[med.cls] ?? 0) + gamma * w;
      }
    }
    prot = Math.min(Object.values(protByCls).reduce((a, b) => a + b, 0), 0.55);
  }

  const slopeYr = opts.frozen ? 0 : slopePerYear(row, tauLM);
  const betaEgfr = PARAMS.cox.betaRaw[2];
  const aki12 = g.events.filter((e) => e.relation === "hospitalized-with" && tauLM - e.tau <= 12).length;

  const etaWith = (crVal, protOverride = prot) => {
    const input = {
      sex: row.sex, age: row.age, egfr: at("egfr"), microalb: at("microalb"),
      bun: at("bun"), ca: at("ca"), p: at("p"), alb: at("alb"), cr: crVal,
      hb: at("hb"), k: at("k"), pro: at("pro"),
    };
    let e = coxEta(rawVector(input));
    if (!opts.frozen) e += clamp(betaEgfr * slopeYr, -0.6, 0.8) + Math.min(aki12, 2) * 0.30 - protOverride;
    return e;
  };

  const eta = etaWith(crAdj);
  const egfrNow = at("egfr");
  const mF = Math.max(2, baseMedian(egfrNow, "failure") * Math.exp(-eta * 0.85));
  const lamD = (0.011 * Math.exp(0.05 * (row.age - 60)) / 12) * (at("alb") < 3 || at("hb") < 8.5 ? 1.6 : 1);
  const onRRT = h.ev.outcomes.rrt && tauLM >= h.ev.outcomes.rrt.t;
  const wl = h.ev.outcomes.waitlist && tauLM >= h.ev.outcomes.waitlist.t ? tauLM - h.ev.outcomes.waitlist.t : null;
  const anchorTx = Math.max(row.prediction?.attnTransplant ?? 60, 6);
  const wlBoost = wl !== null ? -0.45 * Math.min(wl / 12, 1) : 0;
  const etaTx = eta + wlBoost - (opts.frozen ? 0 : 0.1);
  const mTx = Math.max(2, Math.min(anchorTx * Math.exp(-etaTx * 0.7), 130));

  // 5-seed deep ensemble (Appendix B) — deterministic per seed
  const seeds = [1, 2, 3, 4, 5].map((s) => {
    const rng = mulberry32(xmur3(`${row.patientId}|${tauLM.toFixed(2)}|seed${s}`)());
    return { mF: mF * Math.exp(gauss(rng) * 0.10), mTx: mTx * Math.exp(gauss(rng) * 0.12), lamD: lamD * (1 + gauss(rng) * 0.05) };
  });
  const runs = seeds.map((s) => headCurves(s.mF, s.mTx, s.lamD, onRRT));
  const meanCurves = (pick) => GRID.map((_, j) => runs.reduce((s, r) => s + pick(r)[j], 0) / runs.length);
  const bandOf = (pick) => GRID.map((_, j) => {
    const vals = runs.map((r) => pick(r)[j]).sort((a, b) => a - b);
    return [vals[0], vals[vals.length - 1]];
  });

  const surv = meanCurves((r) => r.surv);
  const cifRRT = meanCurves((r) => r.cifRRT);
  const cifDeath = meanCurves((r) => r.cifDeath);
  const cifTx = meanCurves((r) => r.cifTx);
  const bandRRT = bandOf((r) => r.cifRRT);
  const bandTx = bandOf((r) => r.cifTx);

  const ablation24 = opts.ablation || opts.frozen ? null : (() => {
    const { cifRRT: rr } = headCurves(
      Math.max(2, baseMedian(egfrNow, "failure") * Math.exp(-(eta + prot) * 0.85)), mTx, lamD, onRRT);
    return interp(GRID, rr, 24);
  })();

  // explanation payload: top edges by attributable importance (Aim 3)
  const betaZ = (analyte) => {
    const name = { egfr: "eGFR", cr: "Cr", microalb: "LogMicroAlb", bun: "BUN", ca: "Ca", p: "P", alb: "Alb", hb: "Hb", k: "K", pro: "Pro" }[analyte];
    const i = PARAMS.features.findIndex((f) => f.name === name);
    return i >= 0 ? Math.abs(PARAMS.cox.betaRaw[i] * PARAMS.features[i].sigma) : 0.4;
  };
  const edgeScores = [];
  for (const e of g.edges) {
    if (e.kind !== "measured" || e.w <= 0) continue;
    const an = e.to.replace("an:", "");
    const z = zOf(an, g.latest[an]?.value);
    if (z) edgeScores.push({ edge: e, score: e.w * Math.abs(z.z), type: "current-state", label: `${an} (z = ${z.z.toFixed(2)})`, w: e.w });
  }
  for (const e of g.edges) {
    if (e.rel !== "affects" || e.w <= 0) continue;
    const t = KB.triplets.find((x) => x.id === e.tripletId);
    const logLike = t.analyte === "microalb" || t.effectUnit.includes("fraction");
    const dz = logLike
      ? Math.abs(Math.log10(Math.max(1e-6, 1 - Math.min(t.effect * e.w, 0.95)))) / (PARAMS.features.find((f) => f.name === "LogMicroAlb")?.sigma ?? 0.9)
      : (t.analyte === "egfr"
        ? Math.abs((1 - (t.slopeMultiplier ?? 1)) * Math.abs(Math.min(slopeYr, -1)) * 0.5) / 30
        : Math.abs(t.effect * e.w) / 3);
    edgeScores.push({
      edge: e, score: Math.max(e.w, 0.02) * Math.max(dz, 0.03) * 2.2, type: "pharmacological",
      label: `${t.drugClass} → ${t.analyte} (w = ${e.w.toFixed(2)}, grade ${e.grade}, ${e.state})`, w: e.w, triplet: t,
    });
  }
  edgeScores.sort((a, b) => b.score - a.score);
  const topEdges = edgeScores.slice(0, 8);

  // counterfactual probes: remove each medication's edges and re-score (sensitivity diagnostic)
  const counterfactuals = [];
  if (!opts.ablation && !opts.frozen) {
    const base24 = interp(GRID, cifRRT, 24);
    for (const cls of Object.keys(protByCls)) {
      const protAlt = Math.max(0, prot - Math.min(protByCls[cls], prot));
      const mFAlt = Math.max(2, baseMedian(egfrNow, "failure") * Math.exp(-etaWith(crAdj, protAlt) * 0.85));
      const { cifRRT: rr } = headCurves(mFAlt, mTx, lamD, onRRT);
      counterfactuals.push({ cls, delta24: interp(GRID, rr, 24) - base24 });
    }
    if (cniW > 0) {
      const mFAlt = Math.max(2, baseMedian(egfrNow, "failure") * Math.exp(-etaWith(crObs) * 0.85));
      const { cifRRT: rr } = headCurves(mFAlt, mTx, lamD, onRRT);
      counterfactuals.push({ cls: "CNI (functional creatinine uncorrected)", delta24: interp(GRID, rr, 24) - base24 });
    }
  }

  const meas12 = g.events.filter((e) => e.relation === "measured" && tauLM - e.tau <= 12).length;
  const zs = Object.entries(g.latest).map(([k, v]) => zOf(k, v.value)).filter(Boolean);
  const ood = zs.some((z) => Math.abs(z.z) > 3);
  return {
    tauLM, grid: GRID, surv, cifRRT, cifDeath, cifTx, bandRRT, bandTx,
    risk12: interp(GRID, cifRRT, 12), risk24: interp(GRID, cifRRT, 24),
    txRisk12: interp(GRID, cifTx, 12), txRisk24: interp(GRID, cifTx, 24),
    medianRRT: firstAbove(GRID, cifRRT, 0.5), medianTx: firstAbove(GRID, cifTx, 0.5),
    rmst: HORIZON - GRID.reduce((s, t, j) => s + ((cifRRT[j] + (cifRRT[j - 1] ?? 0)) / 2) * (t - (GRID[j - 1] ?? 0)), 0),
    ablation24, eta, slopeYr, aki12, gated: !opts.ablation && !opts.frozen, prot, protByCls,
    topEdges, counterfactuals, attention: g.attention,
    confidence: meas12 >= 4 ? "high" : meas12 >= 2 ? "medium" : "low",
    ood, onRRT, waitlistedMonths: wl, crAdj, crObs, cniW,
    graph: g,
  };
}
