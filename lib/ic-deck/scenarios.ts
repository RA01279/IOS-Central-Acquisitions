// lib/ic-deck/scenarios.ts
//
// The deck's required sensitivities, produced by the workbook itself:
//   1. hold period x exit cap  (base hold, 12 months shorter and longer;
//      exit cap base, +/-25 and +/-50 bps)
//   2. market rent x exit cap  (-10%, -5%, base, +5%, +10%)
// Nothing here models cash flow. This module finds the model's own input cells
// by label and writes a spec; the Hopper helper (scripts/outlook-helper/
// excel-scenarios.ps1) sets those inputs in Excel, recalculates and reads the
// outputs; the results come back here to become slide tables.
//
// Market rent reaches the cash flow only through the pasted ARGUS run
// ("Argus - Base Case" and its Lease Audit / MLA tabs), so a rent scenario is a
// separate ARGUS run the analyst pastes in as "Argus - Rent -10%" (+ "Lease
// Audit - Rent -10%", "MLA - Rent -10%"). The helper swaps each into the
// model's own case slot ('Pro Forma'!B7) and recalculates.

import type { Sheet, Workbook } from "./xlsx-lite";
import { numberToCol } from "./xlsx-lite";
import type { ModelTrace, TraceKey } from "./trace";
import { evaluateCenterbridge, resolveCenterbridgeInputs, type CenterbridgeInputs } from "./centerbridge";

export const HOLD_STEP_MONTHS = 12;
export const CAP_STEPS_BPS = [-50, -25, 0, 25, 50];
export const RENT_STEPS_PCT = [-10, -5, 0, 5, 10];
/** Base case must recalculate within this of the saved model (1 bp). */
export const BASE_TOLERANCE = 0.0001;

