// IC deck from the acquisition model: extraction, model checks, rendering,
// and the route's input guard. Uses a synthetic workbook laid out like the
// Dalfen UW template (same sheet names and row labels); no real deal data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";
import ExcelJS from "exceljs";
import PizZip from "pizzip";

const require = createRequire(import.meta.url);
// Values come from a vm context, so compare structure as JSON.
const same = (a, b, msg) => assert.equal(JSON.stringify(a), JSON.stringify(b), msg);
const cache = new Map();
function load(path, deps = {}) {
  if (cache.has(path)) return cache.get(path);
  const module = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL("../" + path.split("?")[0], import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  vm.runInNewContext(source, { exports: module.exports, module, require: (n) => deps[n] ?? (n === "@/lib/ic-deck/site-geo" ? { parcelFootprint: async () => null, highwayAccess: async () => null, highwayCaption: () => "", parcelPaths: () => [] } : n === "@/lib/property-taxes/store" ? { loadTaxWorkspace: async () => { throw new Error("no tax workspace in tests"); } } : n === "@/lib/property-taxes/summary" ? { taxSummary: () => null } : n === "@/lib/ic-deck/canvas" ? { marketCanvas: async () => null, canvasMapView: () => null, ringPath: () => "", tenantColors: () => ({}), OCCUPANCY_COLORS: {}, OWNER_COLORS: {} } : n === "@/lib/ic-deck/auto" ? { BUILT_EVENT: "exec_summary_built", DELIVERED_EVENT: "exec_summary_delivered", FAILED_EVENT: "exec_summary_failed" } : n === "@/lib/ic-deck/build" ? load("lib/ic-deck/build.ts?" + path, deps) : n.startsWith("./") ? load("lib/ic-deck/" + n.slice(2) + ".ts", deps) : require(n)), Buffer, process, console, URL, setTimeout, clearTimeout });
  cache.set(path, module.exports);
  return module.exports;
}
const xlsx = load("lib/ic-deck/xlsx-lite.ts");
const model = load("lib/ic-deck/model.ts", { "./xlsx-lite": xlsx });
const modelSubject = load("lib/ic-deck/model-subject.ts");

// ---- synthetic workbook ------------------------------------------------------
const wb = new ExcelJS.Workbook();
const put = (ws, cells) => { for (const [a, v] of Object.entries(cells)) ws.getCell(a).value = v; };
const es = wb.addWorksheet("ES Summary");
put(es, { B4: "Address", D4: "100 Example Yard Rd", B5: "City", D5: "Testville, TX", B6: "State", D6: "TX", B7: "Portfolio Size (Ac.)", D7: 4,
  B8: "Site SF", D8: 20000, B9: "Building SF", D9: 20000, B12: "Capitalization", C13: "$ Amount", D13: "$ PSF",
  B14: "Price", C14: 5000000, D14: 250, B15: "Acquisition / Financing Costs", C15: 100000, D15: 5, B16: "Capex", C16: 0, D16: 0, B17: "Total", C17: 5100000, D17: 255,
  B19: "Yields", B20: "Going-in", C20: 0.07, B21: "Return on Cost at Exit", C21: 0.08, B22: "Exit Cap", C22: 0.065 });
const pf = wb.addWorksheet("Pro Forma");
put(pf, { B2: "100 Example Yard Rd: Proforma", B7: "Base Case", D7: "Levered LP Returns", E7: "Unlevered", F7: "Levered", B8: "IRR", D8: 0.15, E8: 0.11, F8: 0.18,
  B9: "Profit", D9: 1500000, E9: 1800000, F9: 2000000, H9: "Date Start", L9: 46357, M9: 46722, B10: "Multiple", D10: 1.9, E10: 1.6, F10: 2.1,
  B70: "Total Equity", F70: 2100000, B87: "Initial Loan Amount", D87: 0.6, F87: 3000000, B99: "Total Loan Amount", D99: 0.59, F99: 3000000,
  B101: "Rate - Prior to Stabilization", B102: "Index (assumes 12/1/26 closing)", F102: 0.04, B104: "Spread", F104: 0.02,
  B107: "Rate - Upon to Stabilization", B108: "Index (assumes 12/1/26 closing)", F108: 0.045, B110: "Spread", F110: 0.03,
  B116: "Closing Date", E116: 2, F116: 46388, B117: "Interest Only", F117: 60, B118: "Amort.", F118: 360,
  B150: "Month of Sale", D150: 60, F150: 48182,
  B192: "Deal Level Returns", B194: "Exit Cap", C194: 0.0625, D194: 0.065, B195: "IRR / Equity Multiple", C195: "19.0% / 2.2x", D195: "16.0% / 1.9x",
  B202: "SUPPORT TABLE - DEAL LEVEL RETURNS", B204: "18.0% / 2.1x", C204: 0.0625, D204: 0.065, E204: 0.0675,
  B205: 4800000, C205: "20.0% / 2.3x", D205: "19.0% / 2.2x", E205: "18.0% / 2.1x",
  B206: 5000000, C206: "19.0% / 2.2x", D206: "18.0% / 2.1x", E206: "17.0% / 2.0x",
  B214: "SUPPORT TABLE - LP RETURNS", B216: "15.0% / 1.9x", C216: 0.0625, D216: 0.065, E216: 0.0675,
  B217: 4800000, C217: "17.0% / 2.0x", D217: "16.0% / 2.0x", E217: "15.5% / 1.9x",
  B218: 5000000, C218: "16.0% / 2.0x", D218: "15.0% / 1.9x", E218: "14.0% / 1.8x" });
const mls = wb.addWorksheet("Market Leasing Summary");
put(mls, { B2: "100 Example Yard Rd: Market Leasing Summary", B8: "Base Case", B11: "Term Length (Years/Months)", D11: " 5/0", B12: "Renewal Probability", D12: 0.7,
  B14: "Months Vacant", D14: 9, B15: "Months Vacant (Blended)", D15: 2.7, B17: "Market Base Rent (UOM)", D17: "$ / SF / Month", B20: "Market Base Rent (Blended)", D20: 1.5,
  B31: "New Free Rent (Months)", D31: 2, B32: "Renewal Free Rent (Months)", D32: 1, B35: "Recovery Type", D35: "Net",
  B40: "Tenant Improvements (New)", D40: 50000, B41: "Tenant Improvements (Renew)", D41: 25000, B45: "Leasing Commissions (New)", D45: 0.06, B47: "Leasing Commissions (Renew)", D47: 0.035 });
// Hidden and stale in the real template: every figure here is wrong on purpose and must never be read.
const dov = wb.addWorksheet("Deal Overview", { state: "hidden" });
put(dov, { B2: "100 Example Yard Rd: Deal Overview", B3: 40000, B26: "Acquisition Date", E26: 40000, B27: "Sale Date", E27: 40001, B38: "Profit", E38: 9999999,
  B54: "Total Loan", D54: 9999999, B55: "Total Equity", D55: 9999999, B74: "Leasing Assumptions", B76: "MLA Name", D76: "$9.99 FSG", B78: "Renewal Probability", D78: 0.11,
  B81: "Market Rent", D81: 9.99, B91: "Debt Assumptions", B93: "LTPP", D93: 0.99, B96: "LTC", D96: 0.99, B97: "Index", D97: 0.99, B98: "Spread over SOFR", D98: 0.99, B99: "Interest Only", D99: 1, B100: "Amort.", D100: 1 });
wb.modified = new Date("2026-09-28T15:00:00Z");
const rr = wb.addWorksheet("Rent Roll");
put(rr, { B2: "100 Example Yard Rd: Rent Roll", AB10: "Scheduled Base Rent at Closing", AE10: "Market Rent at Closing", AI10: "SBR at New Lease Start",
  B11: "Tenant", C11: "Suite / Bldg.", D11: "SF", E11: "% of SF", F11: "Lease Start", G11: "Lease Expiration", K11: "Remaining Term (mo.)", L11: "MLA Name", M11: "Renewal %", N11: "Downtime",
  AB11: "$ Rent / Yr.", AC11: "$ PSF", AE11: "$ Rent / Yr.", AF11: "$ PSF", AI11: "$ Rent / Yr.",
  B13: "Tenancy", B14: "  1. Example Tenant & Co.  ", C14: "ALL", D14: 20000, E14: 1, F14: "1/1/2026", G14: "12/31/2032", K14: 75, L14: "$1.50/Building SF/mo", M14: 0.7, N14: 6,
  AB14: 360000, AC14: 1.5, AE14: 360000, AF14: 1.5, AI14: 400000, B16: "Subtotal", B18: "Total", D18: 20000, K18: 6.25 });
const mpf = wb.addWorksheet("Memo Pro Forma");
const years = { D3: 0, E3: 1, F3: 2, G3: 3, H3: 4, I3: 5 };
put(mpf, { B2: "ANNUAL CASH FLOW", B3: "Year", ...years,
  B11: "Potential Base Rent", E11: 360000, F11: 370000, G11: 380000, H11: 390000, I11: 400000,
  B22: "TOTAL INCOME", D22: 450000, E22: 450000, F22: 460000, G22: 470000, H22: 480000, I22: 490000,
  B32: "NOI", D32: 350000, E32: 350000, F32: 360000, G32: 370000, H32: 380000, I32: 390000,
  B44: "LEASING AND CAPEX", B51: "ASSET SALE / FINANCING", B52: "Sale Price", I52: 6000000,
  B61: "LEVERED CASH FLOW", B71: "LEVERED CASH FLOW", D71: -2100000, E71: 100000, F71: 110000, G71: 120000, H71: 130000, I71: 3000000,
  B72: "Levered Cash-on-Cash", E72: 0.05, F72: 0.055, G72: 0.06, H72: 0.065, I72: 0.07 });
wb.addWorksheet("Memo Table", { state: "hidden" }).getCell("D5").value = "5863 Rue Ferrari, San Jose, CA";
// Exec summary badges and exit narrative (as on the master): cash-on-cash, MTM cap rates, sales proceeds.
put(pf, { B11: "Avg. Cash-on-Cash", D11: "N/A", E11: 0.05, F11: 0.06, B79: "MTM Cap Rate", C79: 0.08, B80: "MTM Cap Rate vs. All-in Cost", C80: 0.075,
  B170: "Sales Proceeds", F170: "$ Amount", B171: "Sales Proceeds", E171: 400, F171: 8000000 });
es.getCell("F30").value = { error: "#REF!" };
pf.getCell("L77").value = { error: "#N/A" };
const bytes = new Uint8Array(await wb.xlsx.writeBuffer());

// ---- extraction --------------------------------------------------------------
const m = model.extractModel(xlsx.openWorkbook(bytes), "synthetic.xlsx");
assert.equal(m.property.address, "100 Example Yard Rd");
assert.equal(m.property.siteSf, 174240, "site SF falls back to acreage when ES Summary disagrees");
assert.equal(Math.round(m.property.coverage * 1000), 115);
same(m.capitalization.map((c) => c.label), ["Price", "Acquisition / Financing Costs"], "zero rows dropped");
assert.equal(m.totalCost.amount, 5100000);
same([m.returns.levered.irr, m.returns.unlevered.irr, m.returns.lp.irr], [0.18, 0.11, 0.15]);
assert.equal(m.returns.holdYears, 5);
assert.equal(m.dates.acquisition, "2026-12-01", "acquisition is the cash flow's Year 1 start, not the loan's Closing Date");
assert.equal(m.dates.sale, "2031-11-30");
assert.equal(m.source.modelDate, "2026-09-28", "model date is the file's saved date");
assert.equal(m.returns.profit, 2000000, "profit from Pro Forma's Levered column");
same([m.debt.loan, m.debt.equity, m.debt.ltpp, m.debt.ltc, m.debt.index, m.debt.spread, m.debt.interestOnlyMonths, m.debt.amortizationMonths],
  [3000000, 2100000, 0.6, 0.59, 0.04, 0.02, 60, 360], "debt from Pro Forma (pre-stabilization rate terms)");
same(m.leasing.map((l) => `${l.label}=${l.value}`), ["Market Rent=$1.50 / SF / mo", "Term Length=5 years", "Renewal Probability=70%", "Months Vacant=9",
  "Months Vacant (Blended)=2.7", "Free Rent (New, months)=2", "Free Rent (Renewal, months)=1", "Recovery Type=Net", "Tenant Improvements (New)=$50,000",
  "Tenant Improvements (Renew)=$25,000", "Leasing Commissions (New)=6%", "Leasing Commissions (Renew)=3.5%"], "leasing from the visible Market Leasing Summary");
assert(!/9999999|0\.99|9\.99/.test(JSON.stringify({ r: m.returns, d: m.debt, l: m.leasing, dt: m.dates })), "hidden Deal Overview is never read");
assert.equal(m.rentRoll.rows.length, 1);
assert.equal(m.rentRoll.rows[0].tenant, "Example Tenant & Co.");
assert.equal(m.rentRoll.rows[0].start, "2026-01-01", "typed m/d/yyyy dates are read");
assert.equal(m.rentRoll.rows[0].newLeaseAnnual, 400000);
assert.equal(m.rentRoll.waltYears, 6.25);
same(m.cashFlow.years, ["Year 0", "Year 1", "Year 2", "Year 3", "Year 4", "Year 5"]);
const lcf = m.cashFlow.rows.find((r) => r.label === "Levered Cash Flow");
assert.equal(lcf.values[0], -2100000, "section heading of the same name is skipped for the row with figures");
assert(m.cashFlow.rows.some((r) => r.label === "Levered Cash-on-Cash"), "small percentage rows are not treated as zero");
assert.equal(m.sensitivities.deal.rows.length, 2);
same(m.sensitivities.deal.cols, [0.0625, 0.065, 0.0675]);
// Model checks
const w = m.warnings.join("\n");
assert.match(w, /Site SF \(20,000\) doesn't match 4 acres/);
assert(!/Deal Overview/.test(w), "no warnings about the hidden Deal Overview tab");
assert.match(w, /"Base Case" exit-cap table \(D195\) shows 16\.0% \/ 1\.9x, but the base case is 18\.00% \/ 2\.1x/);
assert(!/deal-level sensitivity shows/.test(w), "a matching support table raises no warning");
assert(!/Memo Table|San Jose/.test(JSON.stringify(m)), "hidden leftover sheets are never read");
assert.throws(() => model.extractModel({ sheetNames: [], sheet: () => null }, "x.xlsx"), /missing the ES Summary/);
same([m.returns.avgCashOnCash.unlevered, m.returns.avgCashOnCash.levered, m.yields.mtmCap, m.yields.mtmCapAllIn], [0.05, 0.06, 0.08, 0.075], "badge metrics from Pro Forma");
same(m.exit, { salesProceeds: 8000000, psf: 400 }, "sales proceeds from the amount row, not the header row");
assert.match(w, /Excel errors in the model: 'ES Summary'!F30 #REF!/, "hard Excel errors are reported, not shown as blanks");
assert(!/L77/.test(w), "#N/A is not a hard error");
{ // Alternate hold: a 36-month workbook whose tables never recalculated is the base case in disguise.
  const alt = JSON.parse(JSON.stringify(m)); alt.returns.holdMonths = 36; alt.warnings = [];
  assert.throws(() => model.attachAlternateHold(m, alt), /identical to the base case/);
  alt.sensitivities.deal.rows[0].cells[0] = "25.0% / 1.6x";
  assert.equal(model.attachAlternateHold(m, alt).sensitivities.alternate.months, 36);
}

// ---- route guard ---------------------------------------------------------------
assert.equal(model.validateModelSummary(JSON.parse(JSON.stringify(m))).version, model.MODEL_VERSION);
assert.throws(() => model.validateModelSummary({ ...m, version: "x" }), /unknown version/);
assert.throws(() => model.validateModelSummary({ ...m, warnings: ["x".repeat(700)] }), /text too long/);
assert.throws(() => model.validateModelSummary({ ...m, cashFlow: null }), /missing cashFlow/);
{ const other = modelSubject.bindModelSubject(m, "999 Other Deal"); assert.equal(other.property.address, "999 Other Deal"); assert(other.warnings.some(w => /stale template data/.test(w)), "mismatch is a warning, not a block"); }
const typo = modelSubject.bindModelSubject({ ...m, source: { ...m.source, fileName: "100 Example Yard Rd.xlsx" }, property: { ...m.property, address: "101 Example Yard Rd" } }, "100 Example Yard Rd");
assert.equal(typo.property.address, "100 Example Yard Rd");
assert(typo.warnings.some(w => w.includes("101 Example Yard Rd")), "same-file address typo is disclosed");

// ---- render ------------------------------------------------------------------
const evidenceFor = (from) => load("lib/comps/evidence.ts", {
  "next/cache": { unstable_cache: (fn) => fn }, "@/lib/supabase": { getServiceClient: () => ({ from }) },
  "./mapData": load("lib/comps/mapData.ts"), "./cache": { COMPS_TAG: "comps", COMPS_TTL_SECONDS: 300 },
});
const kit = load("lib/ic-deck/pptx-kit.ts");
const deck = load("lib/ic-deck/deck.ts", { "./pptx-kit": kit });
const deckInput = {
  model: m,
  deal: { id: "d", address: "100 Example Yard Rd", city: "Testville", state: "TX", market: "Testville", submarket: null, stage: "offered", stageLabel: "Offered",
    acquisitionType: "slb", contractPrice: null, lastOffer: { price: 5200000, date: "2026-09-01" }, ddEndOn: null, closingOn: null, loi: { depositAmount: "50,000", ddDays: "45", closingDays: "30" } },
  leaseComps: [{ n: 1, address: "1 Comp <Way> & Co", city: "Testville", date: "2026-03-01", buildingSf: 10000, acres: 2, quoted: "$5,000 / AC / mo", normalized: "$1.00", party: null, distanceMi: 1.2 }],
  saleComps: [], compRadiusMiles: 15, assets: [], maps: {}, preparedOn: new Date("2026-10-01T12:00:00"),
};
const out = deck.renderIcDeck(deckInput);
const zip = new PizZip(out);
const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
assert.equal(slides.length, 24);
assert(zip.file("ppt/slides/slide3.xml").asText().includes("Centerbridge Returns Test"), "Centerbridge test is slide 3, after the Executive Summary");
// Required sensitivities follow the model's own grids; without an Excel run they are marked placeholders.
assert(zip.file("ppt/slides/slide13.xml").asText().includes("Hold Period × Exit Cap") && zip.file("ppt/slides/slide13.xml").asText().includes("Exhibit needed"), "hold × exit cap slide, placeholder until the helper runs it");
assert(zip.file("ppt/slides/slide14.xml").asText().includes("Market Rent × Exit Cap"), "market rent × exit cap slide");
assert(!/Portfolio Context|Portfolio Breakdown/.test(slides.map((n) => zip.file(n).asText()).join("")), "no portfolio slides (not in the Lathrop reference)");
const all = slides.map((n) => zip.file(n).asText()).join("");
for (const n of Object.keys(zip.files).filter((f) => /\.(xml|rels)$/.test(f))) {
  const text = zip.file(n).asText();
  assert(!/Golden Spike|Prominent Solar|\{\{PROPERTY\}\}/.test(text), `no reference-deal text or placeholder left in ${n}`);
}
assert(all.includes("18.00%") && all.includes("15.00%") && all.includes("11.00%"), "returns rendered (two decimals)");
assert(all.includes("1 Comp &lt;Way&gt; &amp; Co"), "text is XML-escaped");
assert(zip.file("ppt/slides/slide11.xml").asText().includes("<a:tbl>"), "cash flow is a native table");
assert(all.includes("Confirm which price IC is approving"), "model vs Hopper price mismatch is called out");
assert(zip.file("ppt/notesSlides/notesSlide2.xml").asText().includes("MODEL CHECKS"), "model checks travel in the notes");
assert(all.includes("Exhibit needed"), "missing maps become marked placeholders");
assert.equal(zip.file("ppt/slideLayouts/slideLayout2.xml").asText().includes("100 Example Yard Rd"), true, "footer carries the subject");
console.log("PASS: model extraction, model checks, hidden sheets ignored, 24-slide render (Lathrop order, Centerbridge at slide 3, required sensitivities at 13-14) with editable financial tables.");

// ---- photos (deal folder / deck panel) --------------------------------------------
{
  const ex = load("lib/ic-deck/exhibits.ts");
  same(["Cover_Left.jpg", "Cover_Right.jpg", "Cover_Single.png", "2605_Cover Photo.png", "Tenant_Logo.png", "Tenant Logo.jpg", "Tenant_1.jpg", "IMG_2231.jpg"].map(ex.classifyPicture),
    ["cover-left", "cover-right", "cover", "cover", "tenant-logo", "tenant-logo", "tenant", "site"], "the team's picture names map to deck slots");
  const helper = await import("./outlook-helper/exec-inputs.mjs");
  for (const n of ["Cover_Left.jpg", "Hero.png", "Tenant_2.jpg", "Logo.png", "yard.jpg"]) assert.equal(helper.classifyPicture(n), ex.classifyPicture(n), "helper and Hopper agree on " + n);
  assert.equal(helper.exhibitFileName("site", "a/b?.jpg"), ex.exhibitFileName("site", "a/b?.jpg"), "helper and Hopper name exhibits alike");
  const chosen = helper.choosePictures([
    { name: "Tenant_1.jpg", inPictures: true }, { name: "Tenant_2.jpg", inPictures: true }, { name: "Tenant_3.jpg", inPictures: true },
    { name: "Cover_Single.png", inPictures: true }, { name: "Cover_Single.png", inPictures: false }, { name: "random.jpg", inPictures: false },
    { name: "a.jpg", inPictures: true }, { name: "b.jpg", inPictures: true }, { name: "c.jpg", inPictures: true }, { name: "d.jpg", inPictures: true }, { name: "e.jpg", inPictures: true },
  ], [ex.exhibitFileName("site", "a.jpg")]);
  same(chosen.map(c => `${c.slot}:${c.name}:${c.inPictures}`).sort(), ["cover:Cover_Single.png:true", "site:b.jpg:true", "site:c.jpg:true", "site:d.jpg:true", "tenant:Tenant_1.jpg:true", "tenant:Tenant_2.jpg:true"],
    "per-slot limits, 09. Pictures preferred over top-level copies, loose unnamed files ignored, photos already in Hopper skipped");
  const picked = ex.pickExhibits(["site - 5", "site - 4", "site - 3", "site - 2", "site - 1", "cover - new", "cover - old"].map(s => ({ file_name: "IC Exhibit - " + s })));
  same(picked.map(p => p.file_name.slice(13)), ["site - 5", "site - 4", "site - 3", "site - 2", "cover - new"], "latest per slot, up to the slot's limit");
  same(ex.alternateOf(ex.alternateFileName(36, 4, "Model.xlsx")), { months: 36, version: 4 }, "alternate hold names its UW version");
  // A 2x1 PNG stands in for every photo.
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwMAAAA0AAf/2ZwMjAAAAAElFTkSuQmCC", "base64"));
  const pic = (source) => ({ bytes: png, ext: "png", source });
  const withPhotos = new PizZip(deck.renderIcDeck({ ...deckInput, photos: { cover: pic("cover"), site: [pic("s1"), pic("s2")], tenantLogo: pic("logo"), tenant: [pic("t1")] } }));
  const slide = (n) => withPhotos.file(`ppt/slides/slide${n}.xml`).asText();
  assert(slide(1).includes('descr="cover"') && slide(1).includes("<a:srcRect") && !slide(1).includes("Exhibit needed"), "cover photo fills the band (cropped), no placeholders");
  assert.equal((slide(7).match(/name="Exhibit"/g) ?? []).length, 2, "two property snapshots placed");
  assert.equal((slide(7).match(/Exhibit needed/g) ?? []).length, 2, "the other two frames stay marked placeholders");
  assert(slide(8).includes('descr="logo"') && slide(8).includes('descr="t1"') && !slide(8).includes("<a:tbl>"), "tenant logo and photo; lease table left to slide 10");
}
console.log("PASS: deal-folder photo naming, helper/Hopper agreement, slot limits, photos placed on cover, snapshots and tenant slides.");

// ---- A spec lease starting after closing is a lease-up, not a leased site ------------------
{
  const acq = m.dates.acquisition ?? "2026-01-01";
  const later = `${Number(acq.slice(0, 4)) + 1}${acq.slice(4)}`;
  const spec = { ...m, dates: { ...m.dates, acquisition: acq }, rentRoll: { ...m.rentRoll, rows: m.rentRoll.rows.map((r) => ({ ...r, tenant: "Spec Tenant", start: later, sbrAnnual: 0 })) } };
  const z = new PizZip(deck.renderIcDeck({ ...deckInput, model: spec, deal: { ...deckInput.deal, acquisitionType: null } }));
  const text = (n) => z.file(`ppt/slides/slide${n}.xml`).asText().replace(/<[^>]+>/g, "");
  assert(text(1).includes("Lease-Up Opportunity") && !text(1).includes("Occupied Opportunity"), "cover strategy says lease-up");
  assert(text(2).includes("Vacant IOS Site") && text(2).includes("Underwritten to Lease Up") && !/100% Leased|Leased to Spec/.test(text(2)), "headline does not call a spec lease leased");
  assert(text(2).includes("Vacant (spec lease-up)") && text(2).includes("vacant at closing; the model underwrites a spec lease"), "site table and overview say vacant at closing");
  console.log("PASS: a spec lease starting after closing reads as a lease-up.");
}

// ---- Excel pictures of the snip_ ranges (as the South Central generator uses) --------
{
  const ex = load("lib/ic-deck/exhibits.ts");
  same(ex.snipOf(ex.snipFileName(7, "alt_snip_sensitivity_2")), { version: 7, name: "alt_snip_sensitivity_2" }, "picture names carry their UW version");
  assert.equal(ex.snipOf("IC Snip - v7 - ../etc.png"), null, "only snip_ names are accepted");
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwMAAAA0AAf/2ZwMjAAAAAElFTkSuQmCC", "base64"));
  const pic = (source, bytes = png) => ({ bytes, ext: "png", source });
  const other = Uint8Array.from(png); other[other.length - 5] ^= 1;
  const names = ["snip_overview", "snip_model", "snip_cashflow", "snip_sensitivity_1", "snip_sensitivity_2", "snip_delayeddeal", "snip_delayedlp"];
  const snips = Object.fromEntries(names.map(n => [n, pic(n)]));
  const z = new PizZip(deck.renderIcDeck({ ...deckInput, snips: { ...snips, alt_snip_sensitivity_1: pic("alt1", other), alt_snip_sensitivity_2: pic("alt2", other) } }));
  const sl = (n) => z.file(`ppt/slides/slide${n}.xml`).asText();
  assert(sl(2).includes('descr="snip_overview"') && !sl(2).includes(">Capitalization<"), "slide 2 shows the model's Overview picture instead of redrawn tables");
  assert(sl(9).includes('descr="snip_model"') && !sl(9).includes("<a:tbl>"), "slide 9 is the model picture");
  assert(sl(11).includes('descr="snip_cashflow"') && !sl(11).includes("<a:tbl>"), "slide 11 is the cash flow picture");
  for (const d of ["snip_sensitivity_1", "snip_sensitivity_2", "alt1", "alt2", "snip_delayeddeal", "snip_delayedlp"]) assert(sl(12).includes(`descr="${d}"`), "slide 12 places " + d);
  assert(sl(12).includes("5-Year Hold") && sl(12).includes("3-Year Hold"), "hold headings from the model");
  // Identical alternate pictures: the hold change never took, so they are not shown.
  const z2 = new PizZip(deck.renderIcDeck({ ...deckInput, snips: { ...snips, alt_snip_sensitivity_1: pic("alt1"), alt_snip_sensitivity_2: pic("alt2") } }));
  const s11 = z2.file("ppt/slides/slide12.xml").asText();
  assert(!s11.includes('descr="alt1"') && s11.includes("identical to the base case"), "an alternate identical to the base case is withheld");
}
console.log("PASS: Excel pictures of the model on slides 2, 9, 11 and 12; identical alternate withheld.");

// Reuse actual slide packages, not screenshots; financial slides are rebuilt.
const reference = load("lib/ic-deck/reference.ts");
const oldDeck = new PizZip(out);
oldDeck.file("ppt/slides/slide7.xml", oldDeck.file("ppt/slides/slide7.xml").asText().replace("Site photos (building, yard, loading, cranes/power).", "ORIGINAL_SITE_EXHIBIT"));
oldDeck.file("ppt/slides/slide9.xml", oldDeck.file("ppt/slides/slide9.xml").asText().replace("Model", "OLD_MODEL_DO_NOT_REUSE"));
const sourceBytes = oldDeck.generate({ type: "nodebuffer" });
assert.throws(() => reference.validateReference(sourceBytes, "999 Other Deal Road"), /does not match/);
const retained = new PizZip(deck.renderIcDeck({ ...deckInput, reference: { bytes: sourceBytes, name: "Same deal - Exec Summary.pptx" } }));
assert.equal(retained.file("ppt/slides/slide7.xml").asText(), oldDeck.file("ppt/slides/slide7.xml").asText(), "source exhibit is preserved byte-for-byte");
assert(retained.file("ppt/slides/slide7.xml").asText().includes("ORIGINAL_SITE_EXHIBIT"), "exhibit found by its title");
same(reference.referenceRoles(new PizZip(sourceBytes)), { location: 4, aerial: 5, aerialClose: 6, snapshots: 7, tenant: 8, canvas: 15, canvasOccupancy: 16, canvasTenancy: 17, canvasOwnership: 18, ddBudget: 24 }, "source exhibits located by title");
assert(retained.file("ppt/slides/slide3.xml").asText().includes("Centerbridge Returns Test"), "the Centerbridge slide is never replaced by a source exhibit");
assert(!retained.file("ppt/slides/slide9.xml").asText().includes("OLD_MODEL_DO_NOT_REUSE"), "old model slides never survive a refresh");
assert(retained.file("ppt/notesSlides/notesSlide7.xml").asText().includes("Same deal - Exec Summary.pptx"), "source snapshot is attributed");
assert.equal([...retained.file("ppt/presentation.xml").asText().matchAll(/<p:sldId\s/g)].length, 24, "all 24 slides are registered");
assert(!retained.file("ppt/slides/slide25.xml") && !retained.file("ppt/slides/slide26.xml"), "source slides past the end are removed");
const rels = retained.file("ppt/_rels/presentation.xml.rels").asText();
assert(rels.includes('Target="slides/slide24.xml"'), "last slide is linked");
if (process.env.IC_TEST_OUTPUT) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.env.IC_TEST_OUTPUT, retained.generate({ type: "nodebuffer" }));
}
console.log("PASS: same-property source exhibits preserved, stale financial slides replaced, 24-slide relationship manifest complete.");

// ---- route -------------------------------------------------------------------
{
  const tables = {
    deals: { id: "d1", stage: "offered", asset_class: "ios", acquisition_type: "slb", contract_price: null, dd_end_on: null, closing_on: null,
      loi_terms: { depositAmount: "50,000", ddDays: "45", junk: 7 },
      properties: { address: "100 Example Yard Rd", city: "Testville", market: "Testville", submarket: null, latitude: 30, longitude: -95, geocode_precision: "rooftop", building_sf: 20000, lot_sf: 174240 },
      offers: [{ price: 5000000, offered_at: "2026-09-01" }] },
    comps: [
      { id: "c1", comp_type: "lease", status: "confirmed", address: "Near Lease Rd", city: "Testville", asset_class: "ios", latitude: 30.01, longitude: -95.01, geocode_precision: "rooftop", building_sf: 15000, lot_sf: 130680, rent: 5000, rent_basis: "per_acre_monthly", date_commenced: new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10) },
      { id: "c2", comp_type: "lease", status: "confirmed", address: "Far Away Rd", city: "Elsewhere", asset_class: "ios", latitude: 31.5, longitude: -95, geocode_precision: "rooftop", building_sf: 15000, lot_sf: 130680, rent: 5000, rent_basis: "per_acre_monthly", date_commenced: new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10) },
    ],
    assets: [{ address: "Owned Yard Ln", city: "Testville", status: "owned", occupancy: "occupied", site_acres: 3, building_sf: 8000, latitude: 30.05, longitude: -95.02, geocode_precision: "rooftop" }],
  };

  const persisted = [];
  const query = (table) => {
    const b = { select: () => b, eq: () => b, ilike: () => b, neq: () => b, not: () => b, order: () => b, limit: async () => ({ data: tables[table], error: null }),
      insert: row => { persisted.push(row); return b; }, single: async () => ({ data: { id: "generated-document" }, error: null }),
      range: async (from) => ({ data: from === 0 ? tables[table] : [], error: null }), maybeSingle: async () => ({ data: tables[table], error: null }) };
    return b;
  };
  let user = { email: "a@example.com" };
  const NextResponse = class { constructor(body, init) { this.body = body; this.status = init?.status ?? 200; this.headers = new Map(Object.entries(init?.headers ?? {})); } static json(body, init) { return { body, status: init?.status ?? 200 }; } };
  const route = load("app/api/deals/[id]/ic-deck/route.ts", {
    "next/server": { NextResponse }, "@/lib/auth": { getCurrentUser: async () => user },
    "@/lib/supabase": { getServiceClient: () => ({ from: query, storage: { from: () => ({ upload: async (_path, bytes) => { assert(bytes.length > 0); return { error: null }; }, createSignedUrl: async () => ({ data: { signedUrl: "https://storage.example.test/summary.pptx" }, error: null }) }) } }) }, "@/lib/deals": { STAGE_LABELS: { offered: "Offered" } }, "@/lib/comps/evidence": evidenceFor(query),
    "@/lib/comps/mapData": load("lib/comps/mapData.ts"), "@/lib/comps/match": load("lib/comps/match.ts"),
    "@/lib/ic-deck/model": model, "@/lib/ic-deck/deck": deck, "@/lib/ic-deck/centerbridge": load("lib/ic-deck/centerbridge.ts"), "@/lib/ic-deck/xlsx-lite": xlsx, "@/lib/ic-deck/exhibits": load("lib/ic-deck/exhibits.ts"),
    "@/lib/investment-review": load("lib/investment-review.ts"),
    "@/lib/comps/reviewed-evidence": load("lib/comps/reviewed-evidence.ts"),
    "@/lib/ic-deck/saved-model": { loadSavedDeckModel: async () => ({ model: m, version: 3 }) },
    "@/lib/ic-deck/reference": load("lib/ic-deck/reference.ts"),
    "@/lib/ic-deck/model-subject": modelSubject,
    "@/lib/agents/ic-narrative": load("lib/agents/ic-narrative.ts"), "@/lib/agents/catalog": { UUID: /^[0-9a-f-]{36}$/i },
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("offline"); }; // maps unavailable -> placeholders, not failure
  process.env.GOOGLE_MAPS_SERVER_KEY = "test";
  const req = (body) => ({ json: async () => body });
  const props = { params: Promise.resolve({ id: "d1" }) };
  try {
    const ok = await route.POST(req({ model: JSON.parse(JSON.stringify(m)) }), props);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("Content-Type"), /presentationml/);
    const z = new PizZip(ok.body);
    const lease = z.file("ppt/slides/slide19.xml").asText();
    assert(lease.includes("Near Lease Rd") && !lease.includes("Far Away Rd"), "comps ranked within the radius");
    assert(lease.includes("$5,000 / AC / mo"), "lease rent shown as quoted with its unit");
    assert(z.file("ppt/slides/slide4.xml").asText().includes("Exhibit needed"), "map failure falls back to a placeholder");
    assert(!z.file("ppt/slides/slide23.xml").asText().includes("Confirm which price"), "matching offer and model price raise no flag");
    assert.equal((await route.POST(req({}), props)).status, 200, "build uses the saved model without selecting a workbook");
    const download = await route.POST(req({ delivery: "vault" }), props);
    assert.equal(download.status, 200);
    assert.equal(download.body.url, "https://storage.example.test/summary.pptx", "large decks download directly from storage");
    assert.equal(persisted[0].deal_id, "d1", "generated artifact belongs to the selected deal");
    assert.equal(download.body.slides, 24);
    const prepared = await route.GET({}, { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000001" }) });
    assert.equal(prepared.status, 200);
    assert.equal(prepared.body.saved.version, 3, "page automatically loads the saved model version");
    assert.equal((await route.POST(req({ model: { version: "nope" } }), props)).status, 400);
    user = null;
    assert.equal((await route.POST(req({ model: m }), props)).status, 401);
  } finally { globalThis.fetch = realFetch; }
  console.log("PASS: route authenticates, rejects bad summaries, ranks comps within radius, lists nearby owned assets, survives map outages.");
}

// ---- agent narrative ---------------------------------------------------------
{
  const nar = load("lib/agents/ic-narrative.ts");
  const sec = (bullets) => ({ bullets, sources: bullets.length ? ["https://example.gov/zoning (accessed 2026-10-01)"] : [], unverified: [] });
  const good = { version: nar.NARRATIVE_VERSION, sections: { tenantCredit: sec(["Privately held; founded 1998; no bankruptcies found in PACER (accessed 2026-11-03)."]), locationHighlights: sec(["1.1 miles to SH-249 <exit> & ramp."]), zoning: sec(["City has no zoning; deed restrictions govern."]), tenant: sec(["Example Tenant makes widgets."]), market: sec([]) } };
  assert(nar.parseNarrative(JSON.stringify(good)), "valid narrative parses");
  { const v1 = structuredClone(good); v1.version = "ic-narrative-v1"; delete v1.sections.tenantCredit;
    assert.equal(JSON.stringify(nar.parseNarrative(JSON.stringify(v1))?.sections.tenantCredit), JSON.stringify({ bullets: [], sources: [], unverified: [] }), "older runs without the credit section still render"); }
  { const v2missing = structuredClone(good); delete v2missing.sections.tenantCredit; assert.equal(nar.parseNarrative(JSON.stringify(v2missing)), null, "current runs must include credit"); }
  assert.equal(nar.parseNarrative(JSON.stringify({ ...good, version: "x" })), null);
  const unsourced = structuredClone(good); unsourced.sections.tenant.sources = [];
  assert.equal(nar.parseNarrative(JSON.stringify(unsourced)), null, "a bullet without a source is rejected");
  const missing = structuredClone(good); delete missing.sections.market;
  assert.equal(nar.parseNarrative(JSON.stringify(missing)), null, "every section must be present");
  assert.match(nar.NARRATIVE_INSTRUCTIONS, /Do not use or guess price, returns, rent/);

  const out2 = deck.renderIcDeck({ model: m, deal: { id: "d", address: "100 Example Yard Rd", city: null, state: "TX", market: "Testville", submarket: null, stage: "offered", stageLabel: "Offered", acquisitionType: null, contractPrice: null, lastOffer: null, ddEndOn: null, closingOn: null, loi: {} },
    leaseComps: [], saleComps: [], compRadiusMiles: 15, assets: [], maps: {}, preparedOn: new Date(), narrative: { sections: nar.parseNarrative(JSON.stringify(good)).sections, runAt: "2026-10-01" } });
  const z2 = new PizZip(out2);
  const s2 = z2.file("ppt/slides/slide2.xml").asText();
  assert(s2.includes("1.1 miles to SH-249 &lt;exit&gt; &amp; ramp.") && s2.includes("Sourced draft — verify"), "drafts render escaped and tagged");
  assert(!s2.includes("[Analyst: highway access"), "drafted section replaces its open item");
  assert(s2.includes("[Analyst: governing") === false && z2.file("ppt/slides/slide8.xml").asText().includes("Example Tenant makes widgets."));
  assert(z2.file("ppt/slides/slide8.xml").asText().includes("do not assert creditworthiness"), "credit stays an analyst item");
  assert(z2.file("ppt/notesSlides/notesSlide2.xml").asText().includes("Source: https://example.gov/zoning"), "draft sources in notes");
  assert(!z2.file("ppt/slides/slide15.xml").asText().includes("Agent draft"), "empty market section stays a placeholder");

  // Route: the run must be the requester's, for this deal, completed.
  const filters = [];
  const runRow = { result: { report: JSON.stringify(good) }, finished_at: "2026-10-01T10:00:00Z" };
  const q = (table) => {
    const b = { select: () => b, eq: (k, v) => { if (table === "agent_runs") filters.push([k, v]); return b; }, neq: () => b, not: () => b, order: () => b,
      limit: async () => ({ data: [], error: null }), range: async () => ({ data: [], error: null }),
      maybeSingle: async () => ({ data: table === "agent_runs" ? (filters.some(([k, v]) => k === "owner_email" && v === "a@example.com") ? runRow : null)
        : { id: "d1", stage: "offered", properties: { address: "100 Example Yard Rd", latitude: null, longitude: null }, offers: [] }, error: null }) };
    return b;
  };
  const NR = class { constructor(body, init) { this.body = body; this.status = init?.status ?? 200; } static json(body, init) { return { body, status: init?.status ?? 200 }; } };
  let who = { email: "A@example.com" };
  const route2 = load("app/api/deals/[id]/ic-deck/route.ts?narrative", {
    "next/server": { NextResponse: NR }, "@/lib/auth": { getCurrentUser: async () => who }, "@/lib/supabase": { getServiceClient: () => ({ from: q }) },
    "@/lib/deals": { STAGE_LABELS: {} }, "@/lib/comps/evidence": evidenceFor(q), "@/lib/comps/mapData": load("lib/comps/mapData.ts"), "@/lib/comps/match": load("lib/comps/match.ts"),
    "@/lib/ic-deck/model": model, "@/lib/ic-deck/deck": deck, "@/lib/ic-deck/centerbridge": load("lib/ic-deck/centerbridge.ts"), "@/lib/ic-deck/xlsx-lite": xlsx, "@/lib/ic-deck/exhibits": load("lib/ic-deck/exhibits.ts"), "@/lib/agents/ic-narrative": nar, "@/lib/agents/catalog": { UUID: /^[0-9a-f-]{36}$/i },
    "@/lib/investment-review": load("lib/investment-review.ts"),
    "@/lib/comps/reviewed-evidence": load("lib/comps/reviewed-evidence.ts"),
    "@/lib/ic-deck/saved-model": { loadSavedDeckModel: async () => null },
    "@/lib/ic-deck/reference": load("lib/ic-deck/reference.ts"),
    "@/lib/ic-deck/model-subject": modelSubject,
  });
  const rid = "00000000-0000-4000-8000-000000000009", props2 = { params: Promise.resolve({ id: "d1" }) };
  const res = await route2.POST({ json: async () => ({ model: JSON.parse(JSON.stringify(m)), narrativeRunId: rid }) }, props2);
  assert.equal(res.status, 200);
  for (const want of [["id", rid], ["owner_email", "a@example.com"], ["deal_id", "d1"], ["agent", "ic-narrative"], ["status", "completed"]]) {
    assert(filters.some(([k, v]) => k === want[0] && v === want[1]), `narrative lookup filters on ${want[0]}`);
  }
  assert(new PizZip(res.body).file("ppt/slides/slide8.xml").asText().includes("Example Tenant makes widgets."));
  who = { email: "someone-else@example.com" }; filters.length = 0;
  assert.equal((await route2.POST({ json: async () => ({ model: m, narrativeRunId: rid }) }, props2)).status, 404, "another user's run is not usable");
  assert.equal((await route2.POST({ json: async () => ({ model: m, narrativeRunId: "nope" }) }, props2)).status, 400);
  console.log("PASS: narrative contract (sources required), tagged and escaped drafts, sources in notes, owner- and deal-scoped narrative lookup.");
}
