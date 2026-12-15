// lib/ic-deck/centerbridge.ts
//
// The Centerbridge returns test: three hurdles one deal must clear. The only
// typed inputs are market type and deal type; every number comes from the
// model (yields on cost, unlevered IRR, going-in, WALT, each labeled with its
// cell), unless overridden on the IC Deck page. No slide code here; deck.ts draws the
// result, so the logic can be tested on its own.
//
// Criteria:
//   1. Untrended yield on cost: Existing >= 7.00%, Growth >= 7.50%
//   2. Stabilized yield on cost: Lease-up >= 8.00%; Single-user with WALT at
//      closing > 18 months: Existing >= 7.50%, Growth >= 7.75%; Single-user
//      with WALT <= 18 months is not eligible for the single-user test
//   3. Unlevered IRR >= 11.00%
//
// Rates are decimals (0.0725 = 7.25%). WALT is in months.

import type { ModelSummary } from "./model";

export type MarketType = "existing" | "growth";
export type DealType = "single-user" | "lease-up";

export interface CenterbridgeInputs {
  marketType: MarketType | null;
  dealType: DealType | null;
  untrendedYoc: number | null;
  stabilizedYoc: number | null;
  waltMonths: number | null;
  unleveredIrr: number | null;
  /** In-place NOI / purchase price. Informational only: no target, not counted in the banner. */
  goingInYield: number | null;
}

export const EMPTY_CENTERBRIDGE: CenterbridgeInputs = {
  marketType: null, dealType: null, untrendedYoc: null, stabilizedYoc: null,
  waltMonths: null, unleveredIrr: null, goingInYield: null,
};

/**
 * The untrended yield on cost basis, in one place. Default: mark-to-market NOI
 * (market rent at closing, no growth) over all-in cost, the Assumptions tab's
 * "MTM Cap Rate vs. All-in Cost" (14555: J7). Switch to "in-place-all-in" for
 * in-place NOI over all-in cost: the going-in row's $ NOI over the all-in
 * basis (14555: K5 / L7).
 */
export type UntrendedBasis = "mtm-all-in" | "in-place-all-in";
export const UNTRENDED_BASIS: UntrendedBasis = "mtm-all-in";

/** Where the Centerbridge slide sits in the exec summary: right after the Executive Summary. */
export const CENTERBRIDGE_SLIDE = 3;
export const UNTRENDED_BASIS_LABEL: Record<UntrendedBasis, string> = {
  "mtm-all-in": "MTM NOI / all-in cost",
  "in-place-all-in": "In-place NOI / all-in cost",
};

export const TARGETS = {
  untrended: { existing: 0.07, growth: 0.075 },
  stabilized: { leaseUp: 0.08, singleUser: { existing: 0.075, growth: 0.0775 } },
  irr: 0.11,
  /** Single-user deals need a WALT at closing above this many months. */
  minWaltMonths: 18,
} as const;

/** Where a value came from: typed on the deal, or read from the model. */
export type Source = "manual" | "model";
export interface Resolved extends CenterbridgeInputs {
  sources: Partial<Record<keyof CenterbridgeInputs, { from: Source; detail?: string }>>;
  basis: UntrendedBasis;
}

export type Status = "pass" | "fail" | "needs-input" | "not-eligible";
export type TestKey = "untrended" | "stabilized" | "irr";

export interface TestResult {
  key: TestKey;
  label: string;
  /** The rule as written, e.g. "Existing ≥ 7.00% · Growth ≥ 7.50%". */
  criterion: string;
  target: number | null;
  /** Shown when the target can't be chosen yet, e.g. "7.00% / 7.50%". */
  targetText: string;
  deal: number | null;
  varianceBps: number | null;
  status: Status;
  note: string | null;
  /** Inputs still blank that this test needs. */
  missing: string[];
  fromModel: boolean;
}

export interface CenterbridgeResult {
  inputs: Resolved;
  tests: TestResult[];
  misses: TestResult[];
  needsInput: TestResult[];
  /** text is exactly "Meets all Centerbridge criteria" or "Misses N of 3" (or the awaiting-input line); detail names the tests. */
  banner: { text: string; tone: "pass" | "fail" | "needs-input"; detail: string };
  takeaway: string;
  /** Informational KPI, never tested or counted. */
  goingIn: { value: number | null; fromModel: boolean; ref: string | null };
  basis: { key: UntrendedBasis; label: string };
}

