// lib/ic-deck/deck.ts
//
// The IC executive summary in the Lathrop reference order, with the Centerbridge returns test at CENTERBRIDGE_SLIDE. Every
// figure comes from one of three places, and each slide's notes say which:
//   - the acquisition model (ModelSummary, read from the workbook's cached values)
//   - Hopper records (deal, LOI terms, comps, owned assets)
//   - Google Static Maps imagery of the recorded pin
// What none of those can supply -- tenant credit, market canvas research,
// photos, zoning determinations -- is left as a clearly marked open item rather
// than written for the analyst.

import PizZip from "pizzip";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelSummary } from "./model";
import type { NarrativeKey, NarrativeSection } from "../agents/ic-narrative";
import { projectToView, OWNER_RULE, type MarketCanvas, type CanvasRow, type MapView } from "./canvas";
import { TieOut } from "./tieout";
import type { ScenarioTable, PriceGrids } from "./scenarios";
import { zoningState, ddBudget, DALFEN_SHARE, PARTNER_SHARE, PARTNER_NAME, type IcDeckFormInputs } from "./form-inputs";
import type { TaxSummary } from "../property-taxes/summary";
import { INK, MUTED, NAVY, R_NS, REL_NS, SlideBuilder, type Picture, type Para } from "./pptx-kit";
import { referenceRoles, validateReference, referenceBudget } from "./reference";
import type { DeckPhotos, DeckSnips } from "./exhibits";
import { evaluateCenterbridge, resolveCenterbridgeInputs, bps as fmtBps, TARGETS as CB_TARGETS, CENTERBRIDGE_SLIDE, type CenterbridgeInputs, type Status as CbStatus } from "./centerbridge";

export interface DeckComp {
  n: number;
  address: string;
  city: string | null;
  date: string | null;
  dateEstimated?: boolean;
  buildingSf: number | null;
  acres: number | null;
  /** Quoted as recorded, with its unit, e.g. "$5,200 / acre / mo". */
  quoted: string;
  /** Normalised: lease $/SF bldg/mo, sale $/SF bldg. */
  normalized: string;
  normalizedUnit?: string;
  party: string | null;
  distanceMi: number | null;
  capRate?: number | null;
  lat?: number;
  lng?: number;
}
export interface DeckAsset { address: string; city: string | null; acres: number | null; buildingSf: number | null; status: string; occupancy: string | null; distanceMi: number | null }

export interface IcDeckInput {
  model: ModelSummary;
  deal: {
    id: string;
    address: string;
    city: string | null;
    state: string | null;
    market: string | null;
    submarket: string | null;
    stage: string;
    stageLabel: string;
    acquisitionType: string | null;
    contractPrice: number | null;
    lastOffer: { price: number; date: string } | null;
    ddEndOn: string | null;
    closingOn: string | null;
    loi: Record<string, string>;
  };
  leaseComps: DeckComp[];
  saleComps: DeckComp[];
  compRadiusMiles: number;
  compRadii?: { lease: number; sale: number };
  assets: DeckAsset[];
  /** Sourced agent drafts for the sections Hopper can't fill. Optional. */
  narrative?: { sections: Record<NarrativeKey, NarrativeSection>; runAt: string };
  /** Computed site exhibits (parcel outline, highway access); null = not found. */
  site?: {
    parcel: { acres: number; parcelCount: number; dealAcres: number | null; matchesDeal: boolean | null; owner: string | null; source: string } | null;
    highway: { caption: string; source: string } | null;
    /** IOS inventory around the site (slides 12-15), with each map's legend colors. */
    canvas?: (MarketCanvas & { view: MapView; legends: Record<"occupancy" | "tenantUse" | "owner", Record<string, string>> }) | null;
  };
  /** Researched property tax bills (Property Taxes workspace), latest year. */
  taxes?: TaxSummary | null;
  /** Team photos from the deal's Documents (IC Exhibit files); they replace Google imagery and placeholders. */
  photos?: DeckPhotos;
  /** Excel pictures of the model's snip_ ranges for this UW version (slides 2, 8, 10, 11). */
  snips?: DeckSnips;
  /** Centerbridge returns test inputs saved on the deal; blank IRR and WALT come from the model. */
  centerbridge?: CenterbridgeInputs | null;
  /** Required sensitivities recalculated in Excel (scenarios.ts); why = reason they are unavailable. */
  scenarios?: { hold: ScenarioTable | null; rent: ScenarioTable | null; missingRent: number[]; engine: string | null; ranAt: string | null; why?: string | null; priceGrids?: PriceGrids | null } | null;
  /** Deal form fields for the deck (zoning, ...); see form-inputs.ts. */
  form?: IcDeckFormInputs | null;
  /** Filled during the build: items the deck needs and doesn't have yet. */
  report?: { missing: string[]; tieout?: string[] };
  maps: Partial<Record<"coverPhoto" | "coverAerial" | "location" | "aerial" | "aerialClose" | "leaseComps" | "saleComps" | "portfolio" | "canvasOccupancy" | "canvasTenancy" | "canvasOwnership", Picture>>;
  preparedOn: Date;
  reference?: { bytes: Uint8Array; name: string };
}

// ---- formatting -------------------------------------------------------------
const usd = (v: number | null | undefined, d = 0) => (v == null ? "—" : `${v < 0 ? "(" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}${v < 0 ? ")" : ""}`);
const n0 = (v: number | null | undefined) => (v == null ? "—" : `${v < 0 ? "(" : ""}${Math.abs(Math.round(v)).toLocaleString("en-US")}${v < 0 ? ")" : ""}`);
const sf = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v).toLocaleString("en-US")} SF`);
const pct = (v: number | null | undefined, d = 2) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
const ac = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(2)} AC`);
const mult = (v: number | null | undefined) => (v == null ? "—" : `${v.toFixed(2)}x`);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const date = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${m}/${d}/${y}`;
};
const monthYear = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
const monthYearIso = (iso: string | null | undefined) => (iso ? `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : "—");
const millions = (v: number) => `${(v / 1e6).toFixed(2)}M`;
const CB_INPUT_LABELS: Record<keyof CenterbridgeInputs, string> = {
  marketType: "Market type", dealType: "Deal type", untrendedYoc: "Untrended YoC", stabilizedYoc: "Stabilized YoC",
  waltMonths: "WALT at closing", unleveredIrr: "Unlevered IRR", goingInYield: "Going-in yield",
};

const OPEN = (what: string): Para => ({ runs: [{ text: `[Analyst: ${what}]`, color: "B4541A", italic: true }] });
const DRAFT_TAG = { text: "  Sourced draft — verify", color: "B4541A", italic: true, bold: false, size: 7 };

function renderAssumptionsExhibit(slide: SlideBuilder, rows: string[][]) {
  const sections = /^(RETURNS|CAPITALIZATION|DISPOSITION|INFLATION AND VACANCY \/ CREDIT LOSS ASSUMPTIONS|EXIT CAP SENSITIVITY|SUMMARY METRICS|LEASING ASSUMPTIONS|FINANCING|OTHER ASSUMPTIONS)$/;
  const rowHeight = Math.min(0.103, 5.69 / rows.length);
  const font = Math.min(5.7, rowHeight * 56);
  const blocks = [
    { x: 1.12, widths: [1.18, 0.26, 0.47, 0.55, 0.47, 0.47], offset: 0 },
    { x: 4.62, widths: [1.25, 0.57, 0.54, 0.71, 0.85, 0.31], offset: 7 },
  ];
  for (const { x, widths, offset } of blocks) {
    const edges = [x];
    for (const width of widths) edges.push(edges.at(-1)! + width);
    rows.forEach((row, index) => {
      const values = row.slice(offset, offset + widths.length);
      if (!values.some(Boolean)) return;
      const y = 1.28 + index * rowHeight;
      const width = edges.at(-1)! - x - (offset === 7 && !values.at(-1) ? widths.at(-1)! : 0);
      const label = values[0];
      const band = sections.test(label);
      const total = /^(total |subtotal|all-in rate)/i.test(label);
      const returns = offset === 0 && /^(IRR|Profit|Multiple|Avg\. Cash-on-Cash)$/i.test(label);
      if (band || returns || total) slide.rect({ x, y, w: width, h: rowHeight }, band ? "14213D" : returns ? "DADADA" : "F0F0F0");
      if (total) slide.rect({ x, y, w: width, h: 0.004 }, "737373");
      values.forEach((value, column) => {
        if (!value) return;
        const next = values.findIndex((cell, i) => i > column && Boolean(cell));
        const end = column === 0 ? (next < 0 ? widths.length : next) : column + 1;
        const cellWidth = edges[end] - edges[column];
        const cellFont = Math.min(font, (cellWidth - 0.035) * 72 / (0.52 * value.length));
        slide.text(value, { x: edges[column], y, w: cellWidth, h: rowHeight },
          { size: cellFont, bold: band || total || returns, color: band ? "FFFFFF" : "111111",
            align: column === 0 ? "l" : "r", anchor: "ctr", compact: true });
      });
    });
  }
}

