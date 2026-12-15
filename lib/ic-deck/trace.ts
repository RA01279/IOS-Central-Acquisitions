// lib/ic-deck/trace.ts
//
// Where each headline number comes from, as a named workbook cell.
//
// The deck reads its figures by label from ES Summary and Pro Forma (model.ts).
// This module independently finds the same figures on the Assumptions tab, the
// page the team reviews, and records the cell address of each one. Every cell is
// confirmed by its row label AND its column heading before it is used, e.g. the
// unlevered IRR is the "IRR" row under the "Unlevered" heading, not "F5".
//
// The deck labels model-sourced values with these addresses, and the tie-out
// (tieout.ts) checks every number on the Executive Summary and Centerbridge
// slides against them. A cell holding an Excel error is never read: the guard
// below throws, which fails the build.

import { numberToCol, type CellValue, type Sheet, type Workbook } from "./xlsx-lite";

export interface TracedCell {
  /** e.g. "Assumptions!J7" */
  ref: string;
  /** The row label (and column heading) that identified the cell. */
  label: string;
  value: number;
}

export type TraceKey =
  | "leveredIrr" | "lpIrr" | "unleveredIrr"
  | "leveredMultiple" | "lpMultiple" | "unleveredMultiple"
  | "leveredCoc" | "unleveredCoc"
  | "goingIn" | "inPlaceNoi" | "purchaseBasis"
  | "mtmAllIn" | "mtmNoi" | "allInBasis"
  | "stabilizedYoc"
  | "holdMonths" | "exitCap" | "marketRentPsfMonthly"
  | "purchasePrice" | "totalUses"
  | "waltYears";

export type ModelTrace = Partial<Record<TraceKey, TracedCell>>;

/** Excel errors the deck must never read. #N/A and #NUM! can be legitimate in extreme sensitivity cells. */
const FATAL = /^#(REF!|VALUE!|DIV\/0!|NAME\?|NULL!)$/;

export class ModelCellError extends Error {}

/**
 * The workbook, except that reading a cell that holds an Excel error throws
 * instead of quietly reading as blank. Only cells actually read are checked:
 * errors on tabs the deck never opens (e.g. the hidden Deal Overview's #REF!)
 * do not matter.
 */
export function guardErrors(book: Workbook): Workbook {
  const wrapped = new Map<string, Sheet | null>();
  const guard = (sheet: Sheet | null): Sheet | null => {
    if (!sheet || !sheet.errors) return sheet;
    const bad = new Map<string, string>();
    for (const e of sheet.errors()) if (FATAL.test(e.value)) bad.set(`${e.row}:${e.col}`, e.value);
    if (!bad.size) return sheet;
    const fail = (row: number, col: number) => {
      const v = bad.get(`${row}:${col}`);
      if (v) throw new ModelCellError(`The model cell '${sheet.name}'!${numberToCol(col)}${row} holds ${v}, and the deck needs it. Fix it in Excel, save, and build again.`);
    };
    return {
      ...sheet,
      name: sheet.name,
      hidden: sheet.hidden,
      at(row: number, col: number) { fail(row, col); return sheet.at(row, col); },
      get(address: string) {
        const m = /^([A-Z]+)(\d+)$/.exec(address.toUpperCase());
        if (m) { let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; fail(Number(m[2]), c); }
        return sheet.get(address);
      },
      cells: () => sheet.cells(),
      errors: sheet.errors ? () => sheet.errors!() : undefined,
      numberFormat: sheet.numberFormat ? (r: number, c: number) => sheet.numberFormat!(r, c) : undefined,
    };
  };
  return {
    ...book,
    sheetNames: book.sheetNames,
    savedAt: book.savedAt,
    sheet(name: string) {
      if (!wrapped.has(name)) wrapped.set(name, guard(book.sheet(name)));
      return wrapped.get(name)!;
    },
    namedRange: book.namedRange ? (n: string) => {
      const r = book.namedRange!(n);
      return r ? { ...r, sheet: guard(r.sheet)! } : null;
    } : undefined,
  };
}