export interface ArgusCase { name: string; tenant: string | null; area: number | null; marketRent: number | null }
/** A price × exit cap data table's place in the workbook: header row of caps, price keys in keyCol, cells from firstCol. */
export interface GridAt { sheet: string; headerRow: number; keyCol: number; firstCol: number; rows: number; cols: number }
export interface ScenarioInputs {
  /** The model's price × exit cap data tables (deal and LP), read again in Excel at each grid hold. */
  grids?: { deal: GridAt; lp: GridAt; prices: number[]; caps: number[] } | null;
  hold: { refs: string[]; base: number } | null;
  exitCap: { ref: string; base: number } | null;
  caseSwitch: { ref: string; value: string } | null;
  /** The model's own ARGUS case tabs (Base Case / Upside / Downside / Rent ±n%). */
  cases: ArgusCase[];
  /** Rent-case runs present in the workbook, by % change from base market rent. */
  rentCases: Array<{ name: string; pct: number }>;
  /** Case tabs whose lease audit is a different property from the base run. */
  staleCases: string[];
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const q = (sheet: string) => (/^[A-Za-z0-9_]+$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`);
const ref = (sheet: string, row: number, col: number) => `${q(sheet)}!${numberToCol(col)}${row}`;

function rowOf(s: Sheet, re: RegExp, col = 2, from = 1, to = 400, pick?: (row: number) => boolean) {
  for (const c of s.cells()) {
    if (c.col !== col || c.row < from || c.row > to) continue;
    if (re.test(str(c.value)) && (!pick || pick(c.row))) return c.row;
  }
  return null;
}

/** Finds the inputs the sensitivities drive, by label, in the Dalfen model layout. */
export function findScenarioInputs(book: Workbook): ScenarioInputs {
  const out: ScenarioInputs = { hold: null, exitCap: null, caseSwitch: null, cases: [], rentCases: [], staleCases: [] };
  const pf = book.sheet("Pro Forma");
  if (pf) {
    const sale = rowOf(pf, /^Month of Sale$/i);
    const saleMonths = sale ? num(pf.at(sale, 4)) : null;
    const capNoi = sale ? rowOf(pf, /^Capitalized NOI$/i, 2, sale, sale + 10, (r) => num(pf.at(r, 3)) !== null) : null;
    if (sale && saleMonths !== null && capNoi) out.hold = { refs: [ref("Pro Forma", sale, 4), ref("Pro Forma", capNoi, 3)], base: saleMonths };
    // The typed exit cap in the disposition block (column F), not the sensitivity table's copies.
    const cap = sale ? rowOf(pf, /^Exit Cap$/i, 2, sale, sale + 25, (r) => num(pf.at(r, 6)) !== null) : null;
    if (cap) out.exitCap = { ref: ref("Pro Forma", cap, 6), base: num(pf.at(cap, 6))! };
    const sw = str(pf.at(7, 2));
    if (/^(Base Case|Upside|Downside)$/i.test(sw)) out.caseSwitch = { ref: ref("Pro Forma", 7, 2), value: sw };
  }
  for (const name of book.sheetNames) {
    const m = name.match(/^Argus - (.+)$/);
    if (!m || /=>/.test(name)) continue;
    const caseName = m[1].trim();
    const la = book.sheet(`Lease Audit - ${caseName}`), mla = book.sheet(`MLA - ${caseName}`);
    let tenant: string | null = null, area: number | null = null;
    if (la) for (let r = 1; r <= 12 && !tenant; r++) {
      const t = str(la.at(r, 1)).match(/^\d+\.\s+(.+)$/);
      if (t) { tenant = t[1].trim(); area = num(la.at(r, 3)); }
    }
    const rentRow = mla ? rowOf(mla, /^Market Base Rent \(New\)$/i, 1, 1, 60) : null;
    out.cases.push({ name: caseName, tenant, area, marketRent: rentRow && mla ? num(mla.at(rentRow, 3)) : null });
    const pct = caseName.match(/^Rent\s*([+\-−]?\s*\d+(?:\.\d+)?)\s*%$/i);
    if (pct && la && mla) out.rentCases.push({ name: caseName, pct: Number(pct[1].replace(/[−\s]/g, (x) => (x === "−" ? "-" : ""))) });
  }
  const base = out.cases.find((c) => /^Base Case$/i.test(c.name));
  if (base) for (const c of out.cases) {
    if (c === base || !c.tenant) continue;
    if (c.tenant !== base.tenant || (c.area != null && base.area != null && Math.abs(c.area - base.area) > 1)) out.staleCases.push(c.name);
  }
  return out;
}

/** Model warnings from the ARGUS case tabs (e.g. template leftovers from another deal). */
export function caseWarnings(inp: ScenarioInputs): string[] {
  return inp.staleCases.map((n) => {
    const c = inp.cases.find((x) => x.name === n)!;
    const base = inp.cases.find((x) => /^Base Case$/i.test(x.name));
    const who = (x: typeof c | undefined) => [x?.tenant ?? "unknown tenant", x?.area != null ? `${x.area.toLocaleString("en-US")} SF` : null].filter(Boolean).join(", ");
    return `The "Argus - ${n}" tab is a different property (${who(c)}) from the base run (${who(base)}); it is template data and is never used.`;
  });
}

// ---- spec ---------------------------------------------------------------------
export type OutputKey = "dealIrr" | "dealEm" | "lpIrr" | "lpEm" | "unleveredIrr" | "untrendedYoc" | "stabilizedYoc" | "waltYears";
const OUTPUT_TRACE: Record<OutputKey, TraceKey> = {
  dealIrr: "leveredIrr", dealEm: "leveredMultiple", lpIrr: "lpIrr", lpEm: "lpMultiple",
  unleveredIrr: "unleveredIrr", untrendedYoc: "mtmAllIn", stabilizedYoc: "stabilizedYoc", waltYears: "waltYears",
};

export interface ScenarioSpec {
  version: 1;
  inputs: Record<string, string[]>;
  outputs: Partial<Record<OutputKey, string>>;
  caseSlot?: { switch: string; slot: string; prefixes: string[] };
  scenarios: Array<{ id: string; set: Record<string, number | string> }>;
  /**
   * Price × exit cap grids at each of these holds. The model's data tables (deal, lp) only
   * locate the TABLE() input cells and are cleared in the copy: their axes are formulas of
   * those same input cells, so Excel's own tables come out wrong. Each cell is a scenario.
   */
  grids?: { holds: number[]; deal: GridAt; lp: GridAt; prices: number[]; caps: number[] };
}

const bpsId = (b: number) => (b === 0 ? "c0" : `c${b > 0 ? "p" : "m"}${Math.abs(b)}`);
export const holdId = (months: number, capBps: number) => `h${months}_${bpsId(capBps)}`;
export const rentId = (pct: number, capBps: number) => `r${pct === 0 ? "0" : pct > 0 ? `p${pct}` : `m${-pct}`}_${bpsId(capBps)}`;

export function holdSteps(base: number) {
  return [base - HOLD_STEP_MONTHS, base, base + HOLD_STEP_MONTHS].filter((m) => m >= 12);
}

/** Null when the model lacks a labeled hold or exit cap input (the reason is in `why`). */
export const gridAlternate = (base: number) => (base === 60 ? 36 : 60);
export function buildScenarioSpec(inp: ScenarioInputs, trace: ModelTrace | undefined): { spec: ScenarioSpec | null; why: string | null } {
  if (!inp.hold) return { spec: null, why: "Pro Forma has no typed \"Month of Sale\" / \"Capitalized NOI\" cells" };
  if (!inp.exitCap) return { spec: null, why: "Pro Forma has no typed \"Exit Cap\" cell in the disposition block" };
  const outputs: ScenarioSpec["outputs"] = {};
  for (const [k, t] of Object.entries(OUTPUT_TRACE) as Array<[OutputKey, TraceKey]>) if (trace?.[t]) outputs[k] = trace[t]!.ref;
  for (const k of ["dealIrr", "dealEm", "lpIrr", "lpEm"] as const) if (!outputs[k]) return { spec: null, why: `no labeled cell for ${k} on Assumptions` };
  const cap = (b: number) => Math.round((inp.exitCap!.base + b / 10000) * 1e6) / 1e6;
  const scenarios: ScenarioSpec["scenarios"] = [];
  for (const h of holdSteps(inp.hold.base)) for (const b of CAP_STEPS_BPS) scenarios.push({ id: holdId(h, b), set: { hold: h, exitCap: cap(b) } });
  const rentCase = (p: number) => inp.rentCases.find((r) => r.pct === p);
  // Base market rent is the base-hold row of the hold table, so it isn't run twice.
  for (const p of RENT_STEPS_PCT) {
    if (p === 0 || !rentCase(p)) continue;
    for (const b of CAP_STEPS_BPS) scenarios.push({ id: rentId(p, b), set: { case: rentCase(p)!.name, exitCap: cap(b) } });
  }
  const spec: ScenarioSpec = { version: 1, inputs: { hold: inp.hold.refs, exitCap: [inp.exitCap.ref] }, outputs, scenarios };
  // Slide 12: the base hold and the other of 60 / 36 months (60 for any other base).
  if (inp.grids) spec.grids = { holds: [inp.hold.base, gridAlternate(inp.hold.base)], ...inp.grids };
  if (inp.rentCases.length && inp.caseSwitch) spec.caseSlot = { switch: inp.caseSwitch.ref, slot: "Upside", prefixes: ["Argus - ", "Lease Audit - ", "MLA - "] };
  return { spec, why: null };
}

// ---- results ------------------------------------------------------------------
export interface ScenarioRun {
  version: 1;
  engine: string;
  seconds?: number;
  base: { saved: Partial<Record<OutputKey, number | null>>; recalculated: Partial<Record<OutputKey, number | null>> };
  results: Array<{ id: string; outputs: Partial<Record<OutputKey, number | null>> }>;
  /** Price × exit cap grids: cells[price][cap], each recalculated in Excel with that price, cap and hold. */
  grids?: Array<{ hold: number; prices: number[]; caps: number[]; cells: Array<Array<Partial<Record<OutputKey, number | null>>>> }>;
}

export function parseScenarioRun(raw: unknown): ScenarioRun | null {
  const r = raw as ScenarioRun;
  if (!r || r.version !== 1 || !Array.isArray(r.results) || !r.base) return null;
  return r;
}

export interface GridCell { dealIrr: number | null; dealEm: number | null; lpIrr: number | null; lpEm: number | null }
export interface ScenarioTable {
  kind: "hold" | "rent";
  rows: Array<{ label: string; base: boolean; cells: GridCell[]; centerbridge: { text: string; tone: "pass" | "fail" | "needs-input" } }>;
  caps: Array<{ label: string; base: boolean }>;
}

const pct = (v: number, d = 2) => `${(v * 100).toFixed(d)}%`;

/**
 * Turns a run into the two slide tables. `problems` lists anything that must
 * stop the build: a base case that doesn't reproduce the model within 1 bp, a
 * run made on a different model, or missing scenarios.
 */
export function scenarioTables(inp: ScenarioInputs, run: ScenarioRun, trace: ModelTrace | undefined, cb: CenterbridgeInputs | null) {
  const problems: string[] = [];
  const byId = new Map(run.results.map((r) => [r.id, r.outputs]));
  // The run was made on this model: its saved outputs are the cells the deck traced.
  for (const [k, t] of Object.entries(OUTPUT_TRACE) as Array<[OutputKey, TraceKey]>) {
    const saved = run.base.saved[k], cell = trace?.[t]?.value;
    if (saved != null && cell != null && Math.abs(saved - cell) > BASE_TOLERANCE) problems.push(`The scenario run was made on a different model: ${k} saved ${pct(saved)} vs ${trace![t]!.ref} ${pct(cell)}.`);
    const re = run.base.recalculated[k];
    if (saved != null && re != null && Math.abs(saved - re) > BASE_TOLERANCE) problems.push(`Base case did not reproduce within 1 bp: ${k} saved ${pct(saved)}, recalculated ${pct(re)}.`);
  }
  const hold = inp.hold!, cap0 = inp.exitCap!.base;
  // The base scenario (base hold, base cap) is the base case: it must match the model within 1 bp.
  const baseOut = byId.get(holdId(hold.base, 0));
  if (!baseOut) problems.push("The scenario run has no base-case scenario.");
  else for (const [k, t] of Object.entries(OUTPUT_TRACE) as Array<[OutputKey, TraceKey]>) {
    const v = baseOut[k], cell = trace?.[t]?.value;
    if (v != null && cell != null && Math.abs(v - cell) > BASE_TOLERANCE) problems.push(`Base-case scenario ${k} is ${pct(v)} but ${trace![t]!.ref} is ${pct(cell)} (over 1 bp).`);
  }

  const caps = CAP_STEPS_BPS.map((b) => ({ label: pct(cap0 + b / 10000), base: b === 0 }));
  const cell = (o: ScenarioRun["results"][number]["outputs"] | undefined): GridCell => ({ dealIrr: o?.dealIrr ?? null, dealEm: o?.dealEm ?? null, lpIrr: o?.lpIrr ?? null, lpEm: o?.lpEm ?? null });
  const centerbridge = (o: ScenarioRun["results"][number]["outputs"] | undefined) => {
    // The scenario's own yields and IRR; market and deal type (and a typed WALT) from the deal.
    const r = evaluateCenterbridge(resolveCenterbridgeInputs({
      marketType: cb?.marketType ?? null, dealType: cb?.dealType ?? null,
      untrendedYoc: o?.untrendedYoc ?? null, stabilizedYoc: o?.stabilizedYoc ?? null, unleveredIrr: o?.unleveredIrr ?? null,
      waltMonths: cb?.waltMonths ?? (o?.waltYears != null ? Math.round(o.waltYears * 120) / 10 : null), goingInYield: null,
    }, null));
    return { text: r.banner.tone === "pass" ? "Meets all" : r.banner.text.replace(/ · .*$/, "").replace("No misses yet", "Needs input"), tone: r.banner.tone };
  };
  const missingIds: string[] = [];
  const get = (id: string) => { const o = byId.get(id); if (!o) missingIds.push(id); return o; };

  const holdTable: ScenarioTable = {
    kind: "hold", caps,
    rows: holdSteps(hold.base).map((h) => {
      const cells = CAP_STEPS_BPS.map((b) => cell(get(holdId(h, b))));
      return { label: `${h} months`, base: h === hold.base, cells, centerbridge: centerbridge(byId.get(holdId(h, 0))) };
    }),
  };
  const rentPcts = RENT_STEPS_PCT.filter((p) => p === 0 || inp.rentCases.some((r) => r.pct === p));
  const rentTable: ScenarioTable | null = rentPcts.length > 1 ? {
    kind: "rent", caps,
    rows: rentPcts.map((p) => ({
      label: p === 0 ? "Base market rent" : `Market rent ${p > 0 ? "+" : "−"}${Math.abs(p)}%`, base: p === 0,
      cells: CAP_STEPS_BPS.map((b) => cell(get(p === 0 ? holdId(hold.base, b) : rentId(p, b)))), centerbridge: centerbridge(byId.get(p === 0 ? holdId(hold.base, 0) : rentId(p, 0))),
    })),
  } : null;
  if (missingIds.length) problems.push(`The scenario run is missing ${missingIds.length} scenario(s): ${missingIds.slice(0, 5).join(", ")}${missingIds.length > 5 ? "…" : ""}.`);
  const missingRent = RENT_STEPS_PCT.filter((p) => p !== 0 && !inp.rentCases.some((r) => r.pct === p));
  return { hold: holdTable, rent: rentTable, missingRent, priceGrids: priceGrids(inp, run, problems, trace?.purchasePrice?.value ?? null), problems };
}

// ---- price × exit cap tables (slide 12) ------------------------------------------
export interface PriceGrid { rowLabel: string; colLabel: string; title: string; cols: number[]; rows: Array<{ key: number; cells: string[] }> }
export interface PriceGrids { base: { months: number; deal: PriceGrid; lp: PriceGrid }; alternate: { months: number; deal: PriceGrid; lp: PriceGrid } | null }

/** The template's cell text: "25.3% / 2.9x". */
export const gridText = (irr: number | null | undefined, em: number | null | undefined) =>
  irr == null || em == null ? "—" : `${(irr * 100).toFixed(1)}% / ${em.toFixed(1)}x`;

/**
 * The run's price × exit cap grids as slide tables. At the base hold, the cell at the
 * model's price and exit cap must be the model's base case within 1 bp; a grid that
 * fails, or has holes, is a build problem and is never shown.
 */
export function priceGrids(inp: ScenarioInputs, run: ScenarioRun, problems: string[], price?: number | null): PriceGrids | null {
  if (!run.grids?.length || !inp.hold || !inp.exitCap) return null;
  const made = (g: NonNullable<ScenarioRun["grids"]>[number], irr: "dealIrr" | "lpIrr", em: "dealEm" | "lpEm", title: string): PriceGrid => ({
    title, rowLabel: "Purchase price", colLabel: "Exit cap", cols: g.caps.map(Number),
    rows: g.prices.map((p, i) => ({ key: Number(p), cells: g.caps.map((_, j) => gridText(g.cells[i]?.[j]?.[irr], g.cells[i]?.[j]?.[em])) })),
  });
  const at = (months: number) => run.grids!.find((g) => Number(g.hold) === months);
  const base = at(inp.hold.base);
  if (!base) { problems.push(`The scenario run has no ${inp.hold.base}-month price × exit cap grid.`); return null; }
  for (const g of run.grids) {
    const holes = g.cells.flat().filter((c) => [c?.dealIrr, c?.dealEm, c?.lpIrr, c?.lpEm].some((v) => v == null)).length;
    if (g.cells.length !== g.prices.length || g.cells.some((r) => r.length !== g.caps.length) || holes) problems.push(`The ${g.hold}-month price × exit cap grid is incomplete (${holes} cell(s) without a result).`);
  }
  const col = base.caps.findIndex((c) => Math.abs(Number(c) - inp.exitCap!.base) < 1e-6);
  const row = price == null ? -1 : base.prices.findIndex((p) => Math.abs(Number(p) - price) < 1);
  if (col < 0 || row < 0) problems.push(`The ${inp.hold.base}-month price × exit cap grid has no cell at the model's price and ${pct(inp.exitCap.base)} exit cap.`);
  else {
    const c = base.cells[row]?.[col] ?? {}, b = run.base.recalculated;
    for (const k of ["dealIrr", "dealEm", "lpIrr", "lpEm"] as const) {
      const v = c[k], want = b[k];
      if (v == null || want == null || Math.abs(v - want) > BASE_TOLERANCE) problems.push(`The price × exit cap grid's base cell ${k} is ${v ?? "blank"} but the model's base case is ${want ?? "blank"} (over 1 bp).`);
    }
  }
  const alt = at(gridAlternate(inp.hold.base));
  const pair = (g: NonNullable<ScenarioRun["grids"]>[number]) => ({ deal: made(g, "dealIrr", "dealEm", "Deal-level returns (IRR / multiple)"), lp: made(g, "lpIrr", "lpEm", "LP returns (IRR / multiple)") });
  return { base: { months: inp.hold.base, ...pair(base) }, alternate: alt ? { months: Number(alt.hold), ...pair(alt) } : null };
}
