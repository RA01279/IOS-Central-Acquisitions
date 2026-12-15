// Deal form fields the IC deck needs that neither the model nor research can
// supply, saved on the deal (deals.ic_deck_inputs): zoning (only ever from a
// person, with a source), the diligence budget and the deposits.

export type ZoningStatus = "confirmed" | "unconfirmed";

export interface ZoningInput {
  status: ZoningStatus;
  /** District / designation, e.g. "I-2 Heavy Industrial". */
  district?: string | null;
  /** What the code allows for the use, in the analyst's words. */
  text?: string | null;
  /** Where it was confirmed: municipality letter, zoning map, code section, call with planner. */
  source?: string | null;
}

export interface BudgetLine { label: string; amount: number | null }

export interface IcDeckFormInputs {
  zoning?: ZoningInput | null;
  /** Total diligence budget; contingency is the plug to it. */
  ddBudgetTotal?: number | null;
  /** Quoted diligence costs (Phase I, zoning report, title, survey, legal, ...). */
  ddBudgetLines?: BudgetLine[] | null;
  /** Deposits at signing and at DD expiration (total, before the split). */
  initialDeposit?: number | null;
  additionalDeposit?: number | null;
}

/** Co-investment split applied to every deposit and diligence line. */
export const DALFEN_SHARE = 0.05;
export const PARTNER_SHARE = 1 - DALFEN_SHARE;
export const PARTNER_NAME = "Centerbridge";
export const DEFAULT_DD_LINES = ["Phase I ESA", "Zoning report", "Title & survey", "Property condition", "Legal"];

const clean = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const money = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};

/** Accepts the API body or saved jsonb; drops anything malformed. */
export function parseFormInputs(raw: unknown): IcDeckFormInputs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, any>;
  const z = r.zoning && typeof r.zoning === "object" ? r.zoning : null;
  const lines = Array.isArray(r.ddBudgetLines) ? r.ddBudgetLines
    .map((l: any) => ({ label: clean(l?.label) ?? "", amount: money(l?.amount) }))
    .filter((l: BudgetLine) => l.label).slice(0, 12) : null;
  return {
    zoning: z ? { status: z.status === "confirmed" ? "confirmed" : "unconfirmed", district: clean(z.district), text: clean(z.text), source: clean(z.source) } : null,
    ddBudgetTotal: money(r.ddBudgetTotal),
    ddBudgetLines: lines,
    initialDeposit: money(r.initialDeposit),
    additionalDeposit: money(r.additionalDeposit),
  };
}

/** Saved values overwritten by the keys the request sends. */
export function mergeFormInputs(saved: unknown, patch: unknown): IcDeckFormInputs {
  const p = (patch && typeof patch === "object" ? patch : {}) as Record<string, unknown>;
  return parseFormInputs({ ...parseFormInputs(saved), ...p });
}

/**
 * Zoning counts as confirmed only when someone marked it confirmed AND wrote
 * what it is AND named a source. Anything less prints as unconfirmed.
 */
export function zoningState(z: ZoningInput | null | undefined): { confirmed: boolean; district: string | null; text: string | null; source: string | null; why: string | null } {
  const district = clean(z?.district), text = clean(z?.text), source = clean(z?.source);
  if (!z || z.status !== "confirmed") return { confirmed: false, district, text, source, why: "not marked confirmed on the deal" };
  if (!district && !text) return { confirmed: false, district, text, source, why: "marked confirmed but no district or permitted-use text entered" };
  if (!source) return { confirmed: false, district, text, source, why: "marked confirmed but no source entered" };
  return { confirmed: true, district, text, source, why: null };
}

export interface SplitRow { label: string; total: number | null; dalfen: number | null; partner: number | null }
const split = (label: string, total: number | null): SplitRow => ({
  label, total, dalfen: total == null ? null : Math.round(total * DALFEN_SHARE * 100) / 100, partner: total == null ? null : Math.round(total * PARTNER_SHARE * 100) / 100,
});

/**
 * Diligence budget with contingency as the plug to the entered total, and the
 * deposits, every row split Dalfen / partner. `problems` explains anything that
 * keeps the table from closing (no total, quotes above the total).
 */
export function ddBudget(f: IcDeckFormInputs | null | undefined, loiDeposit: number | null = null) {
  const lines = (f?.ddBudgetLines ?? []).filter((l) => l.amount != null);
  const quoted = lines.reduce((s, l) => s + (l.amount ?? 0), 0);
  const total = f?.ddBudgetTotal ?? null;
  const contingency = total == null ? null : Math.round((total - quoted) * 100) / 100;
  const problems: string[] = [];
  if (total == null) problems.push("No total diligence budget entered, so contingency (the plug) can't be set.");
  else if (contingency! < 0) problems.push(`Quoted diligence costs (${quoted.toLocaleString("en-US")}) exceed the total budget (${total.toLocaleString("en-US")}) by ${(-contingency!).toLocaleString("en-US")}.`);
  const initial = f?.initialDeposit ?? loiDeposit;
  const depositSource = f?.initialDeposit != null ? "deal form" : loiDeposit != null ? "LOI terms" : null;
  const deposits = [split("Initial deposit", initial), ...(f?.additionalDeposit != null ? [split("Additional deposit", f.additionalDeposit)] : [])];
  const depositTotal = deposits.every((d) => d.total == null) ? null : deposits.reduce((s, d) => s + (d.total ?? 0), 0);
  if (initial == null) problems.push("No deposit entered (deal form or LOI terms).");
  return {
    lines: [...lines.map((l) => split(l.label, l.amount)), split("Contingency", contingency)],
    total: split("Total", total),
    deposits, depositTotal: split("Total", depositTotal), depositSource,
    problems,
  };
}