const FIELD_LABELS: Record<keyof CenterbridgeInputs, string> = {
  marketType: "market type",
  dealType: "deal type",
  untrendedYoc: "untrended yield on cost",
  stabilizedYoc: "stabilized yield on cost",
  waltMonths: "WALT at closing",
  unleveredIrr: "unlevered IRR",
  goingInYield: "going-in yield",
};

export const pct = (v: number | null | undefined, d = 2) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
export const bps = (v: number | null | undefined) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)} bps`);
const ge = "≥";

// ---- input parsing (API body, saved jsonb) -----------------------------------
const rate = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[%,\s]/g, ""));
  if (!Number.isFinite(n)) return null;
  // Accept 7.25 or 0.0725 for 7.25%. Nothing in these tests is above 100%.
  const d = Math.abs(n) > 1 ? n / 100 : n;
  return d < -1 || d > 1 ? null : d;
};
const months = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 && n < 2400 ? n : null;
};

/** Validates a saved or posted inputs object; anything unreadable is left blank. */
export function parseCenterbridgeInputs(value: unknown): CenterbridgeInputs {
  const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const market = String(v.marketType ?? "").toLowerCase();
  const deal = String(v.dealType ?? "").toLowerCase().replace(/[\s_]/g, "-");
  return {
    marketType: market === "existing" || market === "growth" ? market : null,
    dealType: deal === "single-user" || deal === "lease-up" ? deal : null,
    untrendedYoc: rate(v.untrendedYoc),
    stabilizedYoc: rate(v.stabilizedYoc),
    waltMonths: months(v.waltMonths),
    unleveredIrr: rate(v.unleveredIrr),
    goingInYield: rate(v.goingInYield),
  };
}

/**
 * Applies an edit to the saved inputs. Only the fields present in `patch`
 * change, so a form that shows five fields can't wipe the other two (the IRR
 * and WALT overrides set on the IC Deck page). Returns null when there is
 * nothing to write: no patch, or nothing saved and nothing entered.
 */
export function mergeCenterbridgeInputs(saved: unknown, patch: unknown): CenterbridgeInputs | null {
  if (!patch || typeof patch !== "object") return null;
  const incoming = parseCenterbridgeInputs(patch);
  const merged = { ...parseCenterbridgeInputs(saved) };
  for (const k of Object.keys(EMPTY_CENTERBRIDGE) as Array<keyof CenterbridgeInputs>) {
    if (k in (patch as object)) (merged as Record<string, unknown>)[k] = incoming[k];
  }
  return saved || Object.values(merged).some((v) => v !== null) ? merged : null;
}

// ---- model fallback -----------------------------------------------------------
/**
 * Manual entries win. Blank unlevered IRR and WALT come from the model:
 *  - Unlevered IRR: Pro Forma returns block, the "IRR" row under the
 *    "Unlevered" column (E8 in the Dalfen UW template, = 'Monthly CF'!E11).
 *  - WALT: Rent Roll "Total" row, "Remaining Term (mo.)" column (K18 in the
 *    template). Despite the heading, that total is SF-weighted *years*
 *    (SUMPRODUCT(months, SF) / SF / 12); each tenant's months are counted
 *    from 'Pro Forma'!K10, the Year 0 date = acquisition/closing. x12 = months.
 */
export function resolveCenterbridgeInputs(saved: CenterbridgeInputs | null | undefined, model: ModelSummary | null, basis: UntrendedBasis = UNTRENDED_BASIS): Resolved {
  const base = { ...EMPTY_CENTERBRIDGE, ...(saved ?? {}) };
  const sources: Resolved["sources"] = {};
  for (const k of Object.keys(base) as Array<keyof CenterbridgeInputs>) if (base[k] != null) sources[k] = { from: "manual" };
  const out: CenterbridgeInputs = { ...base };
  const t = model?.trace ?? {};
  // Fill one blank field from the model; `ref` names the cell(s), confirmed by label in trace.ts.
  const fill = (k: keyof CenterbridgeInputs, value: number | null | undefined, ref: string | undefined, what: string) => {
    if (out[k] != null || value == null || !Number.isFinite(value)) return;
    (out as unknown as Record<string, unknown>)[k] = value;
    sources[k] = { from: "model", detail: ref ? `${ref} (${what})` : what };
  };
  if (basis === "mtm-all-in") {
    fill("untrendedYoc", t.mtmAllIn?.value ?? model?.yields.mtmCapAllIn, t.mtmAllIn?.ref, "MTM Cap Rate vs. All-in Cost");
  } else {
    const noi = t.inPlaceNoi?.value, cost = t.allInBasis?.value ?? model?.totalCost.amount ?? undefined;
    fill("untrendedYoc", noi != null && cost ? noi / cost : null, t.inPlaceNoi && t.allInBasis ? `${t.inPlaceNoi.ref} / ${t.allInBasis.ref}` : undefined, "in-place NOI / all-in cost");
  }
  fill("stabilizedYoc", t.stabilizedYoc?.value ?? model?.yields.returnOnCostAtExit, t.stabilizedYoc?.ref, t.stabilizedYoc?.label.replace(/, % Cap Rate$/, "") ?? "Return on Cost at Exit");
  // Always the unlevered IRR, never the levered headline.
  fill("unleveredIrr", t.unleveredIrr?.value ?? model?.returns.unlevered.irr, t.unleveredIrr?.ref, "Unlevered IRR");
  fill("goingInYield", t.goingIn?.value ?? model?.yields.goingIn, t.goingIn?.ref, "Going-in Cap Rate: in-place NOI / purchase price");
  const waltYears = t.waltYears?.value ?? model?.rentRoll.waltYears;
  // The Rent Roll total is SF-weighted *years* despite its "(mo.)" heading; x12 = months.
  fill("waltMonths", waltYears != null ? Math.round(waltYears * 12 * 10) / 10 : null, t.waltYears?.ref, `Rent Roll total WALT, ${waltYears?.toFixed(2)} yrs x 12`);
  return { ...out, sources, basis };
}

// ---- the tests ----------------------------------------------------------------
// Compare in whole hundredths of a basis point so 0.07 typed as "7" still clears 7.00%.
const clears = (deal: number, target: number) => Math.round(deal * 1e6) >= Math.round(target * 1e6);
const variance = (deal: number | null, target: number | null) => (deal == null || target == null ? null : Math.round((deal - target) * 1e4));

function measured(key: TestKey, label: string, criterion: string, target: number | null, targetText: string, deal: number | null, missing: string[], fromModel = false): TestResult {
  const status: Status = missing.length || deal == null || target == null ? "needs-input" : clears(deal, target) ? "pass" : "fail";
  return { key, label, criterion, target, targetText: target != null ? `${ge} ${pct(target)}` : targetText, deal, varianceBps: variance(deal, target), status, note: null, missing, fromModel };
}

export function evaluateCenterbridge(inputs: Resolved): CenterbridgeResult {
  const i = inputs;
  const blank = (...keys: Array<keyof CenterbridgeInputs>) => keys.filter((k) => i[k] == null).map((k) => FIELD_LABELS[k]);
  const fromModel = (k: keyof CenterbridgeInputs) => i.sources[k]?.from === "model";

  // 1. Untrended yield on cost (all deals).
  const untrended = measured("untrended", "Untrended Yield on Cost",
    `Existing ${ge} ${pct(TARGETS.untrended.existing)} · Growth ${ge} ${pct(TARGETS.untrended.growth)}`,
    i.marketType ? TARGETS.untrended[i.marketType] : null,
    `${pct(TARGETS.untrended.existing)} / ${pct(TARGETS.untrended.growth)}`,
    i.untrendedYoc, blank("marketType", "untrendedYoc"), fromModel("untrendedYoc"));

  // 2. Stabilized yield on cost: the rule depends on the deal type. Lease-up
  // deals never need WALT.
  const singleUserRule = `Single-user, WALT > ${TARGETS.minWaltMonths} mo: Existing ${ge} ${pct(TARGETS.stabilized.singleUser.existing)} · Growth ${ge} ${pct(TARGETS.stabilized.singleUser.growth)}`;
  const leaseUpRule = `Lease-up: ${ge} ${pct(TARGETS.stabilized.leaseUp)}, both market types`;
  const stabCriterion = i.dealType === "lease-up" ? leaseUpRule : i.dealType === "single-user" ? singleUserRule : `${leaseUpRule} · ${singleUserRule}`;
  let stabilized: TestResult;
  if (i.dealType === "lease-up") {
    stabilized = measured("stabilized", "Stabilized Yield on Cost", stabCriterion, TARGETS.stabilized.leaseUp, "", i.stabilizedYoc, blank("stabilizedYoc"), fromModel("stabilizedYoc"));
  } else if (i.dealType === "single-user") {
    const walt = i.waltMonths;
    if (walt != null && walt <= TARGETS.minWaltMonths) {
      stabilized = {
        key: "stabilized", label: "Stabilized Yield on Cost", criterion: stabCriterion,
        target: null, targetText: `WALT > ${TARGETS.minWaltMonths} mo`, deal: i.stabilizedYoc, varianceBps: null,
        status: "not-eligible", note: `Not eligible for single-user test: WALT at closing is ${fmtMonths(walt)}${fromModel("waltMonths") ? " (from model)" : ""}, ${TARGETS.minWaltMonths} months or less.`,
        missing: [], fromModel: fromModel("stabilizedYoc"),
      };
    } else {
      const target = i.marketType ? TARGETS.stabilized.singleUser[i.marketType] : null;
      stabilized = measured("stabilized", "Stabilized Yield on Cost", stabCriterion, target,
        `${pct(TARGETS.stabilized.singleUser.existing)} / ${pct(TARGETS.stabilized.singleUser.growth)}`,
        i.stabilizedYoc, blank("marketType", "stabilizedYoc", "waltMonths"), fromModel("stabilizedYoc"));
      if (walt != null && stabilized.status !== "needs-input") stabilized.note = `Single-user, WALT at closing ${fmtMonths(walt)}${fromModel("waltMonths") ? " (from model)" : ""}.`;
    }
  } else {
    stabilized = measured("stabilized", "Stabilized Yield on Cost", stabCriterion, null, "Set deal type", i.stabilizedYoc, blank("dealType", "stabilizedYoc"), fromModel("stabilizedYoc"));
  }

  // 3. Unlevered IRR.
  const irr = measured("irr", "Unlevered IRR", `${ge} ${pct(TARGETS.irr)}`, TARGETS.irr, "", i.unleveredIrr, blank("unleveredIrr"), fromModel("unleveredIrr"));
  if (fromModel("unleveredIrr")) irr.note = `From the model: ${i.sources.unleveredIrr?.detail ?? "Unlevered IRR"}.`;

  const tests = [untrended, stabilized, irr];
  const misses = tests.filter((t) => t.status === "fail" || t.status === "not-eligible");
  const needsInput = tests.filter((t) => t.status === "needs-input");
  const names = (list: TestResult[]) => list.map((t) => t.label).join(", ");
  const banner: CenterbridgeResult["banner"] = misses.length
    ? { text: `Misses ${misses.length} of ${tests.length}`, tone: "fail", detail: `${names(misses)}${needsInput.length ? ` · ${needsInput.length} awaiting input: ${names(needsInput)}` : ""}` }
    : needsInput.length
      ? { text: `No misses yet · ${needsInput.length} of ${tests.length} awaiting input`, tone: "needs-input", detail: names(needsInput) }
      : { text: "Meets all Centerbridge criteria", tone: "pass", detail: "" };
  const goingInSource = i.sources.goingInYield;
  return {
    inputs, tests, misses, needsInput, banner, takeaway: takeaway(tests, i),
    goingIn: { value: i.goingInYield, fromModel: goingInSource?.from === "model", ref: goingInSource?.from === "model" ? goingInSource.detail?.split(" (")[0] ?? null : null },
    basis: { key: i.basis, label: UNTRENDED_BASIS_LABEL[i.basis] },
  };
}

const fmtMonths = (m: number) => `${Number.isInteger(m) ? m : m.toFixed(1)} months`;

/** One line, built only from the results. */
function takeaway(tests: TestResult[], i: Resolved): string {
  const [untrended, stabilized, irr] = tests;
  const parts: string[] = [];
  const shortBy = (t: TestResult) => `${t.label.replace("Yield on Cost", "YoC")} is ${Math.abs(t.varianceBps!)} bps short of ${pct(t.target)}`;

  if (tests.every((t) => t.status === "pass")) {
    const thinnest = [...tests].sort((a, b) => a.varianceBps! - b.varianceBps!)[0];
    return `Clears all three hurdles; the thinnest cushion is ${thinnest.label} at ${bps(thinnest.varianceBps)} over ${pct(thinnest.target)}.`;
  }
  for (const t of [untrended, stabilized].filter((t) => t.status === "fail")) parts.push(shortBy(t));
  if (stabilized.status === "not-eligible") parts.push(`a ${fmtMonths(i.waltMonths!).replace(" months", "-month")} WALT at closing is too short for the single-user stabilized test`);
  if (irr.status === "fail") parts.push(shortBy(irr));
  const missing = [...new Set(tests.flatMap((t) => t.missing))];
  if (missing.length) parts.push(`${parts.length ? "still needs" : "Needs"} ${missing.join(", ")} to finish the test`);
  if (!parts.length) return "";
  const line = parts.join("; ");
  return line[0].toUpperCase() + line.slice(1) + ".";
}
