// Deal form fields the IC deck needs that neither the model nor research can
// supply: zoning (only ever from a person, with a source), saved on the deal.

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

export interface IcDeckFormInputs {
  zoning?: ZoningInput | null;
}

const clean = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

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
