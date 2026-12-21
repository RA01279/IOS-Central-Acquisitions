// lib/ic-deck/model.ts
//
// Pulls the IC-deck numbers out of a Dalfen acquisition model (the "UW -
// CURRENT" workbook). Cells are found by their row labels, not fixed
// addresses, so a row inserted in one deal's model doesn't shift every figure.
//
// Two rules, because this feeds an investment committee:
//  1. Figures are copied exactly as the model last calculated them. Nothing is
//     recomputed here except plain arithmetic the deck needs to display (PSF,
//     coverage), and those are labelled.
//  2. Anything that doesn't reconcile is reported as a warning rather than
//     fixed. The model template carries hidden sheets from older deals and
//     what-if tables that only refresh on a full recalc; copying those
//     silently is how a stale number reaches IC.

import { excelDate, numberToCol, type CellValue, type Sheet, type Workbook } from "./xlsx-lite";
import { guardErrors, traceModel, type ModelTrace } from "./trace";
import { findScenarioInputs, caseWarnings, type ScenarioInputs, type GridAt } from "./scenarios";

export const MODEL_VERSION = "dalfen-uw-v1";

export interface Money { amount: number | null; psf: number | null }
export interface Ret { irr: number | null; multiple: number | null }
export interface Grid {
  title: string;
  /** Row axis, e.g. purchase price; column axis, e.g. exit cap. */
  rowLabel: string;
  colLabel: string;
  cols: number[];
  rows: Array<{ key: number; cells: string[] }>;
  /** Where the grid sits in the workbook (1-based), so Excel can read it again after a recalculation. */
  at?: GridAt;
}
export interface RentRollRow {
  tenant: string;
  suite: string | null;
  sf: number | null;
  pctSf: number | null;
  start: string | null;
  expiration: string | null;
  remainingMonths: number | null;
  mla: string | null;
  renewalPct: number | null;
  downtimeMonths: number | null;
  downtimeActualMonths?: number | null;
  sbrAnnual: number | null;
  sbrPsfMonthly: number | null;
  marketAnnual: number | null;
  marketPsfMonthly: number | null;
  newLeaseAnnual: number | null;
  rentCheck?: number | null;
  leasingCosts?: { ti: number | null; lc: number | null; total: number | null };
}
export interface CashFlowRow { label: string; values: Array<number | null>; emphasis?: boolean; section?: boolean; format?: "pct" | "psf" }

export interface ModelSummary {
  version: typeof MODEL_VERSION;
  source: { fileName: string; modelDate: string | null };
  property: {
    address: string | null;
    cityState: string | null;
    state: string | null;
    acres: number | null;
    siteSf: number | null;
    buildingSf: number | null;
    coverage: number | null;
  };
  capitalization: Array<{ label: string } & Money>;
  totalCost: Money;
  /** Workbook's Assumptions print area, stored as display text for PowerPoint. */
  modelExhibit?: string[][];
  /** mtmCap / mtmCapAllIn: Pro Forma's "MTM Cap Rate" rows (market rent NOI over price / all-in cost). */
  yields: { goingIn: number | null; returnOnCostAtExit: number | null; exitCap: number | null; mtmCap?: number | null; mtmCapAllIn?: number | null };
  returns: { holdYears: number | null; holdMonths?: number | null; levered: Ret; unlevered: Ret; lp: Ret; profit: number | null;
    avgCashOnCash?: { unlevered: number | null; levered: number | null } };
  /** Pro Forma disposition block: gross sales proceeds at exit and per SF. */
  exit?: { salesProceeds: number | null; psf: number | null };
  dates: { acquisition: string | null; sale: string | null };
  debt: {
    loan: number | null; equity: number | null; ltpp: number | null; ltc: number | null;
    index: number | null; spread: number | null; interestOnlyMonths: number | null; amortizationMonths: number | null;
  };
  leasing: Array<{ label: string; value: string }>;
  rentRoll: { rows: RentRollRow[]; totalSf: number | null; waltYears: number | null;
    totals?: Pick<RentRollRow, "tenant" | "suite" | "sf" | "pctSf" | "sbrAnnual" | "marketAnnual" | "newLeaseAnnual" | "rentCheck" | "leasingCosts"> };
  cashFlow: { years: string[]; yearEnds?: Array<string | null>; rows: CashFlowRow[] };
  /** Year 1 real estate taxes (positive), from Memo Pro Forma; absent in older summaries. */
  realEstateTaxes?: number | null;
  sensitivities: { deal: Grid | null; lp: Grid | null; delayed?: { deal: Grid; lp: Grid }; alternate?: { months: number; source: string; deal: Grid; lp: Grid } };
  /** Headline cells located by label on the Assumptions tab, with their addresses (trace.ts). */
  trace?: ModelTrace;
  /** Inputs the required sensitivities drive in Excel (hold, exit cap, ARGUS cases). */
  scenarioInputs?: ScenarioInputs;
  warnings: string[];
}

const SQFT_PER_ACRE = 43560;
const num = (v: CellValue): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: CellValue): string | null => (v === null || v === undefined ? null : String(v).trim() || null);
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** First cell (optionally in one column, after a row) whose text matches. */
function find(sheet: Sheet | null, label: RegExp, opts: { col?: number; after?: number; before?: number } = {}) {
  if (!sheet) return null;
  for (const c of sheet.cells()) {
    if (opts.col && c.col !== opts.col) continue;
    if (opts.after && c.row <= opts.after) continue;
    if (opts.before && c.row >= opts.before) continue;
    if (typeof c.value === "string" && label.test(c.value.trim())) return c;
  }
  return null;
}
/** The value N columns to the right of a label in column B. */
function right(sheet: Sheet | null, label: RegExp, offset: number, opts: { after?: number; before?: number } = {}): CellValue {
  const hit = find(sheet, label, { col: 2, ...opts });
  return hit && sheet ? sheet.at(hit.row, hit.col + offset) : null;
}
const pct = (v: number | null, d = 2) => (v === null ? "—" : `${(v * 100).toFixed(d)}%`);
const fmtRet = (r: Ret) => (r.irr === null || r.multiple === null ? null : `${(r.irr * 100).toFixed(2)}% / ${r.multiple.toFixed(1)}x`);
/**
 * Does a sensitivity cell ("15.0% / 1.9x") show this return? Compared as
 * numbers at the cell's own precision -- the tables print one decimal, the
 * deck two, and comparing the text made every deck warn about a stale table.
 */