export function renderIcDeck(input: IcDeckInput): Buffer {
  const { model: m, deal } = input;
  const zip = input.reference
    ? validateReference(input.reference.bytes, input.deal.address)
    : new PizZip(readFileSync(join(process.cwd(), "lib/ic-deck/templates/ic-deck.pptx")));
  const property = deal.address || m.property.address || "Subject property";
  const sourceBudget = input.reference ? referenceBudget(zip) : null;
  const cityState = m.property.cityState ?? [deal.city, deal.state].filter(Boolean).join(", ");
  // Leased at closing: not vacant, not a spec placeholder, and not starting after the
  // acquisition date. A spec lease the model underwrites later is a lease-up, not a tenant.
  const vacantRow = (r: { tenant: string }) => /vacan/i.test(r.tenant);
  const specRow = (r: { tenant: string; start: string | null }) => !vacantRow(r) && (/\bspec(ulative)?\b/i.test(r.tenant) || (!!r.start && !!m.dates.acquisition && r.start > m.dates.acquisition));
  const inPlace = m.rentRoll.rows.filter((r) => !vacantRow(r) && !specRow(r));
  const specStarts = m.rentRoll.rows.filter(specRow).map((r) => r.start).filter((d): d is string => !!d).sort();
  const leaseUp = m.rentRoll.rows.some(specRow) ? { from: specStarts[0] ?? null } : null;
  const tenants = inPlace.map((r) => r.tenant);
  // Leased share of the rent roll's own total: IOS rent rolls are often in land SF
  // (the model basis), so dividing by building SF overstated occupancy (e.g. 1,023%).
  const leasedSf = inPlace.reduce((s, r) => s + (r.sf ?? 0), 0);
  const occupiedRaw = m.rentRoll.totalSf ? leasedSf / m.rentRoll.totalSf : m.property.buildingSf ? leasedSf / m.property.buildingSf : null;
  const occupied = occupiedRaw != null && occupiedRaw <= 1.0005 ? Math.min(occupiedRaw, 1) : null;
  const price = m.capitalization.find((c) => /price/i.test(c.label))?.amount ?? null;
  const pricePsf = m.capitalization.find(c => /price/i.test(c.label))?.psf;
  const denominator = price && pricePsf && m.property.siteSf && Math.abs(price / m.property.siteSf - pricePsf) / pricePsf < .02 ? "land" : price && pricePsf && m.property.buildingSf && Math.abs(price / m.property.buildingSf - pricePsf) / pricePsf < .02 ? "building" : "model basis";
  const hold = m.returns.holdYears;
  // Hold label from the model's own month count: "5-Yr Hold" for whole holds of
  // five years or more (Lathrop), "36-Mo Hold" below that (14555).
  const holdMo = m.returns.holdMonths ?? (hold == null ? null : Math.round(hold * 12));
  const holdLabelOf = (mo: number | null) => mo == null ? "Hold —" : mo >= 60 && mo % 12 === 0 ? `${mo / 12}-Yr Hold` : `${mo}-Mo Hold`;
  const holdLabel = holdLabelOf(holdMo);
  // Every printed number on the Executive Summary, Centerbridge and demand content
  // is checked against its source; any mismatch fails the build (see tieout.ts).
  const tie = new TieOut(m.trace);
  const holdTag = `${holdLabel}; ${pct(m.yields.exitCap, 2)} exit`;
  const missing = input.report?.missing ?? [];
  const loiDeposit = deal.loi.depositAmount ? Number(String(deal.loi.depositAmount).replace(/[$,\s]/g, "")) || null : null;
  const dd = ddBudget(input.form, loiDeposit);
  missing.push(...dd.problems.map((p) => "Pursuit / DD budget: " + p));
  const source = `Model: ${m.source.fileName}${m.source.modelDate ? ` (as of ${date(m.source.modelDate)})` : ""}`;
  const footer = `DRAFT for IC review · Built ${date(input.preparedOn.toISOString())}${m.source.modelDate ? ` · Model as of ${date(m.source.modelDate)}` : ""} · Sources in slide notes`;
  const slides: SlideBuilder[] = [];
  /** Built here, never replaced by a source-deck exhibit. */
  const generatedOnly = new Set<SlideBuilder>();
  // Agent drafts: bullets on the slide, every source and unconfirmed lead in the notes.
  const narrative = input.narrative;
  const drafted = (key: NarrativeKey) => (narrative?.sections[key].bullets.length ? narrative.sections[key] : null);
  const noteDraft = (s: SlideBuilder, key: NarrativeKey, title: string) => {
    const sec = narrative?.sections[key];
    if (!sec) return;
    s.notes.push(`${title} — agent draft (IC deck narrative, ${narrative!.runAt || "date unknown"}). Verify each point against its source before circulating.`);
    s.notes.push(...sec.sources.map((x) => "Source: " + x), ...sec.unverified.map((x) => "Unverified: " + x));
  };
  // Externally sourced credit claims carry their sources on the slide and a verify flag.
  const creditSourceLine = (s: SlideBuilder) => {
    const sec = drafted("tenantCredit");
    if (!sec) return;
    const hosts = [...new Set(sec.sources.map((x) => { try { return new URL(x.match(/https?:\/\/\S+/)?.[0] ?? "").hostname.replace(/^www\./, ""); } catch { return x.slice(0, 40); } }))].slice(0, 4);
    s.text([{ runs: [{ text: `Credit sources: ${hosts.join("; ") || "see notes"}. `, color: MUTED }, { text: "Verify against tenant financials before IC.", color: "B4541A", bold: true }] }], { x: 0.3, y: 6.88, w: 8.8, h: 0.24 }, { size: 7, autofit: false });
    missing.push("Tenant credit: drafted from public sources only; verify against tenant financials, guaranty and security deposit.");
  };
  // The Centerbridge slide is drawn when the deck reaches CENTERBRIDGE_SLIDE, so
  // that one constant sets its position (renderCenterbridge is hoisted below).
  let centerbridgeDrawn = false;
  const slide = (title?: string, role = "") => {
    if (!centerbridgeDrawn && role !== "centerbridge" && slides.length + 1 === CENTERBRIDGE_SLIDE) { centerbridgeDrawn = true; renderCenterbridge(); }
    const number = slides.length + 1;
    // Title band as on the exec summary master; the draft/build line goes in the
    // notes, since the master carries no footer.
    const s = new SlideBuilder(number, true);
    s.role = role;
    if (title) { s.title(title); s.pageNumber(); s.notes.push(footer); }
    slides.push(s);
    return s;
  };
  const mapOrPlaceholder = (s: SlideBuilder, key: keyof IcDeckInput["maps"], what: string, box: { x: number; y: number; w: number; h: number }) => {
    const pic = input.maps[key];
    if (pic) s.picture(pic, box); else s.placeholder(what, box);
  };

  // 1. Cover --------------------------------------------------------------
  {
    // Same geometry as the Golden Spike cover: a navy rule, two images side by
    // side down to the layout's band, then the title block and strategy tags.
    const s = slide();
    s.rect({ x: 0, y: 1.38, w: 10, h: 0.19 }, NAVY);
    // Team photos win over Google imagery: one wide photo, or a left/right pair.
    const ph = input.photos;
    if (ph?.cover) s.picture(ph.cover, { x: 0, y: 1.57, w: 10, h: 3.77 }, "cover");
    else {
      const left = ph?.coverLeft ?? input.maps.coverPhoto, right = ph?.coverRight ?? input.maps.coverAerial;
      if (left) s.picture(left, { x: 0, y: 1.57, w: 5.25, h: 3.77 }, "cover"); else s.placeholder("Cover photo of the property (drone or street view).", { x: 0, y: 1.57, w: 5.25, h: 3.77 });
      if (right) s.picture(right, { x: 5.25, y: 1.57, w: 4.75, h: 3.77 }, "cover"); else s.placeholder("Cover aerial with the parcel outlined.", { x: 5.25, y: 1.57, w: 4.75, h: 3.77 });
    }
    const walt = m.rentRoll.waltYears;
    // In-place rent at least 10% under the model's market rent reads as a mark-to-market play.
    const totals = m.rentRoll.totals;
    const belowMarket = totals?.sbrAnnual && totals.marketAnnual ? totals.marketAnnual / totals.sbrAnnual - 1 >= 0.1 : false;
    const strategy = deal.acquisitionType && /leaseback|slb/i.test(deal.acquisitionType) ? "Sale-Leaseback Opportunity" : belowMarket && occupied ? "Mark-to-Market Opportunity" : occupied !== null && occupied >= 0.999 ? "Occupied Opportunity" : occupied ? "Value-Add Opportunity" : leaseUp ? "Lease-Up Opportunity" : "Opportunity";
    const lease = deal.acquisitionType && /leaseback|slb/i.test(deal.acquisitionType) ? `${walt ? Math.round(walt) + "-Year " : ""}Sale-Leaseback` : walt ? `${walt.toFixed(1)}-Year WALT` : null;
    s.text([{ runs: [{ text: `${property}${m.property.acres ? ` (${m.property.acres.toFixed(2)} AC)` : ""}` }], spaceAfter: 0 }, { runs: [{ text: cityState, size: 24 }] }],
      { x: 0.21, y: 5.5, w: 6.5, h: 1.05 }, { size: 28, bold: true, color: NAVY });
    s.text(monthYear(input.preparedOn), { x: 0.21, y: 6.5, w: 4, h: 0.35 }, { size: 15, bold: true, color: "7F7F7F" });
    s.rect({ x: 6.79, y: 5.61, w: 2.67, h: 0.88 }, "FFFFFF", NAVY, "rect", 4.5);
    s.text([{ runs: [{ text: strategy, italic: true }], align: "ctr" }], { x: 6.79, y: 5.61, w: 2.67, h: 0.88 }, { size: 18, bold: true, color: "000000", anchor: "ctr" });
    if (lease) {
      s.rect({ x: 6.79, y: 6.58, w: 2.67, h: 0.8 }, "FFFFFF", NAVY, "rect", 4.5);
      s.text([{ runs: [{ text: lease, italic: true }], align: "ctr" }], { x: 6.79, y: 6.58, w: 2.67, h: 0.8 }, { size: 17, bold: true, color: "00B050", anchor: "ctr" });
    }
    s.notes.push("Draft for IC review. " + source, ph?.cover || ph?.coverLeft || ph?.coverRight
      ? "Cover photos are from the deal's Documents (IC Exhibit files); any Google imagery fills a side without one."
      : "Cover images are Google satellite imagery of the recorded pin; add Cover_Left / Cover_Right (or Cover_Single) to 09. Pictures, or upload them in the deck panel.");
  }

  // Property taxes: the model's Year 1 line vs. the latest researched bill.
  // A partial bill (e.g. county collector only) is a floor: a model below it is understated.
  const tax = input.taxes ?? null, modelTax = m.realEstateTaxes ?? null;
  const taxGap = tax && modelTax != null && tax.amount > 0 ? modelTax / tax.amount - 1 : null;
  const taxFlag = taxGap == null ? null
    : tax!.status === "partial" ? (taxGap < 0 ? `Model Year 1 taxes are ${pct(-taxGap, 0)} below a partial ${tax!.year} bill, so they are understated.` : null)
    : Math.abs(taxGap) > 0.1 ? `Model Year 1 taxes are ${pct(Math.abs(taxGap), 0)} ${taxGap < 0 ? "below" : "above"} the ${tax!.year} bill.` : null;
  const taxScope = !tax ? "" : tax.status === "complete" ? "all taxing authorities, reconciled" : `partial: ${(tax.caveats[0] ?? "coverage unverified").replace(/\.$/, "").replace(/^[\w-]+: /, "")}`;
  const taxPara = (): Para[] => tax
    ? [{ runs: [{ text: `Property taxes: ${modelTax != null ? `${usd(modelTax)} Year 1 in the model vs. ` : ""}${usd(tax.amount)} ${tax.year} bill (${taxScope}).` }, ...(taxFlag ? [{ text: " " + taxFlag, bold: true, color: "B4541A" }] : [])], bullet: true }]
    : modelTax != null ? [{ runs: [{ text: `Property taxes: ${usd(modelTax)} Year 1 in the model. ` }, ...OPEN("no researched tax bill yet; run research on the Property Taxes page").runs], bullet: true }] : [];

  // 2. Executive Summary --------------------------------------------------
  {
    const s = slide("Executive Summary", "summary");
    // Headline band and KPI badges as on the exec summary master: one italic
    // line, six navy-bordered badges (value / metric / basis), a navy rule.
    const leased = occupied == null ? "" : occupied >= 0.999 ? "100% Leased " : occupied > 0 ? `${pct(occupied, 0)} Leased ` : "Vacant ";
    const headline = `Opportunity to Acquire a${/^(8|11 |18)/.test(leased) ? "n" : ""} ${leased}IOS Site in the ${cityState || "Subject"} Market${tenants.length ? `, Leased to ${tenants.join(", ")}` : leaseUp ? `, Underwritten to Lease Up${leaseUp.from ? ` from ${monthYearIso(leaseUp.from)}` : ""}` : ""}`;
    s.text([{ runs: [{ text: headline, italic: true }], align: "ctr" }], { x: 0.2, y: 1.3, w: 9.6, h: 0.28 }, { size: 11, bold: true, color: "000000", anchor: "ctr" });
    const holdBasis = `(${holdTag})`;
    const coc = m.returns.avgCashOnCash?.levered ?? null;
    const mtmAllIn = m.yields.mtmCapAllIn ?? null;
    // The six Lathrop cards. Equity Multiple and Avg. Cash-on-Cash are the levered
    // (gross) column, as Lathrop's 2.47x ties to Assumptions!G7, not E7 or F7.
    const waltYrs = m.rentRoll.waltYears;
    const lastExpiry = m.rentRoll.rows.filter((r) => !/vacan/i.test(r.tenant) && r.expiration).map((r) => r.expiration!.slice(0, 4)).sort().pop() ?? null;
    const waltBasis = lastExpiry ? `(Lease exp. ${lastExpiry})` : waltYrs != null && m.dates.acquisition ? `(through ${Math.floor(Number(m.dates.acquisition.slice(0, 4)) + Number(m.dates.acquisition.slice(5, 7)) / 12 + waltYrs)})` : "(at closing)";
    const tiles: Array<[string, string, string]> = [
      [pct(m.returns.levered.irr), "GLIRR", holdBasis],
      [pct(m.returns.lp.irr), "Levered LP IRR", holdBasis],
      [pct(m.returns.unlevered.irr), "GUIRR", holdBasis],
      [mult(m.returns.levered.multiple), "Equity Multiple", holdBasis],
      [pct(coc, 2), "Avg. Cash-on-Cash", holdBasis],
      [waltYrs == null ? "—" : `${waltYrs.toFixed(1)} Yrs`, "WALT", waltYrs == null ? "(no in-place lease)" : waltBasis],
    ];
    if (coc == null) missing.push("Executive Summary: Avg. Cash-on-Cash not found in the model (levered CoC row).");
    {
      const ES = "Executive Summary";
      tie.cell(ES, "GLIRR card", tiles[0][0], "leveredIrr", (v) => pct(v));
      tie.cell(ES, "Levered LP IRR card", tiles[1][0], "lpIrr", (v) => pct(v));
      tie.cell(ES, "GUIRR card", tiles[2][0], "unleveredIrr", (v) => pct(v));
      tie.cell(ES, "Equity Multiple card", tiles[3][0], "leveredMultiple", (v) => mult(v));
      tie.cell(ES, "Avg. Cash-on-Cash card", tiles[4][0], "leveredCoc", (v) => pct(v, 2));
      tie.cell(ES, "WALT card", tiles[5][0], "waltYears", (v) => `${v.toFixed(1)} Yrs`);
      tie.cell(ES, "Hold period (card labels)", holdLabel, "holdMonths", (v) => holdLabelOf(Math.round(v)));
      tie.cell(ES, "Exit cap (card labels, narrative)", pct(m.yields.exitCap, 2), "exitCap", (v) => pct(v, 2));
      tie.cell(ES, "Purchase price (ES Summary capitalization)", usd(price), "purchasePrice", (v) => usd(v));
      tie.cell(ES, "All-in cost (ES Summary capitalization Total)", usd(m.totalCost.amount), "totalUses", (v) => usd(v));
      tie.cell(ES, "Yield on cost at exit", pct(m.yields.returnOnCostAtExit, 2), "stabilizedYoc", (v) => pct(v, 2));
      tie.cell(ES, "Going-in cap rate (Yields table)", pct(m.yields.goingIn, 2), "goingIn", (v) => pct(v, 2));
      if (mtmAllIn != null) tie.cell(ES, "MTM cap rate vs. all-in cost (Yields table)", pct(mtmAllIn, 2), "mtmAllIn", (v) => pct(v, 2));
    }
    tiles.forEach(([big, label, basis], i) => {
      const box = { x: 0.2 + i * 1.6, y: 1.62, w: 1.5, h: 0.78 };
      s.rect(box, "FFFFFF", NAVY, "rect", 2.25);
      s.text([
        { runs: [{ text: big, size: 15, italic: true }], align: "ctr", spaceAfter: 0 },
        { runs: [{ text: label, size: 9, italic: true }], align: "ctr", spaceAfter: 0 },
        { runs: [{ text: basis, size: 6.5, italic: true }], align: "ctr" },
      ], box, { anchor: "ctr", bold: true, color: "000000", compact: true });
    });
    s.rect({ x: 0.2, y: 2.47, w: 9.6, h: 0.035 }, NAVY);
    const fees = m.totalCost.amount !== null && price !== null ? m.totalCost.amount - price : null;
    const status = deal.contractPrice ? `Under contract at ${usd(deal.contractPrice)}` : deal.lastOffer ? `Offer of ${usd(deal.lastOffer.price)} submitted ${date(deal.lastOffer.date)}` : `Stage: ${deal.stageLabel}`;
    const terms = [deal.loi.depositAmount && `deposit of ${/^\$/.test(deal.loi.depositAmount) ? deal.loi.depositAmount : "$" + deal.loi.depositAmount}`, deal.loi.ddDays && `${deal.loi.ddDays} days due diligence`, deal.loi.closingDays && `${deal.loi.closingDays} days to close`].filter(Boolean).join("; ");
    const head = (t: string): Para => ({ runs: [{ text: t, bold: true, color: NAVY, size: 10 }], spaceAfter: 1 });
    const body = (t: string): Para => ({ runs: [{ text: t, size: 9 }], bullet: true, spaceAfter: 2 });
    const tenantLine = tenants.length ? `leased to ${tenants.join(", ").replace(/\.$/, "")}` : leaseUp ? `vacant at closing; the model underwrites a spec lease${leaseUp.from ? ` from ${monthYearIso(leaseUp.from)}` : ""}` : "currently vacant";
    // Business plan and exit, written from the model as the master's overview does.
    const leaseValue = (label: string) => m.leasing.find((l) => l.label === label)?.value ?? null;
    const rr = m.rentRoll.totals;
    const markToMarket = rr?.sbrAnnual && rr.marketAnnual ? rr.marketAnnual / rr.sbrAnnual - 1 : null;
    const releasing = [leaseValue("Term Length") && `${leaseValue("Term Length")} term`, leaseValue("Renewal Probability") && `${leaseValue("Renewal Probability")} renewal probability`,
      leaseValue("Tenant Improvements (New)") && `TIs of ${leaseValue("Tenant Improvements (New)")} (new)${leaseValue("Tenant Improvements (Renew)") ? ` / ${leaseValue("Tenant Improvements (Renew)")} (renewal)` : ""}`].filter(Boolean).join(", ");
    const exitBasis = (() => {
      const p = m.exit?.salesProceeds, q = m.exit?.psf;
      if (!p || !q) return "";
      const near = (area: number | null) => area != null && Math.abs(p / area - q) / q < 0.02;
      return near(m.property.buildingSf) ? `${usd(q, 2)}/SF building` : near(m.property.siteSf) ? `${usd(q, 2)}/SF land` : "";
    })();
    const capex = m.capitalization.find(c => /capex|capital improvements/i.test(c.label))?.amount;
    const AMBER = "B4541A";
    const amberBody = (t: string, rest = ""): Para => ({ runs: [{ text: t, size: 9, bold: true, color: AMBER }, ...(rest ? [{ text: rest, size: 9 }] : [])], bullet: true, spaceAfter: 2 });

    // (1) Centerbridge: the result line and every failing test with its variance,
    // straight from centerbridge.ts (same evaluation as the Centerbridge slide).
    const cb = evaluateCenterbridge(resolveCenterbridgeInputs(input.centerbridge, m));
    const cbMiss = (t: (typeof cb.tests)[number]) => t.status === "not-eligible"
      ? `${t.label} not eligible (single-user WALT ≤ 18 mo)`
      : `${t.label} ${pct(t.deal, 2)} vs. ${t.target != null ? pct(t.target, 2) : t.targetText} (${fmtBps(t.varianceBps)})`;
    const cbPara: Para = cb.banner.tone === "pass"
      ? { runs: [{ text: "Meets all Centerbridge criteria", size: 9, bold: true, color: "1E7B4A" }, { text: `: ${cb.tests.map((t) => `${t.label} ${pct(t.deal, 2)} (${fmtBps(t.varianceBps)})`).join("; ")}.`, size: 9 }], bullet: true, spaceAfter: 2 }
      : { runs: [{ text: cb.banner.text, size: 9, bold: true, color: cb.banner.tone === "fail" ? "B42318" : AMBER },
          { text: `${cb.misses.length ? ": " + cb.misses.map(cbMiss).join("; ") : ""}${cb.needsInput.length ? `${cb.misses.length ? "; " : ": "}awaiting ${cb.needsInput.map((t) => t.label).join(", ")}` : ""}. See slide ${CENTERBRIDGE_SLIDE}.`, size: 9 }], bullet: true, spaceAfter: 2 };
    if (cb.needsInput.length) missing.push(`Centerbridge test: ${cb.needsInput.map((t) => `${t.label} needs ${t.missing.join(", ")}`).join("; ")}.`);

    // (2) Zoning: always present; confirmed only from the deal form with a source.
    const zn = zoningState(input.form?.zoning);
    const zoningPara: Para = zn.confirmed
      ? body(`Confirmed: ${[zn.district, zn.text].filter(Boolean).join(" — ")} (Source: ${zn.source}).`)
      : amberBody("Zoning not yet confirmed", zn.district || zn.text ? ` (entered, unconfirmed: ${[zn.district, zn.text].filter(Boolean).join(" — ")}).` : ".");
    if (!zn.confirmed) missing.push(`Zoning: ${zn.why}. Enter district, permitted use and source on the IC Deck page.`);

    // (3) Tenant demand: the market canvas inventory (same dataset as the canvas slides).
    const cvs = input.site?.canvas;
    const demandPara: Para = cvs ? (() => {
      const user = cvs.ownerType.find((r) => r.label === "User");
      const inst = cvs.ownerType.find((r) => r.label === "Institutional Owner");
      const uses = [...cvs.tenantUse].filter((r) => r.label !== "Other").sort((x, y) => y.share - x.share).slice(0, 3).map((r) => `${r.label} ${pct(r.share, 0)}`).join(", ");
      return body(`${n0(cvs.total.count)} IOS sites / ${n0(cvs.total.acres)} gross AC within ${cvs.radiusMiles} mi, ${pct(cvs.total.vacancy, 1)} vacant by acreage; ${user ? `${pct(user.share, 0)} user-owned` : ""}${user && inst ? `, ${pct(inst.share, 0)} institutional` : ""}${uses ? `; top uses ${uses}` : ""} (Dalfen IOS inventory, updated ${cvs.source.updated}).`);
    })() : OPEN("tenant demand: market canvas inventory not loaded for this site");
    if (!cvs) missing.push("Tenant Demand / Market Canvas: no IOS inventory around the site (canvas did not load).");
    else {
      const TD = "Executive Summary · Tenant Demand";
      const sum = (rows: CanvasRow[], k: "count" | "acres" | "share") => rows.reduce((a, r) => a + r[k], 0);
      const src = `Market canvas (${cvs.source.title}, ${cvs.source.updated})`;
      tie.field(TD, "IOS sites", n0(cvs.total.count), `${src}: sum of owner-type rows`, n0(sum(cvs.ownerType, "count")));
      tie.field(TD, "IOS sites (tenant-use rows)", n0(cvs.total.count), `${src}: sum of tenant-use rows`, n0(sum(cvs.tenantUse, "count")));
      tie.field(TD, "Gross acres", n0(cvs.total.acres), `${src}: sum of owner-type rows`, n0(sum(cvs.ownerType, "acres")));
      tie.field(TD, "Owner shares", "100%", `${src}: owner-type shares`, pct(sum(cvs.ownerType, "share"), 0));
      if (cvs.total.occupiedAcres != null && cvs.total.acres) tie.field(TD, "Vacancy by acreage", pct(cvs.total.vacancy, 1), `${src}: 1 − occupied AC / gross AC`, pct(1 - cvs.total.occupiedAcres / cvs.total.acres, 1));
    }

    const loc = drafted("locationHighlights");
    s.text([
      head("Centerbridge Returns"), cbPara,
      head("Zoning"), zoningPara,
      head("Tenant Demand"), demandPara,
      head("Site Overview"),
      body(`${occupied === 0 ? "Vacant" : `${pct(occupied, 0)} leased`} IOS site on ${m.property.acres?.toFixed(2) ?? "—"} AC with a ${sf(m.property.buildingSf)} building (${pct(m.property.coverage, 1)} coverage), ${tenantLine}.`),
      body(`${usd(price)} purchase price (${usd(pricePsf, 2)}/SF ${denominator}); ${usd(m.totalCost.amount)} all-in (${usd(m.totalCost.psf, 2)}/SF ${denominator}).`),
      head("Deal Status"),
      body(status + (terms ? `; ${terms}.` : ".")),
      head("Underwriting Assumptions"),
      body(`${holdMo ?? "—"}-month hold (${monthYearIso(m.dates.acquisition)} to ${monthYearIso(m.dates.sale)}); ${pct(m.yields.exitCap, 2)} exit cap on a ${pct(m.yields.returnOnCostAtExit, 2)} yield on cost${m.exit?.salesProceeds ? `; ${usd(m.exit.salesProceeds)} gross sale${exitBasis ? ` (${exitBasis})` : ""}` : ""}.`),
      body(`${waltYrs != null ? `${waltYrs.toFixed(1)}-yr WALT; ` : ""}${markToMarket != null && rr ? `in-place ${usd(rr.sbrAnnual)}/yr vs. ${usd(rr.marketAnnual)}/yr market (${markToMarket >= 0 ? "+" : ""}${pct(markToMarket, 0)})` : "market rent requires confirmation"}${releasing ? `; re-leasing ${releasing}` : ""}${capex ? `; ${usd(capex)} capex` : ""}.`),
      body(`Debt: ${pct(m.debt.ltc, 0)} LTC (${usd(m.debt.loan)}), ${pct(m.debt.index, 2)} + ${pct(m.debt.spread, 2)}, ${m.debt.interestOnlyMonths ?? "—"} mo. IO; ${usd(fees)} of costs capitalized.`),
      ...(taxFlag ? taxPara() : []),
      loc ? { runs: [{ text: "Location Highlights", bold: true, color: NAVY, size: 10 }, DRAFT_TAG], spaceAfter: 1 } : head("Location Highlights"),
      ...(loc ? loc.bullets.slice(0, 1).map(body) : [OPEN("highway access, submarket, nearby demand drivers")]),
    ], { x: 0.2, y: 2.56, w: 5.45, h: 4.4 }, { size: 8.5 });
    // Right-hand side: the model's own Overview range as Excel draws it (the
    // master's layout), else tables sharing the space; rows shrink for long capitalizations.
    const overview = input.snips?.snip_overview;
    if (overview) s.picture(overview, { x: 5.85, y: 2.56, w: 3.95, h: 4.6 });
    else {
    const right = 5.8, w = 3.98;
    const yieldRows = [["Going-in", pct(m.yields.goingIn, 2)],
      ...(m.yields.mtmCap != null ? [["MTM Cap Rate", pct(m.yields.mtmCap, 2)]] : []),
      ...(mtmAllIn != null ? [["MTM Cap Rate vs. All-in Cost", pct(mtmAllIn, 2)]] : []),
      ["Return on Cost at Exit", pct(m.yields.returnOnCostAtExit, 2)], ["Exit Cap", pct(m.yields.exitCap, 2)]];
    const rowCount = 8 + (m.capitalization.length + 2) + (yieldRows.length + 1);
    const rh = Math.min(0.21, (6.9 - 2.56 - 0.16) / rowCount);
    const size = Math.min(8, rh * 42);
    const siteBottom = s.table(["Site", ""], [
      ["Address", property], ["City, State", cityState], ["Tenant", tenants.join(", ") || (leaseUp ? "Vacant (spec lease-up)" : "Vacant")],
      ["Site AC", m.property.acres?.toFixed(2) ?? "—"], ["Site SF", n0(m.property.siteSf)], ["Building SF", n0(m.property.buildingSf)], ["Coverage %", pct(m.property.coverage, 2)],
    ], { x: right, y: 2.56, w, h: rh * 8 }, { size, widths: [1.1, 1.9], align: ["l", "r"], rowHeight: rh });
    const capBottom = s.table(["Capitalization", "$ Amount", `$/SF ${denominator}`], [
      ...m.capitalization.map((c) => [c.label, usd(c.amount), usd(c.psf, 2)]),
      ["Total", usd(m.totalCost.amount), usd(m.totalCost.psf, 2)],
    ], { x: right, y: siteBottom + 0.08, w, h: rh * (m.capitalization.length + 2) }, { size, widths: [1.7, 1, 0.8], align: ["l", "r", "r"], emphasis: [m.capitalization.length], rowHeight: rh });
    s.table(["Yields", "% Cap Rate"], yieldRows, { x: right, y: capBottom + 0.08, w, h: rh * (yieldRows.length + 1) }, { size, widths: [2.2, 1], align: ["l", "r"], rowHeight: rh });
    }
    s.notes.push(source + ": ES Summary, Pro Forma returns block and debt terms.", `Hopper deal record: stage ${deal.stageLabel}; LOI terms as last saved.`);
    noteDraft(s, "locationHighlights", "Location Highlights");
    if (narrative?.sections.zoning.bullets.length) { s.notes.push("Zoning research leads (NOT on the slide; zoning prints only from the deal form with a source):", ...narrative.sections.zoning.bullets.map((b) => "• " + b)); noteDraft(s, "zoning", "Zoning leads"); }
    if (zn.confirmed) s.notes.push(`Zoning: deal form (IC Deck page), confirmed; source ${zn.source}.`);
    s.notes.push(`Centerbridge line: centerbridge.ts evaluation, same as slide ${CENTERBRIDGE_SLIDE}.`, cvs ? `Tenant Demand: Dalfen IOS inventory (ArcGIS ${cvs.source.title}, updated ${cvs.source.updated}), ${cvs.radiusMiles}-mile radius; same dataset as the Market Canvas slides.` : "Tenant Demand: no canvas data.");
    if (m.warnings.length) s.notes.push("MODEL CHECKS — resolve before circulating:", ...m.warnings.map((x) => "• " + x));
  }

  // 3-5. Location and aerials --------------------------------------------
  {
    const s = slide("Location Overview", "location");
    mapOrPlaceholder(s, "location", "Location map of the subject in its metro.", { x: 0.3, y: 1.42, w: 9.4, h: 5.45 });
    const s4 = slide("Aerial Overview", "aerial");
    mapOrPlaceholder(s4, "aerial", "Aerial of the subject with highway access annotated.", { x: 0.3, y: 1.42, w: 9.4, h: 5.0 });
    const hw = input.site?.highway;
    s4.text([hw ? { runs: [{ text: hw.caption, bold: true, color: NAVY }, { text: "  Source: Census TIGERweb; Google Routes drive time, no traffic. ", color: MUTED, size: 7.5 }, { text: "Verify", color: "B4541A", bold: true, size: 7.5 }] } : OPEN("annotate nearest highway / interchange and drive time")], { x: 0.3, y: 6.47, w: 9.4, h: 0.45 }, { size: 10 });
    if (hw) s4.notes.push(hw.source, "Map: H = closest point of the highway (white route); R = nearest on-ramp (yellow route).");
    const s5 = slide("Aerial Snapshot", "aerialClose");
    mapOrPlaceholder(s5, "aerialClose", "Close aerial of the site with the yard outlined.", { x: 0.3, y: 1.42, w: 9.4, h: 5.0 });
    const pc = input.site?.parcel;
    const parcelLine: Para | null = !pc ? null : pc.matchesDeal === false
      ? { runs: [{ text: `Parcel outline: ${pc.acres.toFixed(2)} AC (${pc.parcelCount} parcel${pc.parcelCount === 1 ? "" : "s"} of ${pc.owner ?? "the owner of record"}) vs ${pc.dealAcres?.toFixed(2)} AC underwritten — confirm the site boundary.`, bold: true, color: "B4541A" }] }
      : { runs: [{ text: `Parcel outline: ${pc.acres.toFixed(2)} AC${pc.parcelCount > 1 ? ` across ${pc.parcelCount} parcels` : ""}${pc.matchesDeal ? `, matching the ${pc.dealAcres?.toFixed(2)} AC underwritten` : ""}.`, bold: true, color: NAVY }] };
    s5.text([...(parcelLine ? [parcelLine] : [OPEN("outline the parcel")]), OPEN("usable outdoor-storage acreage")], { x: 0.3, y: 6.42, w: 9.4, h: 0.55 }, { size: 9 });
    if (pc) s5.notes.push(`Parcel boundary: ${pc.source}; owner of record ${pc.owner ?? "unknown"}. Touching parcels with the same owner are included. Acreage computed from the boundary.`);
  }

  // 6. Property snapshots ------------------------------------------------
  {
    const s = slide("Property Snapshots", "snapshots");
    const site = input.photos?.site ?? [];
    [[0.3, 1.45], [5.05, 1.45], [0.3, 4.2], [5.05, 4.2]].forEach(([x, y], i) => {
      const box = { x, y, w: 4.65, h: 2.6 };
      if (site[i]) s.picture(site[i], box, "cover");
      else s.placeholder(i === 0 ? "Site photos (building, yard, loading, cranes/power)." : "Site photo.", box);
    });
  }

  // 7. Tenant overview ---------------------------------------------------
  {
    const s = slide("Tenant Overview", "tenant");
    const t = drafted("tenant"), credit = drafted("tenantCredit");
    // With a logo the narrative moves right of it; with tenant photos they take
    // the bottom of the slide and the lease table is left to the rent roll (slide 9).
    const logo = input.photos?.tenantLogo, shots = (input.photos?.tenant ?? []).slice(0, 2);
    if (logo) s.picture(logo, { x: 0.3, y: 1.5, w: 2.3, h: 1.3 });
    const textX = logo ? 2.85 : 0.3, textW = logo ? 6.85 : 9.4;
    if (shots.length) {
      s.text([
        ...(t ? [{ runs: [{ text: tenants.join(", ") || "Tenant", bold: true, color: NAVY }, DRAFT_TAG] } as Para, ...t.bullets.slice(0, credit ? 3 : 5).map((b): Para => ({ runs: [{ text: b }], bullet: true }))]
          : [OPEN(`${tenants.join(", ") || "tenant"}: business, history, ownership, end markets and use of the site`)]),
        ...(credit ? [{ runs: [{ text: "Credit — public information only; verify with tenant financials", bold: true, color: NAVY }, DRAFT_TAG], spaceAfter: 1 } as Para, ...credit.bullets.slice(0, 2).map((b): Para => ({ runs: [{ text: b }], bullet: true }))] : []),
        OPEN("tenant financials reviewed, guaranty and security deposit — do not assert creditworthiness without them"),
      ], { x: textX, y: 1.45, w: textW, h: 3.15 }, { size: t ? 8.5 : 11 });
      const w = shots.length === 1 ? 6 : 4.6;
      shots.forEach((pic, i) => s.picture(pic, { x: shots.length === 1 ? 2 : 0.3 + i * 4.8, y: 4.7, w, h: 2.15 }));
      s.notes.push("Lease terms are on the Market Leasing Assumptions rent roll (slide 9).");
      noteDraft(s, "tenant", "Tenant Overview");
      noteDraft(s, "tenantCredit", "Tenant Credit (public information)");
      creditSourceLine(s);
    } else {
    s.text([
      ...(t ? [{ runs: [{ text: tenants.join(", ") || "Tenant", bold: true, color: NAVY }, DRAFT_TAG] } as Para, ...t.bullets.slice(0, credit ? 4 : 5).map((b): Para => ({ runs: [{ text: b }], bullet: true }))]
        : [OPEN(`${tenants.join(", ") || "tenant"}: business, history, ownership, end markets and use of the site`)]),
      ...(credit ? [{ runs: [{ text: "Credit — public information only; verify with tenant financials", bold: true, color: NAVY }, DRAFT_TAG], spaceAfter: 1 } as Para, ...credit.bullets.slice(0, 3).map((b): Para => ({ runs: [{ text: b }], bullet: true }))] : []),
      OPEN("tenant financials reviewed, guaranty and security deposit — do not assert creditworthiness without them"),
    ], { x: textX, y: 1.45, w: textW, h: t ? (credit ? 3.5 : 3.3) : 1.5 }, { size: t ? (credit ? 9 : 10) : 11 });
    s.table(["Tenant", "SF", "Lease Start", "Expiration", "Remaining (mo.)", "Rent / Yr.", "$ / SF / Yr.", "$ / SF / Mo."],
      m.rentRoll.rows.map((r) => [r.tenant, n0(r.sf), date(r.start), date(r.expiration), n0(r.remainingMonths), usd(r.sbrAnnual), r.sbrAnnual && r.sf ? usd(r.sbrAnnual / r.sf, 2) : "—", r.sbrPsfMonthly == null ? "—" : usd(r.sbrPsfMonthly, 2)]),
      { x: 0.3, y: t ? (credit ? 5.05 : 4.1) : 3.1, w: 9.4, h: 1.2 }, { size: 9, widths: [2.2, 0.9, 1, 1, 1, 1.1, 1, 1], align: ["l", "r", "r", "r", "r", "r", "r", "r"] });
    s.notes.push(source + ": Rent Roll.");
    noteDraft(s, "tenant", "Tenant Overview");
    noteDraft(s, "tenantCredit", "Tenant Credit (public information)");
    creditSourceLine(s);
    }
  }

  // 8. Model — base case -------------------------------------------------
  // The Excel picture of snip_model (exactly the master's slide) when the helper
  // has exported it for this UW version; else the exhibit or tables redrawn.
  if (input.snips?.snip_model) {
    const s = slide("Model – Base Case", "model");
    s.picture(input.snips.snip_model, { x: 0.3, y: 1.3, w: 9.4, h: 6.1 });
    if (modelTax != null) s.notes.push("Model Year 1 real estate taxes: " + usd(modelTax) + ".");
    if (tax) s.notes.push("Latest researched tax bill: " + usd(tax.amount) + " (" + tax.year + "). " + tax.coverage, ...tax.caveats);
    if (taxFlag) s.notes.push(taxFlag);
  } else if (m.modelExhibit) {
    const s = slide("Model – Base Case", "model");
    renderAssumptionsExhibit(s, m.modelExhibit);
    s.notes.push(source + ": Assumptions worksheet, workbook-defined snip_model range.");
    if (modelTax != null) s.notes.push("Model Year 1 real estate taxes: " + usd(modelTax) + ".");
    if (tax) s.notes.push("Latest researched tax bill: " + usd(tax.amount) + " (" + tax.year + "). " + tax.coverage, ...tax.caveats);
    if (taxFlag) s.notes.push(taxFlag);
  } else {
    const s = slide("Model – Base Case", "model");
    const returnsBottom = s.table(["Returns", "Levered LP", "Unlevered", "Levered"], [
      ["IRR", pct(m.returns.lp.irr), pct(m.returns.unlevered.irr), pct(m.returns.levered.irr)],
      ["Equity multiple", mult(m.returns.lp.multiple), mult(m.returns.unlevered.multiple), mult(m.returns.levered.multiple)],
    ], { x: 1.12, y: 1.28, w: 3.4, h: 0.69 }, { size: 7.5, widths: [1.5, 1, 1, 1], align: ["l", "r", "r", "r"], rowHeight: 0.23 });
    const leftBottom = s.table(["Capitalization", "$ Amount", `$/SF ${denominator}`], [
      ...m.capitalization.map((c) => [c.label, usd(c.amount), usd(c.psf, 2)]),
      ["Total Uses", usd(m.totalCost.amount), usd(m.totalCost.psf, 2)],
      ["Loan", usd(m.debt.loan), m.debt.loan && m.property.buildingSf ? usd(m.debt.loan / m.property.buildingSf, 2) : "—"],
      ["Equity", usd(m.debt.equity), m.debt.equity && m.property.buildingSf ? usd(m.debt.equity / m.property.buildingSf, 2) : "—"],
    ], { x: 1.12, y: returnsBottom + 0.14, w: 3.4, h: 2.2 }, { size: 7.5, widths: [2, 1.2, 1], align: ["l", "r", "r"], emphasis: [m.capitalization.length], rowHeight: Math.min(0.23, 2.2 / (m.capitalization.length + 4)) });
    const dispositionBottom = s.table(["Disposition", "Base Case"], [
      ["Acquisition date", date(m.dates.acquisition)], ["Sale date", date(m.dates.sale)], ["Hold", `${hold ?? "—"} years`],
      ["Exit cap", pct(m.yields.exitCap, 2)],
    ], { x: 1.12, y: leftBottom + 0.14, w: 3.4, h: 1.15 }, { size: 7.5, widths: [2.4, 1.8], align: ["l", "r"], rowHeight: 0.23 });
    const metricsBottom = s.table(["Summary Metrics", "Base Case"], [
      ["Going-in cap", pct(m.yields.goingIn, 2)], ["Return on cost at exit", pct(m.yields.returnOnCostAtExit, 2)], ["Profit", usd(m.returns.profit)],
    ], { x: 4.62, y: 1.28, w: 3.92, h: 0.92 }, { size: 7.5, widths: [2.4, 1.8], align: ["l", "r"], rowHeight: 0.23 });
    const leasingBottom = s.table(["Leasing Assumptions", "Base Case"], m.leasing.map(l => [l.label, l.value]),
      { x: 4.62, y: metricsBottom + 0.14, w: 3.92, h: 2.8 }, { size: 7.5, widths: [2.4, 1.8], align: ["l", "r"], rowHeight: 0.2 });
    s.table(["Financing", "Terms"], [
      ["Loan to purchase price", pct(m.debt.ltpp, 2)], ["Loan to cost", pct(m.debt.ltc, 2)],
      ["Rate", `${pct(m.debt.index, 2)} index + ${pct(m.debt.spread, 2)}`],
      ["Interest-only / amortization", `${m.debt.interestOnlyMonths ?? "—"} / ${m.debt.amortizationMonths ?? "—"} months`],
    ], { x: 4.62, y: leasingBottom + 0.14, w: 3.92, h: 1.15 }, { size: 7.5, widths: [2.4, 1.8], align: ["l", "r"], rowHeight: 0.23 });
    s.notes.push(source + ": ES Summary and Pro Forma (returns, sources and debt).");
    if (tax || modelTax != null) {
      // Property taxes: model vs. the latest researched bill, with exactly what the bill covers.
      const y = dispositionBottom + 0.14;
      const rows = [
        ["Model, Year 1 real estate taxes", modelTax != null ? usd(modelTax) : "—"],
        [tax ? `${tax.year} bill${tax.status === "partial" ? " (partial)" : ""}` : "Latest bill", tax ? usd(tax.amount) : "Not researched"],
        ...(tax && modelTax != null ? [["Model vs. bill", `${modelTax - tax.amount < 0 ? "(" : ""}${usd(Math.abs(modelTax - tax.amount))}${modelTax - tax.amount < 0 ? ")" : ""} (${pct(taxGap, 0)})`]] : []),
      ];
      // Compact rows when the tables above leave little room before the footer (6.9").
      const rh = y + 0.26 * (rows.length + 1) <= 6.9 ? 0.26 : Math.max(0.17, (6.9 - y) / (rows.length + 1));
      const taxBottom = s.table(["Other Assumptions · Property Taxes", "$ / year"], rows, { x: 1.12, y, w: 3.4, h: rh * (rows.length + 1) }, { size: 7.5, widths: [3, 1.1], align: ["l", "r"], rowHeight: rh });
      const lines: Para[] = tax
        ? [{ runs: [{ text: tax.coverage, color: MUTED }] }, ...tax.caveats.slice(0, 3).map((c): Para => ({ runs: [{ text: c, color: "B4541A" }] })), ...(taxFlag ? [{ runs: [{ text: taxFlag, bold: true, color: "B4541A" }] } as Para] : [])]
        : [OPEN("run research on the Property Taxes page or attach the latest bill")];
      s.text(lines, { x: 1.12, y: taxBottom + 0.04, w: 3.4, h: Math.max(0.18, 6.98 - taxBottom - 0.04) }, { size: 7 });
      if (tax) s.notes.push(`Property taxes: Hopper Property Taxes workspace, accounts ${tax.accounts.join(", ")}; history ${tax.history.map((h) => `${h.year} ${h.amount == null ? "incomplete" : usd(h.amount)}`).join(", ")}.`);
    }
  }

  // 9. Market leasing assumptions ---------------------------------------
  {
    const s = slide("Market Leasing Assumptions – Base Case", "mla");
    const rowHeight = Math.min(0.24, 3.94 / (2 * m.rentRoll.rows.length + 4));
    const rentTop = 2.35;
    s.text("RENT ROLL", { x: 0.31, y: 1.76, w: 9.37, h: 0.18 }, { size: 7, bold: true, fill: "14213D", color: "FFFFFF" });
    s.table(["Tenant", "Suite / Bldg.", "SF", "% of SF", "Lease Start", "Lease Expiration", "Remaining Term (mo.)", "MLA Name", "Renewal %", "Downtime", "DT Actual"],
      [...m.rentRoll.rows.map((r) => [r.tenant, r.suite ?? "—", n0(r.sf), pct(r.pctSf, 1), date(r.start), date(r.expiration), n0(r.remainingMonths), r.mla ?? "—", pct(r.renewalPct, 0), n0(r.downtimeMonths), n0(r.downtimeActualMonths ?? null)]),
        ["Total", "", n0(m.rentRoll.totalSf), pct(m.rentRoll.totals?.pctSf ?? null, 1), "", "", m.rentRoll.waltYears == null ? "" : `${m.rentRoll.waltYears.toFixed(2)} yr WALT`, "", "", "", ""]],
      { x: 0.3, y: rentTop, w: 9.4, h: 1.0 }, { size: 7, widths: [2.05, 0.8, 0.7, 0.7, 0.8, 0.86, 1.12, 1.13, 0.7, 0.7, 0.65], align: ["l", "l", "r", "r", "r", "r", "r", "l", "r", "r", "r"], emphasis: [m.rentRoll.rows.length], rowHeight });
    const y2 = Math.max(4.2, rentTop + rowHeight * (m.rentRoll.rows.length + 2) + 0.12);
    s.text("RENT ROLL", { x: 0.31, y: y2, w: 9.37, h: 0.18 }, { size: 7, bold: true, fill: "14213D", color: "FFFFFF" });
    const rentWidths = [1.6, 0.75, 1, 0.62, 1, 0.62, 0.52, 1, 0.62, 0.9, 0.62, 0.9, 0.62, 0.9, 0.62];
    const totalWidth = rentWidths.reduce((sum, width) => sum + width, 0);
    let groupX = 0.3 + 9.4 * (rentWidths[0] + rentWidths[1]) / totalWidth;
    const groups = [
      ["Scheduled Base Rent at Closing", 2, 4], ["Market Rent at Closing", 4, 6],
      ["SBR at New Lease Start", 7, 9], ["Leasing Costs During Hold Period", 9, 15],
    ] as const;
    for (const [label, start, end] of groups) {
      if (start === 7) groupX += 9.4 * rentWidths[6] / totalWidth;
      const width = 9.4 * rentWidths.slice(start, end).reduce((sum, value) => sum + value, 0) / totalWidth;
      s.text(label, { x: groupX, y: y2 + 0.2, w: width, h: 0.24 }, { size: 6.5, align: "ctr", anchor: "ctr" });
      s.rect({ x: groupX + 0.025, y: y2 + 0.44, w: width - 0.05, h: 0.006 }, "737373");
      groupX += width;
    }
    s.table(["Tenant", "Suite / Bldg.", "$ Rent / Yr.", "$ PSF", "$ Rent / Yr.", "$ PSF", "Check", "$ Rent / Yr.", "$ PSF", "$ TI", "$ PSF", "$ LC", "$ PSF", "$ Total", "$ PSF"],
      [...m.rentRoll.rows, ...(m.rentRoll.totals ? [m.rentRoll.totals] : [])].map((r) => {
        const perSf = (v: number) => { const t = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); return v < 0 ? `(${t})` : t; };
        const pair = (amount: number | null | undefined) => [n0(amount ?? null), amount != null && r.sf ? perSf(amount / r.sf) : "—"];
        return [r.tenant, r.suite ?? "", ...pair(r.sbrAnnual), ...pair(r.marketAnnual), r.rentCheck == null ? "" : r.rentCheck.toFixed(2), ...pair(r.newLeaseAnnual),
          ...pair(r.leasingCosts?.ti), ...pair(r.leasingCosts?.lc), ...pair(r.leasingCosts?.total)];
      }),
      { x: 0.3, y: y2 + 0.46, w: 9.4, h: 0.8 }, { size: 6.5, widths: rentWidths, align: ["l", "l", ...Array<"r">(13).fill("r")], emphasis: m.rentRoll.totals ? [m.rentRoll.rows.length] : [], rowHeight });
    s.notes.push("Rent is annual. TI, leasing commissions and total leasing cost cover the hold period; each per-SF figure uses the tenant SF from the rent roll.");
    s.notes.push(source + ": Rent Roll and Market Leasing Summary. Rent PSF is per building SF; the model's MLA is quoted per month.");
  }

  // 10. Cash flow --------------------------------------------------------
  {
    const s = slide("Cash Flow – Base Case", "cashflow");
    if (input.snips?.snip_cashflow) {
      s.picture(input.snips.snip_cashflow, { x: 0.3, y: 1.3, w: 9.4, h: 6.1 });
    } else {
    const dates = m.cashFlow.yearEnds?.some(Boolean) ? [["Period End", ...m.cashFlow.yearEnds.map(d => date(d))]] : [];
    const rows = [...dates, ...m.cashFlow.rows.map((r) => [r.label, ...r.values.map((v) => {
      if (v === null || (v === 0 && r.format !== "pct")) return r.section ? "" : "—";
      if (r.format === "psf") return `${usd(v)} PSF`;
      return r.format === "pct" ? pct(v, 2) : n0(v);
    })])];
    const rh = Math.min(0.235, 5.62 / (rows.length + 1));
    const width = Math.min(9.4, Math.max(6.22, 2.1 + 0.68 * m.cashFlow.years.length));
    s.table(["ANNUAL CASH FLOW ($)", ...m.cashFlow.years], rows, { x: (10 - width) / 2, y: 1.28, w: width, h: 5.62 },
      { size: Math.min(8, rh * 59), compact: rows.length > 25, widths: [2.6, ...m.cashFlow.years.map(() => 1)], align: ["l", ...m.cashFlow.years.map(() => "r" as const)], emphasis: m.cashFlow.rows.flatMap((r, i) => (r.emphasis ? [i + dates.length] : [])), sections: m.cashFlow.rows.flatMap((r, i) => r.section ? [i + dates.length] : []), rowHeight: rh });
    s.notes.push(source + ": Memo Pro Forma (annual). Figures as last calculated in Excel.");
    }
  }

  // 11. Sensitivities ----------------------------------------------------
  const sens = input.snips ?? {};
  // Price × exit cap tables recalculated in Excel at the base hold and the other of 60 / 36
  // months (scenarios.ts): current even when the saved workbook's data tables are stale, so
  // they replace both the cached grids and the pictures of them.
  const pg = input.scenarios?.priceGrids ?? null;
  const sm: typeof m = pg ? {
    ...m,
    warnings: m.warnings.filter((w) => !(/sensitivity|data tables/i.test(w) && !/uses the price/i.test(w))),
    sensitivities: { ...m.sensitivities, deal: pg.base.deal, lp: pg.base.lp, alternate: pg.alternate ? { months: pg.alternate.months, source: "Excel recalculation", deal: pg.alternate.deal, lp: pg.alternate.lp } : undefined },
  } : m;
  if (!pg && sens.snip_sensitivity_1 && sens.snip_sensitivity_2) {
    // The master's layout: three rows of paired Excel pictures (deal | LP).
    const s = slide("Sensitivity Analysis – Base Case", "sensitivity");
    const baseMonths = m.returns.holdMonths ?? (hold == null ? null : Math.round(hold * 12));
    const altMonths = baseMonths === 60 ? 36 : baseMonths === 36 ? 60 : null;
    const years = (mo: number | null) => (mo == null ? "Model Hold" : mo % 12 === 0 ? `${mo / 12}-Year Hold` : `${mo}-Month Hold`);
    const same = (a?: Picture, b?: Picture) => !!a && !!b && a.bytes.length === b.bytes.length && a.bytes.every((v, i) => v === b.bytes[i]);
    // An "alternate" identical to the base case means the hold change never recalculated.
    const altOk = sens.alt_snip_sensitivity_1 && sens.alt_snip_sensitivity_2 && !(same(sens.alt_snip_sensitivity_1, sens.snip_sensitivity_1) && same(sens.alt_snip_sensitivity_2, sens.snip_sensitivity_2));
    const rows: Array<[string, number, [Picture | undefined, Picture | undefined], string]> = [
      [years(baseMonths), 1.42, [sens.snip_sensitivity_1, sens.snip_sensitivity_2], ""],
      [years(altMonths), 3.25, altOk ? [sens.alt_snip_sensitivity_1, sens.alt_snip_sensitivity_2] : [undefined, undefined],
        sens.alt_snip_sensitivity_1 && !altOk ? "Not shown: the recalculated grids came back identical to the base case, so the hold change did not take effect." : "Not shown: the Hopper helper recalculates this hold in Excel after the next model upload."],
      // Delayed financing only when the model has it.
      ...(sens.snip_delayeddeal && sens.snip_delayedlp ? [["Delayed Financing Sensitivities", 5.08, [sens.snip_delayeddeal, sens.snip_delayedlp], ""] as [string, number, [Picture | undefined, Picture | undefined], string]] : []),
    ];
    for (const [label, y, [deal, lp], missing] of rows) {
      s.text(label, { x: 0.4, y, w: 9.2, h: 0.28 }, { size: 13, bold: true, color: NAVY });
      if (!deal || !lp) { s.text([{ runs: [{ text: missing, italic: true }] }], { x: 0.4, y: y + 0.32, w: 9.2, h: 0.25 }, { size: 9, color: MUTED }); continue; }
      s.text("Deal Returns", { x: 0.5, y: y + 0.17, w: 4.5, h: 0.25 }, { size: 10, bold: true, color: NAVY, align: "ctr" });
      s.text("LP Returns", { x: 5.05, y: y + 0.17, w: 4.5, h: 0.25 }, { size: 10, bold: true, color: NAVY, align: "ctr" });
      s.picture(deal, { x: 0.23, y: y + 0.4, w: 4.77, h: 1.24 });
      s.picture(lp, { x: 5.05, y: y + 0.4, w: 4.77, h: 1.24 });
    }
    // Same lease-roll caveat as the redrawn grids: the shorter hold capitalizes NOI inside a roll.
    if (altOk && altMonths) {
      const rolls = m.rentRoll.rows.filter((r) => r.remainingMonths != null && !/vacan/i.test(r.tenant) &&
        r.remainingMonths < altMonths + 12 && r.remainingMonths + (r.downtimeActualMonths ?? r.downtimeMonths ?? 0) >= altMonths);
      if (rolls.length) {
        const caveat = `Caveat: ${rolls.map((r) => `${r.tenant} rolls at month ${r.remainingMonths}`).join("; ")}, inside the capitalized-NOI window (months ${altMonths}-${altMonths + 11}). This hold's exit value is distorted.`;
        s.text([{ runs: [{ text: caveat, bold: true, color: "B4541A" }] }], { x: 3.2, y: 3.25, w: 6.5, h: 0.24 }, { size: 7.5, align: "r", anchor: "ctr" });
        s.notes.push(caveat);
      }
    }
    s.notes.push(source + ": Excel pictures of the model's sensitivity ranges (the other hold recalculated in Excel by the Hopper helper, on a copy).");
  } else {
    const m = sm;
    const s = slide("Sensitivity Analysis – Base Case", "sensitivity");
    if (pg) s.notes.push(`Price × exit cap tables: each cell is the workbook recalculated in ${input.scenarios?.engine ?? "Excel"} by the Hopper helper (on a copy) with that purchase price and exit cap, at ${pg.base.months}${pg.alternate ? ` and ${pg.alternate.months}` : ""} months. The template's own data tables are not used: their axes are formulas of their own input cells, so Excel returns wrong values for them. The cell at the model's price and exit cap was checked against the model's IRR and multiple.`);
    const grids = [m.sensitivities.deal, m.sensitivities.lp];
    const sensitivityChecks = m.warnings.filter(w => /sensitivity|data tables/i.test(w) && !/uses the price/i.test(w));
    const holdMonths = m.returns.holdMonths ?? (hold == null ? null : Math.round(hold * 12));
    const supportStrip = (x: number, y: number, lp: boolean) => s.text(lp ? "SUPPORT TABLE - LP RETURNS" : "SUPPORT TABLE - DEAL LEVEL RETURNS",
      { x, y, w: 4.72, h: 0.13 }, { size: 5.5, bold: true, color: "FFFFFF", fill: "14213D", anchor: "ctr" });
    s.text(holdMonths == null ? "Model Hold" : `${holdMonths}-Month Hold`, { x: 0.4, y: 1.42, w: 9.2, h: 0.28 }, { size: 13, bold: true, color: NAVY });
    if (sensitivityChecks.length) {
      s.text([{ runs: [{ text: "Model Check — Recalculate Sensitivities", bold: true, color: NAVY }] },
        ...sensitivityChecks.slice(0, 4).map(text => ({ runs: [{ text }], bullet: true }))],
        { x: 0.4, y: 1.75, w: 9.2, h: 1.5 }, { size: 9 });
    }
    grids.forEach((g, gi) => {
      if (sensitivityChecks.length) return;
      const x = gi === 0 ? 0.23 : 5.05;
      s.text(gi === 0 ? "Deal Returns" : "LP Returns", { x, y: 1.60, w: 4.72, h: 0.22 }, { size: 10, bold: true, color: NAVY, align: "ctr" });
      if (!g) { s.placeholder("Price × exit cap sensitivity from the model.", { x, y: 1.95, w: 4.55, h: 1.25 }); return; }
      supportStrip(x, 1.82, gi === 1);
      // Shade only an exact base-price row; between rows, the note says so.
      const hlRow = price === null ? -1 : g.rows.findIndex((r) => Math.abs(r.key - price) < 1);
      const hlCol = g.cols.findIndex((c) => m.yields.exitCap !== null && Math.abs(c - m.yields.exitCap) < 1e-6);
      s.table(["Price / Exit Cap", ...g.cols.map((c) => pct(c, 2))],
        g.rows.map((r) => [`${millions(r.key)}${m.property.buildingSf ? ` ($${Math.round(r.key / m.property.buildingSf)} PSF)` : ""}`, ...r.cells]),
        { x, y: 1.95, w: 4.72, h: 1.27 }, { size: Math.min(7.5, 76 / (g.rows.length + 1)), compact: true, widths: [1.6, ...g.cols.map(() => 1)], align: ["l", ...g.cols.map(() => "ctr" as const)], highlight: hlRow >= 0 && hlCol >= 0 ? [[hlRow, hlCol + 1]] : [], rowHeight: Math.min(0.21, 1.27 / (g.rows.length + 1)) });
    });
    {
      const alternate = m.sensitivities.alternate;
      const alternateTitle = alternate ? `${alternate.months}-Month Hold` : holdMonths === 36 ? "60-Month Hold" : holdMonths === 60 ? "36-Month Hold" : "Alternate Hold";
      const section = (title: string, y: number, pair: typeof alternate | typeof m.sensitivities.delayed, delayed: boolean) => {
        s.text(!pair && !delayed ? "Other Hold Periods" : title, { x: 0.4, y, w: 9.2, h: 0.24 }, { size: 11, bold: true, color: NAVY });
        if (!pair) {
          s.text(delayed ? "No reconciled delayed-financing grids were found." : "Shorter and longer holds are on the Hold Period × Exit Cap slide that follows.",
            { x: 0.4, y: y + 0.27, w: 9.2, h: 0.26 }, { size: 8, color: MUTED });
          return;
        }
        [pair.deal, pair.lp].forEach((grid, index) => {
          const x = index ? 5.05 : 0.23;
          const rowHeight = Math.min(0.18, 1.12 / (grid.rows.length + 1));
          s.text(index ? "LP Returns" : "Deal Returns", { x, y: y + 0.2, w: 4.72, h: 0.18 }, { size: 9, bold: true, color: NAVY, align: "ctr" });
          supportStrip(x, y + 0.38, index === 1);
          // Same shading as the base grids: the base price at the base exit cap.
          const hlRow = delayed || price === null ? -1 : grid.rows.findIndex(row => Math.abs(row.key - price) < 1);
          const hlCol = grid.cols.findIndex(cap => m.yields.exitCap !== null && Math.abs(cap - m.yields.exitCap) < 1e-6);
          s.table([delayed ? "Months After Closing" : "Price / Exit Cap", ...grid.cols.map(cap => pct(cap, 2))],
            grid.rows.map(row => [delayed ? `${row.key} mo. after closing` : `${millions(row.key)}${m.property.buildingSf ? ` ($${Math.round(row.key / m.property.buildingSf)} PSF)` : ""}`, ...row.cells]),
            { x, y: y + 0.51, w: 4.72, h: 1.12 }, { compact: true, size: Math.min(7.5, rowHeight * 58),
              widths: [1.6, ...grid.cols.map(() => 1)], align: ["l", ...grid.cols.map(() => "ctr" as const)], rowHeight,
              highlight: hlRow >= 0 && hlCol >= 0 ? [[hlRow, hlCol + 1]] : [] });
        });
      };
      section(alternateTitle, 3.25, alternate, false);
      // Exit value capitalizes the 12 months after sale. A lease rolling (or still
      // in downtime) inside that window makes the shorter hold's exit misleading.
      if (alternate) {
        const lo = alternate.months, hi = alternate.months + 12;
        const rolls = m.rentRoll.rows.filter((r) => {
          if (r.remainingMonths == null || /vacan/i.test(r.tenant)) return false;
          const dt = r.downtimeActualMonths ?? r.downtimeMonths ?? 0;
          return r.remainingMonths < hi && r.remainingMonths + dt >= lo;
        });
        if (rolls.length) {
          const caveat = `Caveat: ${rolls.map((r) => `${r.tenant} rolls at month ${r.remainingMonths}`).join("; ")}, inside the capitalized-NOI window (months ${lo}-${hi - 1}). This hold's exit value is distorted.`;
          s.text([{ runs: [{ text: caveat, bold: true, color: "B4541A" }] }], { x: 3.2, y: 3.25, w: 6.5, h: 0.24 }, { size: 7.5, align: "r", anchor: "ctr" });
          s.notes.push(caveat);
        }
      }
      if (m.sensitivities.delayed) section("Delayed Financing Sensitivities", 5.02, m.sensitivities.delayed, true);
      if (alternate) s.notes.push(`Alternate hold (${alternate.months} months): ${alternate.source}, cached Deal and LP data tables.`);
      if (m.sensitivities.delayed) s.notes.push(source + ": Snip_DelayedDeal and Snip_DelayedLP, checked against the saved base returns.");
    }
    const g0 = m.sensitivities.deal;
    const highlightedBase = !sensitivityChecks.length && price !== null && m.yields.exitCap !== null &&
      g0?.rows.some((r) => Math.abs(r.key - price) < 1) &&
      g0.cols.some((c) => Math.abs(c - m.yields.exitCap!) < 1e-6);
    const below = price !== null ? [...(g0?.rows ?? [])].reverse().find((r) => r.key < price) : undefined;
    const above = price !== null ? g0?.rows.find((r) => r.key > price) : undefined;
    const where = highlightedBase ? `Shaded: the ${usd(price)} base price at the ${pct(m.yields.exitCap, 2)} base exit cap.`
      : !sensitivityChecks.length && below && above && !g0?.rows.some(r => Math.abs(r.key - price!) < 1) ? `The ${usd(price)} base price falls between the ${millions(below.key)} and ${millions(above.key)} rows; base case is ${pct(m.returns.levered.irr)} / ${mult(m.returns.levered.multiple)} (deal), ${pct(m.returns.lp.irr)} / ${mult(m.returns.lp.multiple)} (LP).`
      : `Base case: ${pct(m.returns.levered.irr)} / ${mult(m.returns.levered.multiple)} (deal), ${pct(m.returns.lp.irr)} / ${mult(m.returns.lp.multiple)} (LP).`;
    s.text([{ runs: [{ text: `${where} Cells read IRR / equity multiple.${pg ? ` Each cell is the workbook recalculated in ${input.scenarios?.engine ?? "Excel"} at that price and exit cap.` : ""}`, color: MUTED }] }], { x: 0.3, y: 6.74, w: 9.4, h: 0.25 }, { size: 7 });
    if (!pg) s.notes.push(source + ": Pro Forma support tables (deal level and LP), cached values from Excel's data tables.");
    const stale = m.warnings.filter((w) => /sensitivity|data tables|exit-cap table/i.test(w));
    if (stale.length) s.notes.push(...stale.map((w) => "MODEL CHECK: " + w));
  }

  // 11b-c. Required sensitivities, recalculated in Excel ---------------------
  // Hold x exit cap and market rent x exit cap, run through the workbook itself by
  // the Hopper helper (scenarios.ts / excel-scenarios.ps1). Never computed here.
  {
    const sc = input.scenarios ?? null;
    const capHeader = (t: ScenarioTable) => t.caps.map((c) => `${c.label}${c.base ? " (base)" : ""}`);
    const cellText = (irr: number | null, em: number | null) => (irr == null ? "—" : `${pct(irr, 1)} / ${mult(em)}`);
    const draw = (title: string, role: string, t: ScenarioTable | null, rowHead: string, why: string) => {
      const s = slide(title, role);
      generatedOnly.add(s);
      if (!t) {
        s.placeholder(why, { x: 0.3, y: 1.45, w: 9.4, h: 5.3 });
        return s;
      }
      const baseRow = t.rows.findIndex((r) => r.base), baseCol = t.caps.findIndex((c) => c.base);
      const n = t.rows.length, rh = 0.3;
      s.text([{ runs: [{ text: "Deal Returns", bold: true, color: NAVY }, { text: "  (gross levered IRR / equity multiple)", color: MUTED, size: 8 }] }], { x: 0.3, y: 1.42, w: 9.4, h: 0.26 }, { size: 11 });
      let y = s.table([rowHead, ...capHeader(t), "Centerbridge"],
        t.rows.map((r) => [r.label, ...r.cells.map((c) => cellText(c.dealIrr, c.dealEm)), ""]),
        { x: 0.3, y: 1.7, w: 9.4, h: rh * (n + 1) }, { size: 8.5, widths: [1.45, 1.35, 1.35, 1.35, 1.35, 1.35, 1.2], align: ["l", "ctr", "ctr", "ctr", "ctr", "ctr", "ctr"], rowHeight: rh, highlight: baseRow >= 0 ? [[baseRow, baseCol + 1]] : [] });
      // Centerbridge words in their tone.
      t.rows.forEach((r, i) => {
        const ink = r.centerbridge.tone === "pass" ? "1E7B4A" : r.centerbridge.tone === "fail" ? "B42318" : "B4541A";
        s.text([{ runs: [{ text: r.centerbridge.text, bold: true, color: ink }], align: "ctr" }], { x: 8.5, y: 1.7 + rh * (i + 1), w: 1.2, h: rh }, { size: 8.5, anchor: "ctr" });
      });
      s.text([{ runs: [{ text: "LP Returns", bold: true, color: NAVY }, { text: "  (levered LP IRR / equity multiple)", color: MUTED, size: 8 }] }], { x: 0.3, y: y + 0.2, w: 9.4, h: 0.26 }, { size: 11 });
      y = s.table([rowHead, ...capHeader(t)],
        t.rows.map((r) => [r.label, ...r.cells.map((c) => cellText(c.lpIrr, c.lpEm))]),
        { x: 0.3, y: y + 0.48, w: 8.2, h: rh * (n + 1) }, { size: 8.5, widths: [1.45, 1.35, 1.35, 1.35, 1.35, 1.35], align: ["l", "ctr", "ctr", "ctr", "ctr", "ctr"], rowHeight: rh, highlight: baseRow >= 0 ? [[baseRow, baseCol + 1]] : [] });
      s.text([{ runs: [{ text: `Shaded: base case. Each cell is the workbook recalculated in Excel with that ${t.kind === "hold" ? "hold (Pro Forma Month of Sale and Capitalized NOI)" : "ARGUS rent-case run"} and exit cap (Pro Forma Exit Cap); the base case reproduces the saved model within 1 bp. Centerbridge: this row's own untrended and stabilized yield on cost and unlevered IRR at the base exit cap, with the deal's market and deal type.`, color: MUTED }] }],
        { x: 0.3, y: y + 0.15, w: 9.4, h: 0.6 }, { size: 7.5 });
      s.notes.push(`Recalculated in ${sc?.engine ?? "Excel"} by the Hopper helper${sc?.ranAt ? ` on ${date(sc.ranAt)}` : ""} from this UW version; nothing in the deck models cash flow.`);
      return s;
    };
    const noRun = sc?.why ? `Required sensitivity not available: ${sc.why}.` : "Required sensitivity: the Hopper helper recalculates it in Excel after the deck is built (it needs the helper running on a PC with Excel).";
    draw("Sensitivity Analysis – Hold Period × Exit Cap", "sensHold", sc?.hold ?? null, "Hold", noRun);
    if (sc?.hold) {
      const b = sc.hold.rows.find((r) => r.base)?.cells[sc.hold.caps.findIndex((c) => c.base)];
      if (b) {
        tie.cell("Sensitivity (hold × cap)", "Base cell deal IRR", pct(b.dealIrr, 1), "leveredIrr", (v) => pct(v, 1));
        tie.cell("Sensitivity (hold × cap)", "Base cell deal multiple", mult(b.dealEm), "leveredMultiple", (v) => mult(v));
        tie.cell("Sensitivity (hold × cap)", "Base cell LP IRR", pct(b.lpIrr, 1), "lpIrr", (v) => pct(v, 1));
        tie.cell("Sensitivity (hold × cap)", "Base cell LP multiple", mult(b.lpEm), "lpMultiple", (v) => mult(v));
      }
    }
    const rentWhy = !sc ? noRun
      : `Market rent × exit cap needs the analyst's ARGUS runs at ${sc.missingRent.map((p) => `${p > 0 ? "+" : "−"}${Math.abs(p)}%`).join(", ")} market rent. In the model, market rent reaches the cash flow only through the pasted ARGUS run, so Excel cannot recalculate it. Paste each run as tabs "Argus - Rent -10%", "Lease Audit - Rent -10%" and "MLA - Rent -10%" (same for -5%, +5%, +10%), save the UW version, and the helper runs them.`;
    draw("Sensitivity Analysis – Market Rent × Exit Cap", "sensRent", sc?.rent && !sc.missingRent.length ? sc.rent : null, "Market Rent", rentWhy);
  }

  // 12-15. Market canvas -------------------------------------------------
  const cv = input.site?.canvas;
  if (cv) {
    const where = deal.submarket || cv.submarket || deal.market || cityState;
    const mk = drafted("market");
    const ac2 = (v: number | null) => (v == null ? "—" : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
    const stale = Date.now() - Date.parse(cv.source.updated) > 365 * 86400000;
    const au = cv.audit;
    const sourceLine = `Dalfen IOS inventory (ArcGIS: ${cv.source.title}, ${au?.dateBasis === "data" ? "data last edited" : "updated"} ${cv.source.updated}) — ${cv.total.count} properties within ${cv.radiusMiles} miles of the site. Vacancy is by acreage.`;
    // Data checks on the inventory records: printed under the tables, detailed in the notes.
    const checks = au ? [
      au.reclassified.public + au.reclassified.institutional ? `owner type re-read for ${au.reclassified.public + au.reclassified.institutional} (${au.reclassified.public} public → Other, ${au.reclassified.institutional} REIT/institution → Institutional)` : "",
      au.duplicateAddresses ? `${au.duplicateAddresses} records share an address with another (counted separately)` : "",
      au.occupancyConflicts ? `${au.occupancyConflicts} with occupancy and occupied acres in conflict` : "",
      au.mixedOwnerTags.length ? `${au.mixedOwnerTags.length} owners tagged both User and Institutional` : "",
      "no per-site verification dates in the inventory",
    ].filter(Boolean) : [];
    const checkLine = checks.length ? `Data checks: ${checks.join("; ")}.` : "";
    const sourceRuns = [{ text: sourceLine, color: MUTED }, ...(stale ? [{ text: " Inventory is over a year old — confirm it is current.", color: "B4541A", bold: true }] : [])];

    // 12. Tables: tenant usage and owner profile, as in the Golden Spike canvas.
    const s = slide(`${where} IOS Market Canvas`, "canvas");
    const cols = ["", "Properties", "Gross AC", "% of Total", "Occupied AC", "Vacancy %", "Mean AC", "Std. Dev. AC"];
    const row = (r: CanvasRow, label = r.label) => [label, n0(r.count), ac2(r.acres), pct(r.share), ac2(r.occupiedAcres), pct(r.vacancy), ac2(r.mean), ac2(r.stdev)];
    const opts = (n: number) => ({ size: 8, headerSize: 8, widths: [2.5, 0.95, 1.0, 0.95, 1.05, 0.9, 0.85, 0.95], align: ["l", "r", "r", "r", "r", "r", "r", "r"] as Array<"l" | "r">, emphasis: [n], rowHeight: 0.235 });
    const tenantRows = cv.tenantUse.slice(0, 12);
    s.text([{ runs: [{ text: "Tenant Usage", bold: true, color: NAVY }] }], { x: 0.3, y: 1.4, w: 9.4, h: 0.27 }, { size: 10 });
    let y = s.table(cols, [...tenantRows.map((r) => row(r)), row(cv.total, "Total")], { x: 0.3, y: 1.67, w: 9.4, h: 3.2 }, opts(tenantRows.length));
    s.text([{ runs: [{ text: "Owner Profile", bold: true, color: NAVY }] }], { x: 0.3, y: y + 0.1, w: 9.4, h: 0.27 }, { size: 10 });
    y = s.table(cols, [...cv.ownerType.map((r) => row(r)), row(cv.total, "Total")], { x: 0.3, y: y + 0.37, w: 9.4, h: 1.3 }, opts(cv.ownerType.length));
    s.text([{ runs: sourceRuns }, ...(checkLine ? [{ runs: [{ text: checkLine, color: MUTED }] }] : [])], { x: 0.3, y: Math.min(y + 0.08, 6.4), w: 9.4, h: 0.5 }, { size: 7.5 });
    s.notes.push(`Market canvas source: ${sourceLine}`, "Occupied acreage, verified occupancy and tenant use are as recorded in the inventory; categories left blank there are counted as Other.", OWNER_RULE);
    if (checkLine) s.notes.push(checkLine);
    if (au?.mixedOwnerTags.length) s.notes.push(`Owners tagged both User and Institutional Owner in the inventory (each property keeps its own tag): ${au.mixedOwnerTags.join("; ")}.`);
    if (au?.dateBasis === "data") s.notes.push("Date is the layer's last data edit; the inventory records carry no per-site verification date, so a site's occupancy may be older than that.");

    // 13-15. Maps colored by occupancy / tenant use / owner type, legend on the right.
    const mapSlide = (sub: string, key: "canvasOccupancy" | "canvasTenancy" | "canvasOwnership", legend: Record<string, string>, rows: CanvasRow[], withMarket: boolean, by: "occupancy" | "tenantUse" | "owner", footnote = "") => {
      const m = slide(`${where} IOS Market Canvas – ${sub}`, key);
      const pic = input.maps[key];
      if (pic) {
        // Native dots over the fixed map view: crisp, editable, any number of colors.
        const at = m.picture(pic, { x: 0.3, y: 1.42, w: 7.1, h: 5.0 });
        const d = 0.085;
        const known = by === "occupancy" ? new Set(["Leased", "Vacant", "Partially Leased"]) : null;
        let off = 0;
        for (const p of cv.points) {
          const [fx, fy] = projectToView(cv.view, p.lat, p.lng);
          if (fx < 0.01 || fx > 0.99 || fy < 0.01 || fy > 0.99) { off++; continue; }
          const cat = known && !known.has(p.occupancy) ? "Other" : p[by];
          m.rect({ x: at.x + fx * at.w - d / 2, y: at.y + fy * at.h - d / 2, w: d, h: d }, legend[cat] ?? "A0A0A0", "FFFFFF", "ellipse");
        }
        const [sx, sy] = projectToView(cv.view, cv.view.lat, cv.view.lng);
        m.rect({ x: at.x + sx * at.w - 0.09, y: at.y + sy * at.h - 0.09, w: 0.18, h: 0.18 }, NAVY, "FFFFFF", "ellipse");
        m.text([{ runs: [{ text: "S", bold: true, color: "FFFFFF" }], align: "ctr" }], { x: at.x + sx * at.w - 0.12, y: at.y + sy * at.h - 0.11, w: 0.24, h: 0.22 }, { size: 7, anchor: "ctr", autofit: false });
        if (off) m.notes.push(`${off} inventory properties fall outside the map frame and are counted in the tables but not plotted.`);
      } else m.placeholder(`${where} IOS market canvas map — ${sub.toLowerCase()}.`, { x: 0.3, y: 1.42, w: 7.1, h: 5.0 });
      let ly = 1.45;
      const shown = rows.slice(0, 12);
      for (const r of shown) {
        m.rect({ x: 7.55, y: ly + 0.06, w: 0.13, h: 0.13 }, legend[r.label] ?? "A0A0A0", undefined, "ellipse");
        m.text([{ runs: [{ text: r.label }, { text: `  ${r.count}`, color: MUTED }] }], { x: 7.73, y: ly, w: 2.05, h: 0.25 }, { size: 8, autofit: false });
        ly += 0.25;
      }
      m.rect({ x: 7.55, y: ly + 0.04, w: 0.17, h: 0.17 }, NAVY, "FFFFFF", "ellipse");
      m.text([{ runs: [{ text: "S", bold: true }, { text: `  Subject site; ring = ${cv.radiusMiles} mi`, color: MUTED }] }], { x: 7.73, y: ly, w: 2.05, h: 0.25 }, { size: 8, autofit: false });
      ly += 0.4;
      if (withMarket && mk) {
        m.text([{ runs: [{ text: "Market", bold: true, color: NAVY }, DRAFT_TAG] }, ...mk.bullets.slice(0, 4).map((b): Para => ({ runs: [{ text: b }], bullet: true }))], { x: 7.5, y: ly, w: 2.3, h: 6.75 - ly }, { size: 7.5 });
        noteDraft(m, "market", "Market");
      }
      if (footnote) { m.text([{ runs: [{ text: footnote, color: MUTED }] }], { x: 7.5, y: ly, w: 2.3, h: 1.6 }, { size: 7 }); m.notes.push(footnote); }
      m.text([{ runs: sourceRuns }], { x: 0.3, y: 6.47, w: 7.1, h: 0.45 }, { size: 7 });
    };
    // Occupancy categories in a fixed order, counted from the plotted points.
    const occCount = (k: string) => cv.points.filter((p) => (k === "Other" ? !["Leased", "Vacant", "Partially Leased"].includes(p.occupancy) : p.occupancy === k)).length;
    const occRows = ["Leased", "Vacant", "Partially Leased", "Other"].map((k) => ({ label: k, count: occCount(k) } as CanvasRow)).filter((r) => r.count > 0);
    mapSlide("Occupancy Breakdown", "canvasOccupancy", cv.legends.occupancy, occRows, true, "occupancy");
    mapSlide("Tenancy Breakdown", "canvasTenancy", cv.legends.tenantUse, cv.tenantUse, false, "tenantUse");
    mapSlide("Ownership Breakdown", "canvasOwnership", cv.legends.owner, cv.ownerType, false, "owner",
      au ? `${OWNER_RULE}${au.mixedOwnerTags.length ? ` ${au.mixedOwnerTags.length} owner${au.mixedOwnerTags.length === 1 ? " is" : "s are"} tagged both ways in the inventory.` : ""}` : "");
  } else {
    const where = deal.submarket || deal.market || cityState;
    const mk = drafted("market");
    for (const sub of ["", " – Occupancy Breakdown", " – Tenancy Breakdown", " – Ownership Breakdown"]) {
      const s = slide(`${where} IOS Market Canvas${sub}`, ["canvas", "canvasOccupancy", "canvasTenancy", "canvasOwnership"][["", " – Occupancy Breakdown", " – Tenancy Breakdown", " – Ownership Breakdown"].indexOf(sub)]);
      const what = `${where} IOS market canvas${sub.replace(" – ", ": ").toLowerCase()} exhibit, with survey source and date.`;
      if (sub === "" && mk) {
        s.text([{ runs: [{ text: "Market", bold: true, color: NAVY }, DRAFT_TAG] }, ...mk.bullets.map((b): Para => ({ runs: [{ text: b }], bullet: true }))], { x: 0.3, y: 1.45, w: 3.6, h: 5.35 }, { size: 9.5 });
        s.placeholder(what, { x: 4.05, y: 1.45, w: 5.65, h: 5.35 });
        noteDraft(s, "market", "Market");
      } else s.placeholder(what, { x: 0.3, y: 1.45, w: 9.4, h: 5.35 });
    }
  }

  // 16-19. Comps ---------------------------------------------------------
  const compSlides = (kind: "Lease" | "Sale", comps: DeckComp[], mapKey: "leaseComps" | "saleComps") => {
    const radius = input.compRadii?.[kind === "Lease" ? "lease" : "sale"] ?? input.compRadiusMiles;
    const s = slide(`${kind} Comps`, `${kind.toLowerCase()}Comps`);
    if (!comps.length) s.placeholder(`No ${kind.toLowerCase()} comps in Hopper within ${radius} miles and 24 months. Add comps on the Comps page.`, { x: 0.3, y: 1.45, w: 9.4, h: 4 });
    else if (kind === "Lease") {
      s.table(["#", "Address", "Date", "Bldg SF", "Site AC", "Rent (as quoted)", comps[0]?.normalizedUnit ?? "$/SF Bldg/Mo", "Tenant", "Dist."],
        comps.map((c) => [String(c.n), [c.address, c.city].filter(Boolean).join(", "), `${date(c.date)}${c.dateEstimated ? "*" : ""}`, n0(c.buildingSf), ac(c.acres), c.quoted, c.normalized, c.party ?? "—", c.distanceMi == null ? "—" : `${c.distanceMi.toFixed(1)} mi`]),
        { x: 0.3, y: 1.45, w: 9.4, h: 4.8 }, { size: 8, widths: [0.3, 2.4, 0.85, 0.8, 0.7, 1.4, 0.9, 1.3, 0.6], align: ["ctr", "l", "r", "r", "r", "r", "r", "l", "r"], rowHeight: 0.3 });
    } else {
      s.table(["#", "Address", "Closed", "Bldg SF", "Site AC", "Price", comps[0]?.normalizedUnit ?? "$/SF Bldg", "Cap Rate", "Buyer", "Dist."],
        comps.map((c) => [String(c.n), [c.address, c.city].filter(Boolean).join(", "), date(c.date), n0(c.buildingSf), ac(c.acres), c.quoted, c.normalized, c.capRate == null ? "—" : pct(c.capRate, 2), c.party ?? "—", c.distanceMi == null ? "—" : `${c.distanceMi.toFixed(1)} mi`]),
        { x: 0.3, y: 1.45, w: 9.4, h: 4.8 }, { size: 8, widths: [0.3, 2.3, 0.85, 0.8, 0.7, 1.05, 0.85, 0.7, 1.2, 0.6], align: ["ctr", "l", "r", "r", "r", "r", "r", "r", "l", "r"], rowHeight: 0.3 });
    }
    s.text([{ runs: [{ text: `Hopper comp repository: ranked by recency, distance, size and coverage within ${radius} miles and 24 months.${kind === "Lease" ? " * Date estimated from lease expiration." : ""}`, color: MUTED }] }], { x: 0.3, y: 6.55, w: 9.4, h: 0.35 }, { size: 8 });
    s.notes.push(`Hopper comps: ${comps.map((c) => `#${c.n} ${c.address}`).join("; ") || "none in range"}.`);
    const map = slide(`${kind} Comps`, `${kind.toLowerCase()}CompsMap`);
    mapOrPlaceholder(map, mapKey, `Map of the ${kind.toLowerCase()} comps, numbered to match the table.`, { x: 0.3, y: 1.42, w: 9.4, h: 5.45 });
  };
  compSlides("Lease", input.leaseComps, "leaseComps");
  compSlides("Sale", input.saleComps, "saleComps");

  // 22. Pursuit terms ----------------------------------------------------
  {
    // Pursuit terms: model price, Hopper's recorded price, the deal form's deposits
    // and diligence budget (LOI deposit as fallback), each split Dalfen / partner.
    const s = slide("Pursuit Terms", "pursuit");
    const recorded = deal.contractPrice ?? deal.lastOffer?.price ?? null;
    const terms = [
      ["Purchase price (model)", usd(price)],
      ...(recorded !== null ? [[deal.contractPrice ? "Contract price (Hopper)" : "Latest offer (Hopper)", usd(recorded)]] : []),
      ["Due diligence period", deal.loi.ddDays ? `${deal.loi.ddDays} days` : "—"],
      ["Closing period", deal.loi.closingDays ? `${deal.loi.closingDays} days after DD` : "—"],
      ["Estimated DD expiration", date(deal.ddEndOn)],
      ["Estimated closing", date(deal.closingOn ?? m.dates.acquisition)],
    ];
    const y = s.table(["Pursuit Terms", ""], terms, { x: 1.5, y: 1.6, w: 7, h: 0.32 * (terms.length + 1) }, { size: 11, widths: [3.6, 3.4], align: ["l", "r"], rowHeight: 0.32 });
    const money = (v: number | null) => (v == null ? "—" : usd(v));
    const splitRows = [...dd.deposits, dd.depositTotal, { ...dd.total, label: "Due diligence budget" }]
      .map((r) => [r.label, money(r.total), money(r.dalfen), money(r.partner)]);
    s.table(["Capital at risk", "Total", `Dalfen (${pct(DALFEN_SHARE, 0)})`, `${PARTNER_NAME} (${pct(PARTNER_SHARE, 0)})`], splitRows,
      { x: 1.5, y: y + 0.3, w: 7, h: 0.32 * (splitRows.length + 1) }, { size: 11, widths: [2.8, 1.4, 1.4, 1.4], align: ["l", "r", "r", "r"], emphasis: [dd.deposits.length], rowHeight: 0.32 });
    const flags = [
      ...(recorded !== null && price !== null && Math.abs(recorded - price) > 1 ? [`The model is at ${usd(price)}; Hopper records ${usd(recorded)}. Confirm which price IC is approving.`] : []),
      ...dd.problems,
      ...m.warnings.filter((w) => /retained budget uses/i.test(w)),
    ];
    if (flags.length) s.text(flags.map((t): Para => ({ runs: [{ text: t, color: "B4541A", bold: true }], bullet: true })), { x: 1.5, y: 5.6, w: 7, h: 1.2 }, { size: 9.5 });
    s.notes.push("Model price: Assumptions purchase price. DD and closing periods: the deal's last saved LOI terms. Dates: the deal record.",
      `Deposits: ${dd.depositSource ?? "none entered"}. DD budget: IC Deck page (deal form). Split: Dalfen ${pct(DALFEN_SHARE, 0)} / ${PARTNER_NAME} ${pct(PARTNER_SHARE, 0)} on every row.`);
  }

  // DD budget: quoted lines from the deal form, contingency as the plug to the total.
  {
    const s = slide("Due Diligence Budget", "ddBudget");
    // Entered budget figures win over a retained source-deck budget slide.
    if (input.form?.ddBudgetTotal != null || input.form?.ddBudgetLines?.some((l) => l.amount != null)) generatedOnly.add(s);
    const money = (v: number | null) => (v == null ? "—" : usd(v));
    const cols = (h: string) => [h, `Dalfen (${pct(DALFEN_SHARE, 0)})`, `${PARTNER_NAME} (${pct(PARTNER_SHARE, 0)})`, "Total"];
    const row = (r: { label: string; total: number | null; dalfen: number | null; partner: number | null }) => [r.label, money(r.dalfen), money(r.partner), money(r.total)];
    const depRows = [...dd.deposits, dd.depositTotal].map(row);
    let y = s.table(cols("Deposits"), depRows, { x: 1.5, y: 1.6, w: 7, h: 0.3 * (depRows.length + 1) }, { size: 10, widths: [2.4, 1.2, 1.4, 1.2], align: ["l", "r", "r", "r"], emphasis: [depRows.length - 1], rowHeight: 0.3 });
    const costRows = [...dd.lines, dd.total].map(row);
    y = s.table(cols("Projected Diligence Costs"), costRows, { x: 1.5, y: y + 0.35, w: 7, h: 0.3 * (costRows.length + 1) }, { size: 10, widths: [2.4, 1.2, 1.4, 1.2], align: ["l", "r", "r", "r"], emphasis: [costRows.length - 1], rowHeight: 0.3 });
    const flags = dd.problems.length ? dd.problems : [];
    s.text([
      { runs: [{ text: "Contingency is the plug to the total diligence budget. ", color: MUTED }, { text: `Every row is split Dalfen ${pct(DALFEN_SHARE, 0)} / ${PARTNER_NAME} ${pct(PARTNER_SHARE, 0)}.`, color: MUTED }] },
      ...flags.map((t): Para => ({ runs: [{ text: t, color: "B4541A", bold: true }], bullet: true })),
    ], { x: 1.5, y: y + 0.15, w: 7, h: 0.9 }, { size: 9 });
    s.notes.push(`Deposits: ${dd.depositSource ?? "none entered"}. Diligence lines and total: deal form (IC Deck page).`);
  }

  // Centerbridge returns test ---------------------------------------------
  // Drawn at CENTERBRIDGE_SLIDE (slide() calls this when the deck gets there).
  // Inputs are the deal's saved Centerbridge fields; any blank yield, IRR,
  // going-in yield or WALT comes from the model, labeled with its cell.
  function renderCenterbridge() {
    const s = slide("Centerbridge Returns Test", "centerbridge");
    generatedOnly.add(s);
    const cb = evaluateCenterbridge(resolveCenterbridgeInputs(input.centerbridge, m));
    const i = cb.inputs;
    const TONE: Record<CbStatus | "pass" | "fail" | "needs-input", { ink: string; soft: string; word: string }> = {
      "pass": { ink: "1E7B4A", soft: "E6F2EB", word: "PASS" },
      "fail": { ink: "B42318", soft: "FBE8E6", word: "FAIL" },
      "needs-input": { ink: "B4541A", soft: "FCF0E3", word: "NEEDS INPUT" },
      "not-eligible": { ink: "B4541A", soft: "FCF0E3", word: "NOT ELIGIBLE" },
    };
    const SLATE = { ink: "5B6B7F", soft: "EEF1F5" };
    const LINE = "C9D1DB";
    const [untrended, stabilized, irr] = cb.tests;
    // Where each shown value came from: a model cell, the deal form, or nowhere yet.
    const sourceOf = (k: keyof CenterbridgeInputs) => {
      const src = i.sources[k];
      if (src?.from === "model") return `Model · ${src.detail?.split(" (")[0] ?? "workbook"}`;
      if (src?.from === "manual") return "Entered on deal";
      return "Blank · enter on IC Deck page";
    };

    // Banner and takeaway.
    const tone = TONE[cb.banner.tone];
    s.rect({ x: 0.33, y: 1.42, w: 9.4, h: 0.44 }, tone.soft);
    s.rect({ x: 0.33, y: 1.42, w: 0.07, h: 0.44 }, tone.ink);
    s.text([{ runs: [{ text: cb.banner.text, bold: true, size: 14 }, ...(cb.banner.detail ? [{ text: `   ${cb.banner.detail}`, size: 9 }] : [])] }],
      { x: 0.47, y: 1.42, w: 6.3, h: 0.44 }, { size: 14, color: tone.ink, anchor: "ctr" });
    const profile = [
      i.marketType ? `${i.marketType === "growth" ? "Growth" : "Existing"} market` : "Market type: —",
      i.dealType ? (i.dealType === "lease-up" ? "Lease-up" : "Single-user") : "Deal type: —",
      ...(i.dealType !== "lease-up" && i.waltMonths != null ? [`WALT ${Number.isInteger(i.waltMonths) ? i.waltMonths : i.waltMonths.toFixed(1)} mo${i.sources.waltMonths?.from === "model" ? " (model)" : ""}`] : []),
    ].join("  ·  ");
    s.text(profile, { x: 6.75, y: 1.42, w: 2.93, h: 0.44 }, { size: 9, color: MUTED, align: "r", anchor: "ctr" });
    if (cb.takeaway) s.text([{ runs: [{ text: cb.takeaway, italic: true }] }], { x: 0.33, y: 1.9, w: 9.4, h: 0.4 }, { size: 10, color: NAVY, anchor: "ctr" });

    // KPI cards: the three tests, then going-in yield in neutral slate (not tested).
    const cards = [
      { label: "UNTRENDED YIELD ON COST", sub: `Basis: ${cb.basis.label}`, t: untrended, value: i.untrendedYoc, key: "untrendedYoc" as const },
      { label: "STABILIZED YIELD ON COST", sub: i.dealType === "lease-up" ? "Lease-up" : "Exit-year NOI / all-in cost", t: stabilized, value: i.stabilizedYoc, key: "stabilizedYoc" as const },
      { label: "UNLEVERED IRR", sub: "Not the levered headline IRR", t: irr, value: i.unleveredIrr, key: "unleveredIrr" as const },
    ];
    const gap = 0.25, cardW = (9.4 - gap * cards.length) / (cards.length + 1), cardY = 2.36, cardH = 1.46;
    const card = (n: number, ink: string, soft: string, label: string, sub: string, value: number | null, target: string, word: string, src: string) => {
      const x = 0.33 + n * (cardW + gap);
      s.rect({ x, y: cardY, w: cardW, h: cardH }, "FFFFFF", LINE);
      s.rect({ x, y: cardY, w: cardW, h: 0.06 }, ink);
      s.text(label, { x: x + 0.06, y: cardY + 0.09, w: cardW - 0.12, h: 0.2 }, { size: 7.5, bold: true, color: MUTED, compact: true, autofit: false });
      s.text([{ runs: [{ text: sub, italic: true }] }], { x: x + 0.06, y: cardY + 0.29, w: cardW - 0.12, h: 0.17 }, { size: 6.5, color: MUTED, compact: true, autofit: false });
      s.text(pct(value), { x: x + 0.06, y: cardY + 0.45, w: cardW - 0.12, h: 0.4 }, { size: 20, bold: true, color: NAVY, anchor: "ctr", compact: true });
      s.text(target, { x: x + 0.06, y: cardY + 0.86, w: cardW - 0.12, h: 0.18 }, { size: 8, color: MUTED, compact: true, autofit: false });
      s.rect({ x: x + 0.06, y: cardY + 1.06, w: 0.92, h: 0.2 }, soft);
      s.text(word, { x: x + 0.06, y: cardY + 1.06, w: 0.92, h: 0.2 }, { size: 7.5, bold: true, color: ink, align: "ctr", anchor: "ctr", compact: true });
      s.text(src, { x: x + 0.06, y: cardY + 1.27, w: cardW - 0.12, h: 0.16 }, { size: 6.5, color: MUTED, compact: true, autofit: false });
    };
    cards.forEach((c, n) => {
      const t = TONE[c.t.status];
      card(n, t.ink, t.soft, c.label, c.sub, c.value,
        `Target ${c.t.target != null ? `≥ ${pct(c.t.target)}` : c.t.targetText || "—"}${c.t.varianceBps != null ? `  ${fmtBps(c.t.varianceBps)}` : ""}`, t.word, sourceOf(c.key));
    });
    card(cards.length, SLATE.ink, SLATE.soft, "GOING-IN YIELD", "In-place NOI / purchase price", cb.goingIn.value, "No target · not counted", "INFO", sourceOf("goingInYield"));

    // Flag grid: one row per test.
    const cols = [
      { h: "Test", x: 0.33, w: 2.05, a: "l" as const },
      { h: "Criterion", x: 2.38, w: 3.1, a: "l" as const },
      { h: "Target", x: 5.48, w: 0.95, a: "r" as const },
      { h: "Deal", x: 6.43, w: 0.95, a: "r" as const },
      { h: "Variance", x: 7.38, w: 0.95, a: "r" as const },
      { h: "Status", x: 8.33, w: 1.4, a: "ctr" as const },
    ];
    const gridY = 3.94, headH = 0.27, rowH = 0.62;
    s.rect({ x: 0.33, y: gridY, w: 9.4, h: headH }, NAVY);
    for (const c of cols) s.text(c.h, { x: c.x, y: gridY, w: c.w, h: headH }, { size: 9, bold: true, color: "FFFFFF", align: c.a, anchor: "ctr" });
    const dealValue = [i.untrendedYoc, i.stabilizedYoc, i.unleveredIrr];
    const keys = ["untrendedYoc", "stabilizedYoc", "unleveredIrr"] as const;
    {
      const CB = "Centerbridge";
      const traceKey = { untrendedYoc: cb.basis.key === "mtm-all-in" ? "mtmAllIn" : null, stabilizedYoc: "stabilizedYoc", unleveredIrr: "unleveredIrr", goingInYield: "goingIn" } as const;
      const one = (k: keyof typeof traceKey, label: string, v: number | null) => {
        const src = i.sources[k], shown = pct(v);
        if (src?.from === "model" && traceKey[k]) tie.cell(CB, label, shown, traceKey[k]!, (x) => pct(x));
        else if (src?.from === "model" && k === "untrendedYoc" && m.trace?.inPlaceNoi && m.trace?.allInBasis) tie.field(CB, label, shown, `${m.trace.inPlaceNoi.ref} / ${m.trace.allInBasis.ref}`, pct(m.trace.inPlaceNoi.value / m.trace.allInBasis.value));
        else tie.field(CB, label, shown, src?.from === "manual" ? `Deal form: Centerbridge ${label}` : "blank");
      };
      one("untrendedYoc", "Untrended YoC", i.untrendedYoc);
      one("stabilizedYoc", "Stabilized YoC", i.stabilizedYoc);
      one("unleveredIrr", "Unlevered IRR", i.unleveredIrr);
      one("goingInYield", "Going-in yield (info)", i.goingInYield);
      if (i.waltMonths != null) {
        if (i.sources.waltMonths?.from === "model") tie.cell(CB, "WALT (months)", String(i.waltMonths), "waltYears", (x) => String(Math.round(x * 12 * 10) / 10));
        else tie.field(CB, "WALT (months)", String(i.waltMonths), "Deal form: Centerbridge WALT");
      }
      for (const t of cb.tests) if (t.varianceBps != null && t.deal != null && t.target != null)
        tie.field(CB, `${t.label} variance`, fmtBps(t.varianceBps), "deal − target", fmtBps(Math.round((t.deal - t.target) * 10000)));
    }
    cb.tests.forEach((t, r) => {
      const y = gridY + headH + r * rowH, tn = TONE[t.status];
      s.rect({ x: 0.33, y, w: 9.4, h: rowH }, r % 2 ? "F1F3F6" : "FFFFFF");
      s.rect({ x: 0.33, y: y + rowH - 0.01, w: 9.4, h: 0.01 }, LINE);
      s.text(t.label, { x: cols[0].x, y, w: cols[0].w, h: rowH }, { size: 10, bold: true, color: INK, anchor: "ctr" });
      const criterion = t.key === "untrended" ? `${t.criterion} · Basis: ${cb.basis.label}` : t.criterion;
      s.text([{ runs: [{ text: criterion, size: 7.5, color: INK }] }, ...(t.note ? [{ runs: [{ text: t.note, size: 7, italic: true, color: /Not eligible/.test(t.note) ? tn.ink : MUTED }] }] : [])],
        { x: cols[1].x, y, w: cols[1].w, h: rowH }, { size: 7.5, anchor: "ctr", compact: true });
      s.text(t.target != null ? `≥ ${pct(t.target)}` : t.targetText || "—", { x: cols[2].x, y, w: cols[2].w, h: rowH }, { size: 9.5, color: INK, align: "r", anchor: "ctr" });
      const src = i.sources[keys[r]];
      s.text([{ runs: [{ text: pct(dealValue[r]), bold: true }], align: "r" }, ...(src?.from === "model" ? [{ runs: [{ text: src.detail?.split(" (")[0] ?? "model", italic: true, size: 6.5, color: MUTED }], align: "r" as const }] : [])],
        { x: cols[3].x, y, w: cols[3].w, h: rowH }, { size: 9.5, color: INK, anchor: "ctr", compact: true });
      s.text(t.varianceBps != null ? fmtBps(t.varianceBps) : "—", { x: cols[4].x, y, w: cols[4].w, h: rowH },
        { size: 9.5, color: t.varianceBps == null ? MUTED : t.varianceBps >= 0 ? TONE.pass.ink : TONE.fail.ink, align: "r", anchor: "ctr" });
      s.rect({ x: cols[5].x + 0.12, y: y + 0.15, w: cols[5].w - 0.24, h: rowH - 0.3 }, tn.soft, tn.ink, "rect", 0.5);
      s.text(tn.word, { x: cols[5].x + 0.12, y: y + 0.15, w: cols[5].w - 0.24, h: rowH - 0.3 }, { size: 8.5, bold: true, color: tn.ink, align: "ctr", anchor: "ctr", compact: true });
    });

    // Sources.
    const footY = gridY + headH + cb.tests.length * rowH + 0.08;
    s.rect({ x: 0.33, y: footY, w: 9.4, h: 0.01 }, LINE);
    s.text(`This deal only. Market type and deal type are set on the deal; yields on cost, unlevered IRR, going-in yield and WALT come from the model cells shown unless overridden on the IC Deck page. Single-user deals need WALT at closing above ${CB_TARGETS.minWaltMonths} months. Going-in yield is shown for reference only.`,
      { x: 0.33, y: footY + 0.03, w: 9.4, h: 0.4 }, { size: 7.5, color: MUTED });

    s.notes.push(
      "Centerbridge returns test for this deal only. A value typed on the IC Deck page always overrides the model.",
      `Untrended yield on cost basis: ${cb.basis.label} (UNTRENDED_BASIS in lib/ic-deck/centerbridge.ts).`,
      ...(Object.keys(CB_INPUT_LABELS) as Array<keyof CenterbridgeInputs>).map((k) => {
        const src = i.sources[k];
        const v = i[k];
        const shown = typeof v === "number" ? (k === "waltMonths" ? `${v} months` : pct(v)) : v ?? "—";
        return `${CB_INPUT_LABELS[k]}: ${shown} — ${src?.from === "model" ? `from the model, ${src.detail}. ${source}` : src?.from === "manual" ? "entered on the deal" : "blank"}.`;
      }),
    );
  }

  // ---- assemble ---------------------------------------------------------
  // A deck shorter than CENTERBRIDGE_SLIDE still gets the test, last.
  if (!centerbridgeDrawn) { centerbridgeDrawn = true; renderCenterbridge(); }
  if (input.report) input.report.tieout = tie.lines();
  slides.find((x) => x.role === "summary")?.notes.push("TIE-OUT (each printed number vs. its source):", ...tie.lines());
  tie.assert();
  zip.file("ppt/slideLayouts/slideLayout2.xml", zip.file("ppt/slideLayouts/slideLayout2.xml")!.asText().replace(/\{\{PROPERTY\}\}/g, property.replace(/&/g, "&amp;").replace(/</g, "&lt;")));
  let types = zip.file("[Content_Types].xml")!.asText();
  for (const [ext, mime] of [["png", "image/png"], ["jpeg", "image/jpeg"]]) {
    if (!types.includes(`Extension="${ext}"`)) types = types.replace("</Types>", `<Default Extension="${ext}" ContentType="${mime}"/></Types>`);
  }
  // Source-deck exhibits are kept by role: snapshot them before any slide part
  // is overwritten, since our slide N is generally not the source's slide N.
  const sourceSlides = new Map<number, { xml: string; rels: string }>();
  const sourceRoles = input.reference ? referenceRoles(zip) : {};
  if (input.reference) {
    for (const n of Object.values(sourceRoles)) {
      const xml = zip.file(`ppt/slides/slide${n}.xml`)?.asText(), rels = zip.file(`ppt/slides/_rels/slide${n}.xml.rels`)?.asText();
      if (xml && rels) sourceSlides.set(n, { xml, rels });
    }
  }
  // Slide parts beyond this deck's length (from the template or source deck) are removed.
  for (const name of Object.keys(zip.files)) {
    const hit = /^ppt\/(slides|notesSlides)\/(?:_rels\/)?(?:slide|notesSlide)(\d+)\.xml(?:\.rels)?$/.exec(name);
    if (hit && Number(hit[2]) > slides.length) {
      zip.remove(name);
      types = types.replace(new RegExp(`<Override PartName="/${name.replace(/\./g, "\\.")}"[^>]*/>`), "");
    }
  }
  for (const s of slides) {
    const retained = input.reference && !generatedOnly.has(s) ? sourceSlides.get(sourceRoles[s.role] ?? -1) : undefined;
    // Placeholder boxes left on a generated slide go to the missing-items report.
    if (!retained && s.openItems.length) {
      const counts = new Map<string, number>();
      for (const what of s.openItems) counts.set(what, (counts.get(what) ?? 0) + 1);
      missing.push(`Slide ${s.number}${s.titleText ? ` (${s.titleText})` : ""}: ${[...counts].map(([w, n]) => n > 1 ? `${w.replace(/\.$/, "")} (x${n})` : w).join(" ")}`);
    }
    if (retained && input.reference) {
      // Keep the entire original slide: pictures, crops, groups, tables,
      // embedded workbooks and fonts remain intact and editable.
      s.notes = [`Source exhibit retained from ${input.reference.name}. Same-property source snapshot; review dates, tenant information, survey coverage and budget before circulating.`];
      zip.file(`ppt/slides/slide${s.number}.xml`, retained.xml);
      const note = /<Relationship\b[^>]*Type="[^"]*\/notesSlide"[^>]*\/>/;
      const link = `<Relationship Id="rIdSourceNotes" Type="${R_NS}/notesSlide" Target="../notesSlides/notesSlide${s.number}.xml"/>`;
      zip.file(`ppt/slides/_rels/slide${s.number}.xml.rels`, note.test(retained.rels) ? retained.rels.replace(note, link) : retained.rels.replace("</Relationships>", link + "</Relationships>"));
    } else {
      zip.file(`ppt/slides/slide${s.number}.xml`, s.xml());
      const rels = [`<Relationship Id="rId1" Type="${R_NS}/slideLayout" Target="../slideLayouts/slideLayout${s.number === 1 ? 1 : 2}.xml"/>`, `<Relationship Id="rIdNotes" Type="${R_NS}/notesSlide" Target="../notesSlides/notesSlide${s.number}.xml"/>`];
      s.pictures.forEach((p, i) => {
        const name = `ic-${s.number}-${i + 1}.${p.ext}`;
        zip.file(`ppt/media/${name}`, p.bytes);
        rels.push(`<Relationship Id="${p.rid}" Type="${R_NS}/image" Target="../media/${name}"/>`);
      });
      zip.file(`ppt/slides/_rels/slide${s.number}.xml.rels`, `<Relationships xmlns="${REL_NS}">${rels.join("")}</Relationships>`);
    }
    zip.file(`ppt/notesSlides/notesSlide${s.number}.xml`, s.notesXml());
    zip.file(`ppt/notesSlides/_rels/notesSlide${s.number}.xml.rels`, `<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${R_NS}/slide" Target="../slides/slide${s.number}.xml"/></Relationships>`);
    for (const [part, kind] of [[`/ppt/slides/slide${s.number}.xml`, "slide"], [`/ppt/notesSlides/notesSlide${s.number}.xml`, "notesSlide"]]) {
      if (!types.includes(`PartName="${part}"`)) types = types.replace("</Types>", `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.${kind}+xml"/></Types>`);
    }
  }
  if (slides[CENTERBRIDGE_SLIDE - 1]?.role !== "centerbridge" && slides.at(-1)?.role !== "centerbridge") throw new Error(`The Centerbridge test is not at slide ${CENTERBRIDGE_SLIDE}.`);
  const ids = slides.map(s => `<p:sldId id="${256 + s.number}" r:id="rIdDeckSlide${s.number}"/>`).join("");
  zip.file("ppt/presentation.xml", zip.file("ppt/presentation.xml")!.asText().replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/, `<p:sldIdLst>${ids}</p:sldIdLst>`));
  const deckRels = zip.file("ppt/_rels/presentation.xml.rels")!.asText().replace(/<Relationship\b[^>]*Type="[^"]*\/slide"[^>]*\/>/g, "");
  zip.file("ppt/_rels/presentation.xml.rels", deckRels.replace("</Relationships>", slides.map(s => `<Relationship Id="rIdDeckSlide${s.number}" Type="${R_NS}/slide" Target="slides/slide${s.number}.xml"/>`).join("") + "</Relationships>"));
  zip.file("[Content_Types].xml", types);
  if (zip.file("docProps/app.xml")) zip.file("docProps/app.xml", zip.file("docProps/app.xml")!.asText().replace(/<Slides>\d+<\/Slides>/, `<Slides>${slides.length}</Slides>`));
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" });
}