const num = (v: CellValue) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: CellValue) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

function findLabel(sheet: Sheet, re: RegExp, col?: number, maxRow = 120) {
  for (const c of sheet.cells()) {
    if (c.row > maxRow) continue;
    if (col && c.col !== col) continue;
    if (typeof c.value === "string" && re.test(text(c.value))) return { row: c.row, col: c.col };
  }
  return null;
}

/** First number right of a label, within a few columns. */
function rightOf(sheet: Sheet, at: { row: number; col: number }, span = 8) {
  for (let c = at.col + 1; c <= at.col + span; c++) { const v = num(sheet.at(at.row, c)); if (v !== null) return { col: c, value: v }; }
  return null;
}

/**
 * The headline cells on the Assumptions tab, each confirmed by row label and
 * column heading. Missing cells are simply absent; mismatches with the deck's
 * own reading are reported by `crossCheck`.
 */
export function traceModel(book: Workbook): ModelTrace {
  const out: ModelTrace = {};
  const a = book.sheet("Assumptions");
  if (a) {
    const ref = (r: number, c: number) => `Assumptions!${numberToCol(c)}${r}`;
    const put = (key: TraceKey, r: number, c: number, label: string) => {
      const v = num(a.at(r, c));
      if (v !== null) out[key] = { ref: ref(r, c), label, value: v };
    };
    // Returns block: a heading row with "Levered LP Returns", "Unlevered", "Levered".
    const lpHead = findLabel(a, /^Levered LP Returns$/i, undefined, 30);
    if (lpHead) {
      const headings = new Map<string, number>();
      for (let c = lpHead.col; c < lpHead.col + 6; c++) { const h = text(a.at(lpHead.row, c)).toLowerCase(); if (h && !headings.has(h)) headings.set(h, c); }
      const cols = { lp: headings.get("levered lp returns"), unlevered: headings.get("unlevered"), levered: headings.get("levered") };
      const rowOf = (re: RegExp) => { for (let r = lpHead.row + 1; r <= lpHead.row + 6; r++) if (re.test(text(a.at(r, 2)))) return r; return null; };
      const irr = rowOf(/^IRR$/i), mult = rowOf(/^Multiple$/i), coc = rowOf(/^Avg\.? Cash-on-Cash$/i);
      const each = (row: number | null, label: string, keys: Partial<Record<"lp" | "unlevered" | "levered", TraceKey>>) => {
        if (!row) return;
        for (const [k, key] of Object.entries(keys) as Array<["lp" | "unlevered" | "levered", TraceKey]>) {
          const c = cols[k];
          if (c) put(key, row, c, `${label}, ${k === "lp" ? "Levered LP Returns" : k === "unlevered" ? "Unlevered" : "Levered"} column`);
        }
      };
      each(irr, "IRR", { lp: "lpIrr", unlevered: "unleveredIrr", levered: "leveredIrr" });
      each(mult, "Multiple", { lp: "lpMultiple", unlevered: "unleveredMultiple", levered: "leveredMultiple" });
      each(coc, "Avg. Cash-on-Cash", { unlevered: "unleveredCoc", levered: "leveredCoc" });
    }
    // Summary metrics: label in one column, "% Cap Rate" / "$ NOI" / "$ Basis" headings above.
    const capHead = findLabel(a, /^% Cap Rate$/i, undefined, 30);
    if (capHead) {
      const noiCol = /NOI/i.test(text(a.at(capHead.row, capHead.col + 1))) ? capHead.col + 1 : null;
      const basisCol = /Basis/i.test(text(a.at(capHead.row, capHead.col + 2))) ? capHead.col + 2 : null;
      const metric = (re: RegExp) => { for (let r = capHead.row + 1; r <= capHead.row + 8; r++) { const l = text(a.at(r, capHead.col - 1)); if (re.test(l)) return { r, l }; } return null; };
      const going = metric(/^Going-?in Cap Rate/i);
      if (going) {
        put("goingIn", going.r, capHead.col, `${going.l}, % Cap Rate`);
        if (noiCol) put("inPlaceNoi", going.r, noiCol, `${going.l}, $ NOI`);
        if (basisCol) put("purchaseBasis", going.r, basisCol, `${going.l}, $ Basis`);
      }
      const mtm = metric(/^MTM Cap Rate vs\.? All-?in Cost$/i);
      if (mtm) {
        put("mtmAllIn", mtm.r, capHead.col, `${mtm.l}, % Cap Rate`);
        if (noiCol) put("mtmNoi", mtm.r, noiCol, `${mtm.l}, $ NOI`);
        if (basisCol) put("allInBasis", mtm.r, basisCol, `${mtm.l}, $ Basis`);
      }
      // Template versions call the exit-year yield on all-in cost by different names.
      const stab = metric(/^(Yield on Cost at Exit|Return on Cost at Exit|Stabilized Cap Rate)$/i);
      if (stab) put("stabilizedYoc", stab.r, capHead.col, `${stab.l}, % Cap Rate`);
    }
    // Disposition and capitalization: label in column B, amount further right.
    for (const [key, re, label] of [
      ["holdMonths", /^Hold Period$/i, "Hold Period"], ["exitCap", /^Exit Cap$/i, "Exit Cap"],
      ["purchasePrice", /^Purchase Price$/i, "Purchase Price, $ Amount"], ["totalUses", /^Total Uses$/i, "Total Uses, $ Amount"],
    ] as Array<[TraceKey, RegExp, string]>) {
      const at = findLabel(a, re, 2, 80);
      if (!at) continue;
      // Capitalization rows carry $ PSF then $ Amount: take the "$ Amount" column.
      const amountHead = key === "purchasePrice" || key === "totalUses" ? findLabel(a, /^\$ Amount$/i, undefined, at.row) : null;
      if (amountHead) put(key, at.row, amountHead.col, label);
      else { const hit = rightOf(a, at); if (hit) put(key, at.row, hit.col, label); }
    }
    const rent = findLabel(a, /^Market Rent \$ ?PSF ?\/ ?Mo/i, undefined, 60);
    if (rent) { const hit = rightOf(a, rent, 6); if (hit) put("marketRentPsfMonthly", rent.row, hit.col, text(a.at(rent.row, rent.col))); }
  }
  // WALT: Rent Roll "Total" row under "Remaining Term (mo.)" (SF-weighted years).
  const rr = book.sheet("Rent Roll");
  if (rr) {
    const head = findLabel(rr, /^Tenant$/i, 2, 80);
    if (head) {
      let remCol: number | null = null;
      for (let c = 2; c < 60 && remCol === null; c++) if (/^Remaining Term \(mo\.\)$/i.test(text(rr.at(head.row, c)))) remCol = c;
      for (let r = head.row + 1; r < head.row + 80 && remCol !== null; r++) {
        if (/^Total$/i.test(text(rr.at(r, 2)))) {
          const v = num(rr.at(r, remCol));
          if (v !== null) out.waltYears = { ref: `'Rent Roll'!${numberToCol(remCol)}${r}`, label: "Total row, Remaining Term (mo.) column (SF-weighted years)", value: v };
          break;
        }
      }
    }
  }
  return out;
}

/** Pairs of (trace key, the deck's own reading) that must agree. */
export function crossCheck(trace: ModelTrace, readings: Partial<Record<TraceKey, number | null | undefined>>, tolerance = 1e-6): string[] {
  const out: string[] = [];
  for (const [key, mine] of Object.entries(readings) as Array<[TraceKey, number | null | undefined]>) {
    const t = trace[key];
    if (!t || mine == null) continue;
    const scale = Math.max(1, Math.abs(t.value));
    if (Math.abs(t.value - mine) > tolerance * scale) out.push(`${t.ref} (${t.label}) is ${t.value}, but the deck read ${mine} from ES Summary / Pro Forma.`);
  }
  return out;
}
