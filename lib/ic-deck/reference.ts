import PizZip from "pizzip";
import type { Narrative, NarrativeKey } from "../agents/ic-narrative";

/**
 * Exhibits kept from a same-property source deck, by the role of the slide in
 * our deck. A source deck may be the 24-slide Aldine format, a 25-slide Hopper
 * deck (Centerbridge last) or a current Hopper deck (Centerbridge at slide 3,
 * no portfolio slides), so each exhibit is found by its slide title, never by
 * position.
 */
const EXHIBIT_TITLES: Array<[string, RegExp]> = [
  ["canvasOccupancy", /IOS Market Canvas\s*[–-]\s*Occupancy/i], ["canvasTenancy", /IOS Market Canvas\s*[–-]\s*Tenancy/i],
  ["canvasOwnership", /IOS Market Canvas\s*[–-]\s*Ownership/i], ["canvas", /IOS Market Canvas(?!\s*[–-])/i],
  ["location", /Location Overview/i], ["aerial", /Aerial Overview/i], ["aerialClose", /Aerial Snapshot/i],
  ["snapshots", /Property Snapshots/i], ["tenant", /Tenant Overview/i], ["ddBudget", /Due Diligence Budget/i],
];
export const REFERENCE_EXHIBIT_ROLES_LIST = EXHIBIT_TITLES.map(([role]) => role);
/** role -> source slide number, from each slide's title. */
export function referenceRoles(zip: PizZip): Record<string, number> {
  const out: Record<string, number> = {};
  const count = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length;
  for (let n = 2; n <= count; n++) {
    // The title is the first text on the slide (the "> Title" band).
    const head = referenceText(zip, n).slice(0, 90);
    const hit = EXHIBIT_TITLES.find(([role, re]) => !(role in out) && re.test(head));
    if (hit) out[hit[0]] = n;
  }
  return out;
}
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
export function referenceText(zip: PizZip, number: number) {
  return [...(zip.file(`ppt/slides/slide${number}.xml`)?.asText() ?? "").matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map(m => decode(m[1])).join(" ");
}

export function referenceBudget(zip: PizZip) {
  const n = referenceRoles(zip).ddBudget;
  const xml = n ? zip.file(`ppt/slides/slide${n}.xml`)?.asText() ?? "" : "";
  const rows = [...xml.matchAll(/<a:tr\b[^>]*>[\s\S]*?<\/a:tr>/g)].map(row =>
    [...row[0].matchAll(/<a:tc>[\s\S]*?<\/a:tc>/g)].map(cell =>
      [...cell[0].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map(t => decode(t[1])).join("").trim()).filter(Boolean));
  const amount = (row: string[] | undefined) => {
    const text = row?.[row.length - 1]?.replace(/[$,\s]/g, "") ?? "";
    return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
  };
  return { deposit: amount(rows.find(row => /^refundable deposit$/i.test(row[0]))), total: amount(rows.filter(row => /^total$/i.test(row[0])).pop()) };
}

export function referenceNarrative(zip: PizZip, name: string): Narrative {
  const paragraphs = [...(zip.file("ppt/slides/slide2.xml")?.asText() ?? "").matchAll(/<a:p>[\s\S]*?<\/a:p>/g)]
    .map(m => [...m[0].matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map(t => decode(t[1])).join("").trim());
  const labels: Record<string, NarrativeKey | null> = { "Location Highlights": "locationHighlights", "Zoning": "zoning", "Business Plan": null, "Underwriting Assumptions": null, "Site Overview": null, "Centerbridge Returns": null, "Tenant Demand": null, "Deal Status": null };
  const sections = Object.fromEntries(["locationHighlights", "zoning", "tenant", "tenantCredit", "market"].map(k => [k, { bullets: [] as string[], sources: [`Analyst source deck: ${name}; retained source text, not newly researched.`], unverified: [] as string[] }])) as Narrative["sections"];
  let key: NarrativeKey | null = null;
  for (const paragraph of paragraphs) {
    if (paragraph in labels) { key = labels[paragraph]; continue; }
    if (key && paragraph && paragraph.length <= 600 && sections[key].bullets.length < 2) sections[key].bullets.push(paragraph);
  }
  return { version: "ic-narrative-v1", sections };
}

/** Exhibits may be reused only for the subject explicitly identified on the cover. */
export function validateReference(bytes: Uint8Array, address: string): PizZip {
  let zip: PizZip;
  try { zip = new PizZip(bytes); } catch { throw new Error("The source deck is not a readable PowerPoint."); }
  const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const key = normalize(address);
  if (key.length < 8 || !normalize(referenceText(zip, 1)).includes(key)) throw new Error("The source deck cover does not match this property's address. Choose the executive summary for this deal.");
  // Any exec summary format works as long as its exhibits can be found by title.
  const roles = referenceRoles(zip);
  if (!roles.tenant || !roles.ddBudget) throw new Error("Use an executive summary (with Tenant Overview and Due Diligence Budget slides) for source exhibits.");
  return zip;
}