function cellShows(cell: string | undefined, r: Ret): boolean {
  const m = /^\s*(-?\d+(?:\.(\d+))?)%\s*\/\s*(-?\d+(?:\.(\d+))?)x\s*$/.exec(cell ?? "");
  if (!m || r.irr === null || r.multiple === null) return false;
  const irrStep = Math.pow(10, -(m[2]?.length ?? 0));
  const mulStep = Math.pow(10, -(m[4]?.length ?? 0));
  return Math.abs(Number(m[1]) - r.irr * 100) <= irrStep / 2 + 1e-9 && Math.abs(Number(m[3]) - r.multiple) <= mulStep / 2 + 1e-9;
}

export function extractModel(rawBook: Workbook, fileName: string): ModelSummary {
  // A cell holding #REF!, #VALUE!, ... throws when read (trace.ts): the deck never shows a broken figure as blank.
  const book = guardErrors(rawBook);
  const warnings: string[] = [];
  const es = book.sheet("ES Summary");
  const pf = book.sheet("Pro Forma");
  // Visible tabs only. "Deal Overview", "Summary Table" and "Memo Table" are
  // hidden in the template: they aren't what the team reviews, and leftover
  // blocks there (e.g. another deal's MLA name) have misled the deck. Figures
  // come straight from Pro Forma and the other visible tabs instead.
  const mls = book.sheet("Market Leasing Summary");
  const rr = book.sheet("Rent Roll");
  const mpf = book.sheet("Memo Pro Forma");
  const missing = [["ES Summary", es], ["Pro Forma", pf], ["Rent Roll", rr], ["Memo Pro Forma", mpf]]
    .filter(([, s]) => !s).map(([n]) => n);
  if (missing.length) {
    throw new Error(`This doesn't look like a Dalfen acquisition model: missing the ${missing.join(", ")} sheet${missing.length > 1 ? "s" : ""}.`);
  }

  // ---- Property (ES Summary is the visible, deck-facing summary) ----------
  const address = str(right(es, /^Address$/i, 2));
  const acres = num(right(es, /^Portfolio Size|^Site Size|^Acres/i, 2));
  const esSiteSf = num(right(es, /^Site SF$/i, 2));
  const buildingSf = num(right(es, /^Building SF$/i, 2));
  let siteSf = esSiteSf;
  if (acres && esSiteSf && Math.abs(esSiteSf - acres * SQFT_PER_ACRE) / (acres * SQFT_PER_ACRE) > 0.05) {
    siteSf = Math.round(acres * SQFT_PER_ACRE);
    warnings.push(`ES Summary Site SF (${esSiteSf.toLocaleString("en-US")}) doesn't match ${acres} acres (${siteSf.toLocaleString("en-US")} SF). The deck uses the acreage; fix Site SF in the model.`);
  } else if (!siteSf && acres) siteSf = Math.round(acres * SQFT_PER_ACRE);
  const property = {
    address,
    cityState: str(right(es, /^City$/i, 2)),
    state: str(right(es, /^State$/i, 2)),
    acres,
    siteSf,
    buildingSf,
    coverage: buildingSf && siteSf ? buildingSf / siteSf : null,
  };
  if (!address) warnings.push("No property address on ES Summary.");

  // Sheets used below must describe the same property. The template carries
  // hidden tabs from earlier deals, so check rather than assume.
  if (address) {
    const key = norm(address).split(" ").slice(0, 2).join(" ");
    for (const [name, sheet] of [["Pro Forma", pf], ["Rent Roll", rr], ["Market Leasing Summary", mls]] as const) {
      if (!sheet) continue;
      const title = str(sheet.get("B2"));
      if (title && !norm(title).includes(key)) warnings.push(`The ${name} sheet is titled "${title}", not ${address}. It may be left over from another deal.`);
    }
  }

  // ---- Capitalization and yields ------------------------------------------
  const capHead = find(es, /^Capitalization$/i, { col: 2 });
  const capTotal = find(es, /^Total$/i, { col: 2, after: capHead?.row });
  const capitalization: ModelSummary["capitalization"] = [];
  if (capHead && capTotal && es) {
    for (let r = capHead.row + 1; r < capTotal.row; r++) {
      const label = str(es.at(r, 2));
      const amount = num(es.at(r, 3));
      if (!label || amount === null || amount === 0) continue;
      capitalization.push({ label, amount, psf: num(es.at(r, 4)) });
    }
  }
  const totalCost: Money = capTotal && es ? { amount: num(es.at(capTotal.row, 3)), psf: num(es.at(capTotal.row, 4)) } : { amount: null, psf: null };
  const yields: ModelSummary["yields"] = {
    goingIn: num(right(es, /^Going-?in/i, 1)),
    returnOnCostAtExit: num(right(es, /^Return on Cost/i, 1)),
    exitCap: num(right(es, /^Exit Cap$/i, 1)),
  };
  const price = capitalization.find((c) => /price/i.test(c.label))?.amount ?? null;

  // ---- Returns: Pro Forma's header block (LP / Unlevered / Levered) -------
  const head = find(pf, /^Levered LP Returns$/i);
  const block = (offset: number): Ret => {
    if (!head || !pf) return { irr: null, multiple: null };
    const irrRow = find(pf, /^IRR$/i, { col: 2, after: head.row - 1, before: head.row + 6 });
    const multRow = find(pf, /^Multiple$/i, { col: 2, after: head.row - 1, before: head.row + 8 });
    return { irr: irrRow ? num(pf.at(irrRow.row, head.col + offset)) : null, multiple: multRow ? num(pf.at(multRow.row, head.col + offset)) : null };
  };
  // Pro Forma labels are in column B; amounts and dates in column F (offset 4),
  // percentages in D (offset 2).
  const months = num(right(pf, /^Month of Sale$/i, 2));
  const profitRow = head && pf ? find(pf, /^Profit$/i, { col: 2, after: head.row - 1, before: head.row + 8 }) : null;
  const cocRow = head && pf ? find(pf, /^Avg\.? Cash-on-Cash$/i, { col: 2, after: head.row - 1, before: head.row + 8 }) : null;
  const returns = {
    holdYears: months ? Math.round((months / 12) * 10) / 10 : null,
    holdMonths: months,
    lp: block(0),
    unlevered: block(1),
    levered: block(2),
    profit: profitRow && head && pf ? num(pf.at(profitRow.row, head.col + 2)) : null,
    avgCashOnCash: cocRow && head && pf ? { unlevered: num(pf.at(cocRow.row, head.col + 1)), levered: num(pf.at(cocRow.row, head.col + 2)) } : undefined,
  };
  // Exact labels: "MTM Cap Rate" is a prefix of "MTM Cap Rate vs. All-in Cost".
  yields.mtmCap = num(right(pf, /^MTM Cap Rate$/i, 1));
  yields.mtmCapAllIn = num(right(pf, /^MTM Cap Rate vs\.? All-in Cost$/i, 1));
  // Disposition block: the first "Sales Proceeds" row is a header; the amount row has $ in F and $/SF in E.
  const proceedsRow = pf?.cells().find((c) => c.col === 2 && typeof c.value === "string" && /^Sales Proceeds$/i.test(c.value.trim()) && num(pf.at(c.row, 6)) !== null);
  const exit = proceedsRow && pf ? { salesProceeds: num(pf.at(proceedsRow.row, 6)), psf: num(pf.at(proceedsRow.row, 5)) } : undefined;
  if (!head) warnings.push("Couldn't find the Pro Forma returns block (Levered LP / Unlevered / Levered).");

  // Acquisition = the annual cash flow's Year 1 "Date Start" (column H label).
  // Not "Closing Date" under Additional Terms: that is the loan's closing.
  const dateStart = find(pf, /^Date Start$/i, { col: 8 });
  let acquisition: string | null = null;
  for (let c = 9; dateStart && pf && c < 30 && !acquisition; c++) acquisition = excelDate(num(pf.at(dateStart.row, c)));
  const dates = {
    acquisition,
    sale: excelDate(right(pf, /^Month of Sale$/i, 4)),
  };
  // Loan sizing block: "Initial Loan Amount" then "Total Loan Amount" (D = LTC).
  const initialLoanRow = find(pf, /^Initial Loan Amount$/i, { col: 2 });
  const totalLoanSized = find(pf, /^Total Loan Amount$/i, { col: 2, after: initialLoanRow?.row });
  const initialLoan = initialLoanRow && pf ? num(pf.at(initialLoanRow.row, 6)) : null;
  const loan = num(right(pf, /^Total Loan Amount$/i, 4));
  // Rate terms before stabilization are the loan's terms at closing.
  const rateHead = find(pf, /^Rate - Prior to Stabili[sz]ation$/i, { col: 2 });
  const debt = {
    loan,
    equity: num(right(pf, /^Total Equity$/i, 4)),
    ltpp: initialLoan !== null && price ? initialLoan / price : null,
    ltc: (totalLoanSized && pf ? num(pf.at(totalLoanSized.row, 4)) : null) ?? (loan !== null && totalCost.amount ? loan / totalCost.amount : null),
    index: num(right(pf, /^Index/i, 4, { after: rateHead?.row })),
    spread: num(right(pf, /^Spread$/i, 4, { after: rateHead?.row })),
    interestOnlyMonths: num(right(pf, /^Interest Only$/i, 4)),
    amortizationMonths: num(right(pf, /^Amort\.?$/i, 4)),
  };

  // ---- Leasing assumptions (visible Market Leasing Summary, column D) -----
  const leasing: ModelSummary["leasing"] = [];
  const mlsValue = (label: RegExp) => (mls ? right(mls, label, 2) : null);
  const money = (v: CellValue) => (typeof v === "number" ? `$${Math.round(v).toLocaleString("en-US")}` : str(v));
  const term = str(mlsValue(/^Term Length/i))?.match(/^(\d+)\s*\/\s*(\d+)$/);
  const unit = str(mlsValue(/^Market Base Rent \(UOM\)$/i)) ?? "$ / SF / Month";
  const rent = mlsValue(/^Market Base Rent \(Blended\)$/i) ?? mlsValue(/^Market Base Rent \(New\)$/i);
  const add = (label: string, value: string | null | undefined) => { if (value) leasing.push({ label, value }); };
  if (mls) {
    add("Market Rent", typeof rent === "number" ? `$${rent.toFixed(2)} ${/month/i.test(unit) ? "/ SF / mo" : unit.replace(/^\$\s*/, "")}` : str(rent));
    add("Term Length", term ? `${term[1]} years${term[2] !== "0" ? ` ${term[2]} months` : ""}` : str(mlsValue(/^Term Length/i)));
    add("Renewal Probability", typeof mlsValue(/^Renewal Probability$/i) === "number" ? pct(mlsValue(/^Renewal Probability$/i) as number, 0) : null);
    add("Months Vacant", typeof mlsValue(/^Months Vacant$/i) === "number" ? String(mlsValue(/^Months Vacant$/i)) : null);
    add("Months Vacant (Blended)", typeof mlsValue(/^Months Vacant \(Blended\)$/i) === "number" ? String(Math.round((mlsValue(/^Months Vacant \(Blended\)$/i) as number) * 10) / 10) : null);
    add("Free Rent (New, months)", typeof mlsValue(/^New Free Rent/i) === "number" ? String(mlsValue(/^New Free Rent/i)) : null);
    add("Free Rent (Renewal, months)", typeof mlsValue(/^Renewal Free Rent/i) === "number" ? String(mlsValue(/^Renewal Free Rent/i)) : null);
    add("Rent Increases", str(mlsValue(/^Fixed Steps$/i)));
    add("Recovery Type", str(mlsValue(/^Recovery Type$/i)));
    add("Tenant Improvements (New)", money(mlsValue(/^Tenant Improvements \(New\)$/i)));
    add("Tenant Improvements (Renew)", money(mlsValue(/^Tenant Improvements \(Renew\)$/i)));
    for (const k of ["New", "Renew"]) {
      const v = mlsValue(new RegExp(`^Leasing Commissions \\(${k}\\)$`, "i"));
      add(`Leasing Commissions (${k})`, typeof v === "number" ? pct(v, Math.abs(Math.round(v * 1000) / 10 % 1) > 1e-9 ? 1 : 0) : str(v));
    }
  } else warnings.push("No Market Leasing Summary tab; leasing assumptions are left out.");

  // ---- Rent roll ----------------------------------------------------------
  const rentRoll = readRentRoll(rr!, warnings);

  // ---- Annual cash flow ---------------------------------------------------
  const cashFlow = readCashFlow(mpf!, returns.holdYears, warnings, book.namedRange?.("snip_cashflow") ?? null);
  const realEstateTaxes = readYear1(mpf!, /^Real Estate Taxes\s*$/i);

  // ---- Sensitivities ------------------------------------------------------
  const deal = readGrid(pf, /^SUPPORT TABLE - DEAL LEVEL RETURNS/i, "Deal-level returns (IRR / multiple)");
  const lp = readGrid(pf, /^SUPPORT TABLE - LP RETURNS/i, "LP returns (IRR / multiple)");
  const checkGrid = (grid: Grid | null, expected: Ret, name: string) => {
    const want = fmtRet(expected);
    if (!grid || !want || price === null || yields.exitCap === null) return;
    const col = grid.cols.findIndex((c) => Math.abs(c - yields.exitCap!) < 1e-6);
    if (col < 0) { warnings.push(`The ${name} sensitivity has no ${pct(yields.exitCap, 2)} exit-cap column, so it can't be checked against the base case.`); return; }
    const row = grid.rows.find((r) => Math.abs(r.key - price) < 1);
    if (!row) {
      // Price between two rows: the base IRR should fall between theirs.
      const irrOf = (cell: string) => { const m = cell.match(/^(-?\d+(?:\.\d+)?)%/); return m ? Number(m[1]) / 100 : null; };
      const below = [...grid.rows].reverse().find((r) => r.key < price), above = grid.rows.find((r) => r.key > price);
      const lo = above && irrOf(above.cells[col]), hi = below && irrOf(below.cells[col]);
      if (lo == null || hi == null) { warnings.push(`The ${name} sensitivity doesn't span the $${price.toLocaleString("en-US")} price, so it can't be checked against the base case.`); return; }
      if (expected.irr! < Math.min(lo, hi) - 0.001 || expected.irr! > Math.max(lo, hi) + 0.001) {
        warnings.push(`The ${name} sensitivity brackets $${price.toLocaleString("en-US")} between ${above!.cells[col]} and ${below!.cells[col]}, but the base case is ${want}. The template's data tables take their price and cap axes from their own input cells, so even a recalculated (F9) table can be wrong; the deck uses the grids the Hopper helper recalculates in Excel, cell by cell.`);
      }
      return;
    }
    if (!cellShows(row.cells[col], expected)) {
      warnings.push(`The ${name} sensitivity shows ${row.cells[col]} at the base price and exit cap, but the model's base case is ${want}. The template's data tables take their price and cap axes from their own input cells, so even a recalculated (F9) table can be wrong; the deck uses the grids the Hopper helper recalculates in Excel, cell by cell.`);
    }
  };
  checkGrid(deal, returns.levered, "deal-level");
  checkGrid(lp, returns.lp, "LP");
  const delayedDeal = readDelayedGrid(book, "Snip_DelayedDeal", returns.levered, yields.exitCap);
  const delayedLp = readDelayedGrid(book, "Snip_DelayedLP", returns.lp, yields.exitCap);
  const delayed = delayedDeal && delayedLp && delayedDeal.month === delayedLp.month
    ? { deal: delayedDeal.grid, lp: delayedLp.grid } : undefined;
  // The fixed "Base Case" exit-cap block is the one Golden Spike's deck used.
  const baseBlock = find(pf, /^Deal Level Returns$/i, { col: 2 });
  if (baseBlock && pf && yields.exitCap !== null) {
    const capRow = find(pf, /^Exit Cap$/i, { col: 2, after: baseBlock.row, before: baseBlock.row + 4 });
    const irrRow = find(pf, /^IRR \/ Equity Multiple$/i, { col: 2, after: baseBlock.row, before: baseBlock.row + 5 });
    if (capRow && irrRow) {
      for (let c = 3; c < 10; c++) {
        const cap = num(pf.at(capRow.row, c));
        if (cap !== null && Math.abs(cap - yields.exitCap) < 1e-6) {
          const shown = str(pf.at(irrRow.row, c));
          const want = fmtRet(returns.levered);
          if (shown && want && !cellShows(shown, returns.levered)) warnings.push(`Pro Forma's "Base Case" exit-cap table (${numberToCol(c)}${irrRow.row}) shows ${shown}, but the base case is ${want}. It is not at the current price; the deck uses the price × exit cap tables instead.`);
          break;
        }
      }
    }
  }

  // ---- Light reconciliation ------------------------------------------------
  const noi1 = cashFlow.rows.find((r) => r.label === "NOI")?.values[cashFlow.years.indexOf("Year 1")] ?? null;
  if (noi1 && price && yields.goingIn && Math.abs(noi1 / price - yields.goingIn) > 0.002) {
    warnings.push(`Year 1 NOI / price is ${pct(noi1 / price, 2)}, but the going-in cap rate shows ${pct(yields.goingIn, 2)}.`);
  }
  if (returns.levered.irr === null) warnings.push("No levered IRR found.");

  // Excel errors read as blanks above, so a broken formula would otherwise reach
  // the deck as an empty cell. #N/A and #NUM! can be legitimate in extreme
  // sensitivity scenarios; these cannot.
  const broken: string[] = [];
  for (const sheet of [es, pf, rr, mls, mpf]) {
    for (const e of sheet?.errors?.() ?? []) {
      if (/^#(REF!|VALUE!|DIV\/0!|NAME\?|NULL!)$/.test(e.value)) broken.push(`'${sheet!.name}'!${numberToCol(e.col)}${e.row} ${e.value}`);
    }
  }
  if (broken.length) {
    warnings.push(`Excel errors in the model: ${broken.slice(0, 4).join(", ")}${broken.length > 4 ? ` and ${broken.length - 4} more` : ""}. Those cells read as blank; fix them in Excel and save.`);
  }

  const scenarioInputs = findScenarioInputs(book);
  // The model's own axis (purchase prices down, exit caps across), as Excel last showed it.
  if (deal?.at && lp?.at) scenarioInputs.grids = { deal: deal.at, lp: lp.at, prices: deal.rows.map((r) => r.key), caps: deal.cols };
  warnings.push(...caseWarnings(scenarioInputs));
  return {
    version: MODEL_VERSION,
    source: { fileName, modelDate: book.savedAt ?? null },
    property, capitalization, totalCost, yields, returns, exit, dates, debt, leasing, rentRoll, cashFlow, realEstateTaxes,
    modelExhibit: readModelExhibit(book, price, returns.levered.irr, warnings),
    sensitivities: { deal, lp, delayed },
    trace: traceModel(book),
    scenarioInputs,
    warnings,
  };
}

function readModelExhibit(book: Workbook, price: number | null, irr: number | null, warnings: string[]): string[][] | undefined {
  const range = book.namedRange?.("snip_model");
  if (!range || range.sheet.name.trim().toLowerCase() !== "assumptions" || range.right - range.left !== 12 ||
      range.bottom - range.top > 65 || price === null || irr === null || warnings.some(w => /exit-cap table/i.test(w))) return;
  const { sheet, top, bottom, left } = range;
  const exhibitPrice = find(sheet, /^Purchase Price$/i, { col: left, after: top - 1, before: bottom + 1 });
  const exhibitIrr = find(sheet, /^IRR$/i, { col: left, after: top - 1, before: bottom + 1 });
  const amount = exhibitPrice && num(sheet.at(exhibitPrice.row, left + 5));
  const result = exhibitIrr && num(sheet.at(exhibitIrr.row, left + 5));
  if (amount == null || result == null || Math.abs(amount - price) > 1 || Math.abs(result - irr) > 0.0005) {
    warnings.push("The workbook's Assumptions exhibit does not match the saved purchase price and levered IRR.");
    return;
  }
  return Array.from({ length: bottom - top + 1 }, (_, row) =>
    Array.from({ length: 13 }, (_, col) => {
      const value = sheet.at(top + row, left + col);
      if (typeof value !== "number") return str(value) ?? "";
      const [format, , zero] = (sheet.numberFormat?.(top + row, left + col) ?? "").split(";");
      if (value === 0 && zero?.includes('"-"')) return "–";
      if (/[dmy]\/[dmy]/i.test(format)) {
        const iso = excelDate(value);
        if (iso) return new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { timeZone: "UTC" });
      }
      const clean = format.replace(/\[[^\]]*]/g, "").replace(/"[^"]*"/g, "");
      const decimals = clean.match(/\.([#0]+)/)?.[1].length ?? 0;
      const percent = clean.includes("%");
      const digits = Math.abs(value * (percent ? 100 : 1)).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
      const prefix = format.match(/^\s*"([^"]*)"/)?.[1] ?? (format.includes("$") ? "$" : "");
      const suffix = percent ? "%" : format.includes("\\x") ? "x" : format.match(/[#0][^"]*"([^"]*)"/)?.[1] ?? "";
      const display = prefix + digits + (/^(?:Months|PSF)\b/i.test(suffix) ? " " : "") + suffix;
      return value < 0 ? '(' + display + ')' : display;
    }));
}

function readRentRoll(rr: Sheet, warnings: string[]): ModelSummary["rentRoll"] {
  const header = find(rr, /^Tenant$/i, { col: 2 });
  if (!header) { warnings.push("Couldn't find the rent roll header on the Rent Roll sheet."); return { rows: [], totalSf: null, waltYears: null }; }
  const cols = new Map<string, number>();
  for (let c = 2; c < 60; c++) { const v = str(rr.at(header.row, c)); if (v && !cols.has(norm(v))) cols.set(norm(v), c); }
  const col = (name: string) => cols.get(norm(name)) ?? null;
  // Dollar columns sit under group headings one or two rows up.
  const group = (re: RegExp) => {
    for (let r = header.row - 1; r >= header.row - 3; r--) for (let c = 2; c < 60; c++) {
      const v = str(rr.at(r, c)); if (v && re.test(v)) return c;
    }
    return null;
  };
  const sbr = group(/^Scheduled Base Rent at Closing$/i), market = group(/^Market Rent at Closing$/i), newLease = group(/^SBR at New Lease Start$/i);
  const costs = group(/^Leasing Costs During Hold Period$/i);
  const costColumn = (label: RegExp) => {
    if (costs === null) return null;
    for (let c = costs; c < costs + 6; c++) {
      if (label.test(str(rr.at(header.row, c)) ?? "")) return c;
    }
    return null;
  };
  const ti = costColumn(/^\$\s*TI$/i), lc = costColumn(/^\$\s*LC$/i), total = costColumn(/^\$\s*Total$/i);
  const at = (r: number, c: number | null) => (c === null ? null : rr.at(r, c));
  const rows: RentRollRow[] = [];
  let totalRow: number | null = null;
  const rentDetail = (r: number) => ({
    sbrAnnual: num(at(r, sbr)), sbrPsfMonthly: sbr === null ? null : num(at(r, sbr + 1)),
    marketAnnual: num(at(r, market)), marketPsfMonthly: market === null ? null : num(at(r, market + 1)),
    newLeaseAnnual: num(at(r, newLease)), rentCheck: num(at(r, col("Check"))),
    leasingCosts: { ti: num(at(r, ti)), lc: num(at(r, lc)), total: num(at(r, total)) },
  });
  for (let r = header.row + 1; r < header.row + 80; r++) {
    const label = str(rr.at(r, 2));
    if (!label) continue;
    if (/^Total$/i.test(label)) { totalRow = r; break; }
    if (/^(Tenancy|Subtotal|Leave Blank|Vacant)/i.test(label)) continue;
    const sf = num(at(r, col("SF")));
    if (sf === null) continue;
    rows.push({
      tenant: label.replace(/^\d+\.\s*/, ""),
      suite: str(at(r, col("Suite / Bldg."))),
      sf,
      pctSf: num(at(r, col("% of SF"))),
      start: excelDate(at(r, col("Lease Start"))),
      expiration: excelDate(at(r, col("Lease Expiration"))) ?? excelDate(at(r, col("Convert to Date"))),
      remainingMonths: num(at(r, col("Remaining Term (mo.)"))),
      mla: str(at(r, col("MLA Name"))),
      renewalPct: num(at(r, col("Renewal %"))),
      downtimeMonths: num(at(r, col("Downtime"))),
      downtimeActualMonths: num(at(r, col("DT Actual"))),
      ...rentDetail(r),
    });
  }
  if (!rows.length) warnings.push("The rent roll has no tenant rows.");
  return {
    rows,
    totalSf: totalRow ? num(at(totalRow, col("SF"))) : null,
    waltYears: totalRow ? num(at(totalRow, col("Remaining Term (mo.)"))) : null,
    totals: totalRow && rows.length ? { ...rentDetail(totalRow), tenant: "Total", suite: null,
      sf: num(at(totalRow, col("SF"))), pctSf: num(at(totalRow, col("% of SF"))) } : undefined,
  };
}

// Rows shown on the Cash Flow slide, in order. Section-scoped where a label
// repeats ("Leasing Costs" appears under both leasing/capex and the sale).
const CF_ROWS: Array<{ label: string; section?: RegExp; emphasis?: boolean; format?: "pct"; show?: string }> = [
  { label: "Potential Base Rent" },
  { label: "Absorption & Turnover Vacancy" },
  { label: "Free Rent" },
  { label: "Scheduled Base Rent", emphasis: true },
  { label: "Total Expense Recoveries" },
  { label: "Total Vacancy & Credit Loss" },
  { label: "Other Revenue and Adjustments" },
  { label: "TOTAL INCOME", emphasis: true, show: "Total Income" },
  { label: "TOTAL OPERATING EXPENSES", emphasis: true, show: "Total Operating Expenses" },
  { label: "NOI", emphasis: true },
  { label: "Cap Rate (Year 1 vs. PP, others vs. TC)", format: "pct", show: "Cap Rate (Yr 1 vs. PP, others vs. TC)" },
  { label: "NOI Growth YOY", format: "pct", show: "NOI Growth YoY" },
  { label: "Debt Service" },
  { label: "Capex Reserves" },
  { label: "NET CASH FLOW FROM OPERATIONS", emphasis: true, show: "Net Cash Flow from Operations" },
  { label: "Capex Costs", section: /^LEASING AND CAPEX$/ },
  { label: "Leasing Costs", section: /^LEASING AND CAPEX$/ },
  { label: "Sale Price", section: /^ASSET SALE/ },
  { label: "Sale Costs", section: /^ASSET SALE/ },
  { label: "Debt Payoff", section: /^ASSET SALE/ },
  { label: "Sale Proceeds", section: /^ASSET SALE/, emphasis: true, show: "Net Sale Proceeds" },
  { label: "LEVERED CASH FLOW", emphasis: true, show: "Levered Cash Flow" },
  { label: "Levered Cash-on-Cash", format: "pct" },
];

/** A Memo Pro Forma row's Year 1 value, as a positive amount (expenses are negative there). */
function readYear1(mpf: Sheet, label: RegExp): number | null {
  const yearRow = find(mpf, /^Year$/i, { col: 2 }), hit = find(mpf, label, { col: 2 });
  if (!yearRow || !hit) return null;
  for (let c = 5; c < 30; c++) if (num(mpf.at(yearRow.row, c)) === 1) { const v = num(mpf.at(hit.row, c)); return v === null ? null : Math.abs(v); }
  return null;
}

function readCashFlow(mpf: Sheet, holdYears: number | null, warnings: string[], range: ReturnType<NonNullable<Workbook["namedRange"]>>): ModelSummary["cashFlow"] {
  const yearRow = find(mpf, /^Year$/i, { col: 2 });
  if (!yearRow) { warnings.push("Couldn't find the Year header on Memo Pro Forma."); return { years: [], rows: [] }; }
  const hold = Math.ceil(holdYears ?? 10);
  const yearCols: Array<{ col: number; label: string }> = [{ col: 4, label: "Year 0" }];
  for (let c = 5; c < 30; c++) {
    const y = num(mpf.at(yearRow.row, c));
    if (y === null || y > hold) continue;
    yearCols.push({ col: c, label: `Year ${y}` });
  }
  const rows: CashFlowRow[] = [];
  const dateEnd = find(mpf, /^Date End$/i, { col: 2, after: yearRow.row, before: yearRow.row + 5 });
  if (range?.sheet === mpf && range.top <= yearRow.row && range.left === 2 && range.bottom - range.top <= 100) {
    const headings = /^(INCOME|OPERATING EXPENSES|DEBT SERVICE AND ADJUSTMENTS|LEASING AND CAPEX|ASSET SALE\s*\/\s*FINANCING|LEVERED CASH FLOW)$/i;
    for (let row = (dateEnd?.row ?? yearRow.row) + 1; row <= range.bottom; row++) {
      const label = str(mpf.at(row, 2));
      if (!label) continue;
      const values = yearCols.map(year => num(mpf.at(row, year.col)));
      const saleHeader = /^ASSET SALE\s*\/\s*FINANCING$/i.test(label);
      const empty = values.every(value => value === null);
      const section = (empty || saleHeader) && headings.test(label);
      if (section && rows.at(-1)?.section && norm(rows.at(-1)!.label) === norm(label)) continue;
      if (!section && empty) continue;
      rows.push({ label, values, section, emphasis: section || /^(total|net |NOI$|levered cash flow$|ending cash balance)/i.test(label),
        format: saleHeader ? "psf" : /cap rate|NOI growth|cash.on.cash/i.test(label) ? "pct" : undefined });
    }
  }
  if (!rows.length) for (const spec of CF_ROWS) {
    const section = spec.section ? find(mpf, spec.section, { col: 2 }) : null;
    if (spec.section && !section) continue;
    const exact = new RegExp(`^${spec.label.replace(/[.*+?^${}()|[\]\\&]/g, "\\$&")}\\s*$`, "i");
    // A label can also be a section heading ("LEVERED CASH FLOW" heads the
    // block that ends in the row of the same name): take the first with figures.
    let values: Array<number | null> | null = null;
    for (let after = section?.row ?? 0, hit = find(mpf, exact, { col: 2, after }); hit; after = hit.row, hit = find(mpf, exact, { col: 2, after })) {
      const v = yearCols.map((y) => num(mpf.at(hit!.row, y.col)));
      if (v.some((x) => x !== null)) { values = v; break; }
    }
    if (!values) continue;
    const zero = spec.format === "pct" ? 1e-6 : 0.5;
    if (values.every((v) => v === null || Math.abs(v) < zero)) continue; // all-zero rows are noise on a slide
    rows.push({ label: spec.show ?? spec.label, values, emphasis: spec.emphasis, format: spec.format });
  }
  // Year 0 (closing) only matters when some row carries a closing value.
  const closingUsed = rows.some((r) => r.values[0] !== null && Math.abs(r.values[0]!) >= 0.5);
  if (!closingUsed) { yearCols.shift(); for (const r of rows) r.values.shift(); }
  return { years: yearCols.map((y) => y.label), yearEnds: dateEnd ? yearCols.map(y => excelDate(mpf.at(dateEnd.row, y.col))) : undefined, rows };
}

function readGrid(pf: Sheet | null, title: RegExp, name: string): Grid | null {
  const t = find(pf, title, { col: 2 });
  if (!t || !pf) return null;
  // Header row: first row below the title whose columns C.. are exit caps.
  for (let r = t.row + 1; r < t.row + 4; r++) {
    const cols: number[] = [];
    for (let c = 3; c < 12; c++) { const v = num(pf.at(r, c)); if (v !== null && v > 0 && v < 0.2) cols.push(v); else if (cols.length) break; }
    if (!cols.length) continue;
    const rows: Grid["rows"] = [];
    for (let rr = r + 1; rr < r + 20; rr++) {
      const key = num(pf.at(rr, 2));
      if (key === null) break;
      rows.push({ key, cells: cols.map((_, i) => str(pf.at(rr, 3 + i)) ?? "—") });
    }
    return rows.length ? { title: name, rowLabel: "Purchase price", colLabel: "Exit cap", cols, rows, at: { sheet: pf.name, headerRow: r, keyCol: 2, firstCol: 3, rows: rows.length, cols: cols.length } } : null;
  }
  return null;
}

function readDelayedGrid(book: Workbook, name: string, returns: Ret, exitCap: number | null) {
  const range = book.namedRange?.(name);
  if (!range || exitCap === null || !fmtRet(returns) || range.bottom - range.top > 20 || range.right - range.left > 9) return null;
  const { sheet, top, bottom, left, right } = range;
  const header = top + 2;
  if (!cellShows(str(sheet.at(header, left)) ?? undefined, returns)) return null;
  const cols = Array.from({ length: right - left }, (_, i) => num(sheet.at(header, left + i + 1)));
  if (!cols.length || cols.some(cap => cap === null || cap <= 0 || cap >= 0.2)) return null;
  const caps = cols as number[];
  const baseColumn = caps.findIndex(cap => Math.abs(cap - exitCap) < 1e-6);
  if (baseColumn < 0) return null;
  const rows: Grid["rows"] = [];
  for (let row = header + 1; row <= bottom; row++) {
    const month = num(sheet.at(row, left));
    const cells = caps.map((_, i) => str(sheet.at(row, left + i + 1)) ?? "");
    if (month === null || !Number.isInteger(month) || month <= 0 || cells.some(cell => !/^\s*-?\d+(?:\.\d+)?%\s*\/\s*-?\d+(?:\.\d+)?x\s*$/i.test(cell))) return null;
    rows.push({ key: month, cells });
  }
  const base = rows.find(row => cellShows(row.cells[baseColumn], returns));
  if (!base) return null;
  return { month: base.key, grid: { title: name, rowLabel: "Months after closing", colLabel: "Exit cap", cols: caps, rows } };
}

export function attachAlternateHold(base: ModelSummary, alternate: ModelSummary): ModelSummary {
  const baseMonths = base.returns.holdMonths ?? (base.returns.holdYears ?? 0) * 12;
  const months = alternate.returns.holdMonths ?? (alternate.returns.holdYears ?? 0) * 12;
  if (!((baseMonths === 36 && months === 60) || (baseMonths === 60 && months === 36))) {
    throw new Error("Use a recalculated 36-month workbook with a 60-month base, or a 60-month workbook with a 36-month base.");
  }
  const priceOf = (model: ModelSummary) => model.capitalization.find(item => /price/i.test(item.label))?.amount;
  if (!base.property.address || !alternate.property.address || norm(base.property.address) !== norm(alternate.property.address) ||
      priceOf(base) == null || priceOf(base) !== priceOf(alternate) || base.dates.acquisition !== alternate.dates.acquisition) {
    throw new Error("The alternate workbook must have the same property, acquisition date, and purchase price as the base model.");
  }
  const { deal, lp } = alternate.sensitivities;
  if (!deal || !lp || alternate.warnings.some(w => /sensitivity|data tables/i.test(w))) {
    throw new Error("Recalculate and save the alternate workbook with current Deal and LP sensitivity tables.");
  }
  // A hold override that didn't take still produces "valid" tables: the base case's.
  const cellsOf = (grid: Grid | null) => JSON.stringify(grid?.rows.map(row => row.cells));
  if (cellsOf(deal) === cellsOf(base.sensitivities.deal) && cellsOf(lp) === cellsOf(base.sensitivities.lp)) {
    throw new Error(`The ${months}-month workbook's sensitivity tables are identical to the base case, so the hold change didn't recalculate. Recalculate (F9), save, and attach it again.`);
  }
  return { ...base, sensitivities: { ...base.sensitivities, alternate: { months, source: alternate.source.fileName, deal, lp } } };
}

// ---- Server-side guard ------------------------------------------------------
// The summary is built in the browser, so the server treats it as untrusted:
// bounded sizes and the expected shape. Everything is rendered as escaped text.
export function validateModelSummary(value: unknown): ModelSummary {
  const fail = (why: string): never => { throw new Error(`The model summary is invalid (${why}). Re-select the workbook.`); };
  if (!value || typeof value !== "object") fail("not an object");
  const json = JSON.stringify(value);
  if (json.length > 250_000) fail("too large");
  const m = value as ModelSummary;
  if (m.version !== MODEL_VERSION) fail("unknown version");
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8) fail("too deeply nested");
    if (typeof v === "string") { if (v.length > 600) fail("text too long"); return; }
    if (typeof v === "number") { if (!Number.isFinite(v)) fail("non-finite number"); return; }
    if (v === null || v === undefined || typeof v === "boolean") return;
    if (Array.isArray(v)) { if (v.length > 200) fail("list too long"); v.forEach((x) => walk(x, depth + 1)); return; }
    if (typeof v === "object") { for (const x of Object.values(v as object)) walk(x, depth + 1); return; }
    fail("unexpected value");
  };
  walk(m, 0);
  for (const key of ["source", "property", "totalCost", "yields", "returns", "dates", "debt", "rentRoll", "cashFlow", "sensitivities"] as const) {
    if (!m[key] || typeof m[key] !== "object") fail(`missing ${key}`);
  }
  for (const key of ["capitalization", "leasing", "warnings"] as const) if (!Array.isArray(m[key])) fail(`missing ${key}`);
  if (!Array.isArray(m.rentRoll.rows) || !Array.isArray(m.cashFlow.rows) || !Array.isArray(m.cashFlow.years)) fail("bad tables");
  if (m.modelExhibit != null && (!Array.isArray(m.modelExhibit) || !m.modelExhibit.length || m.modelExhibit.length > 66 ||
    m.modelExhibit.some(row => !Array.isArray(row) || row.length !== 13 || row.some(cell => typeof cell !== "string")))) fail("bad model exhibit");
  if (m.cashFlow.yearEnds != null && (!Array.isArray(m.cashFlow.yearEnds) || m.cashFlow.yearEnds.length !== m.cashFlow.years.length ||
    m.cashFlow.yearEnds.some(value => value !== null && typeof value !== "string"))) fail("bad cash flow dates");
  const checkScenarioGrid = (grid: Grid | undefined) => {
    if (!grid || !Array.isArray(grid.cols) || !grid.cols.length || grid.cols.length > 9 ||
        grid.cols.some(cap => typeof cap !== "number" || cap <= 0 || cap >= 0.2) ||
        !Array.isArray(grid.rows) || !grid.rows.length || grid.rows.length > 19 ||
        grid.rows.some(row => !row || typeof row.key !== "number" || !Array.isArray(row.cells) ||
          row.cells.length !== grid.cols.length || row.cells.some(cell => typeof cell !== "string"))) fail("bad sensitivity grid");
  };
  if (m.sensitivities.alternate != null) {
    const alternate = m.sensitivities.alternate;
    const baseMonths = m.returns.holdMonths ?? (m.returns.holdYears ?? 0) * 12;
    if (!([36, 60].includes(baseMonths) && alternate.months === 96 - baseMonths) || typeof alternate.source !== "string") fail("bad alternate hold");
    checkScenarioGrid(alternate.deal);
    checkScenarioGrid(alternate.lp);
  }
  if (m.sensitivities.delayed != null) {
    checkScenarioGrid(m.sensitivities.delayed.deal);
    checkScenarioGrid(m.sensitivities.delayed.lp);
  }
  return m;
}
