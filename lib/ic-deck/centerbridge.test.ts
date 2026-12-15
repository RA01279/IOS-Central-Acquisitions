import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { evaluateCenterbridge, mergeCenterbridgeInputs, parseCenterbridgeInputs, resolveCenterbridgeInputs, EMPTY_CENTERBRIDGE, type CenterbridgeInputs } from "./centerbridge";
import { extractModel } from "./model";
import { openWorkbook } from "./xlsx-lite";
import type { ModelSummary } from "./model";

const inputs = (over: Partial<CenterbridgeInputs> = {}): CenterbridgeInputs => ({
  marketType: "existing", dealType: "single-user", untrendedYoc: 0.0725, stabilizedYoc: 0.078,
  waltMonths: 46, unleveredIrr: 0.124, goingInYield: null, ...over,
});
const run = (over: Partial<CenterbridgeInputs> = {}, model: ModelSummary | null = null) =>
  evaluateCenterbridge(resolveCenterbridgeInputs(inputs(over), model));
const status = (r: ReturnType<typeof run>) => Object.fromEntries(r.tests.map((t) => [t.key, t.status]));
const model = (irr: number | null, waltYears: number | null, untrended: number | null = null, stabilized: number | null = null) =>
  ({ returns: { unlevered: { irr, multiple: null } }, rentRoll: { waltYears }, yields: { mtmCapAllIn: untrended, returnOnCostAtExit: stabilized } }) as unknown as ModelSummary;

describe("Centerbridge returns test", () => {
  it("passes a deal that clears every hurdle", () => {
    const r = run();
    expect(status(r)).toEqual({ untrended: "pass", stabilized: "pass", irr: "pass" });
    expect(r.banner).toEqual({ text: "Meets all Centerbridge criteria", tone: "pass", detail: "" });
    expect(r.tests.map((t) => t.varianceBps)).toEqual([25, 30, 140]);
    expect(r.takeaway).toBe("Clears all three hurdles; the thinnest cushion is Untrended Yield on Cost at +25 bps over 7.00%.");
  });

  it("treats exactly-on-target as a pass", () => {
    const r = run({ untrendedYoc: 0.07, stabilizedYoc: 0.075, unleveredIrr: 0.11 });
    expect(r.banner.text).toBe("Meets all Centerbridge criteria");
    expect(r.tests.every((t) => t.varianceBps === 0)).toBe(true);
  });

  it("uses the growth-market targets", () => {
    const r = run({ marketType: "growth", untrendedYoc: 0.0745, stabilizedYoc: 0.077 });
    expect(r.tests[0]).toMatchObject({ target: 0.075, varianceBps: -5, status: "fail" });
    expect(r.tests[1]).toMatchObject({ target: 0.0775, varianceBps: -5, status: "fail" });
  });

  it("flags single-user deals with WALT of 18 months or less as not eligible", () => {
    for (const walt of [18, 12]) {
      const r = run({ waltMonths: walt });
      expect(r.tests[1].status).toBe("not-eligible");
      expect(r.tests[1].note).toMatch(/^Not eligible for single-user test/);
      expect(r.banner).toMatchObject({ text: "Misses 1 of 3", detail: "Stabilized Yield on Cost" });
    }
    expect(run({ waltMonths: 18.5 }).tests[1].status).toBe("pass");
  });

  it("never needs WALT for a lease-up deal", () => {
    for (const walt of [null, 6, 0]) {
      const r = run({ dealType: "lease-up", waltMonths: walt, stabilizedYoc: 0.081 });
      expect(r.tests[1]).toMatchObject({ status: "pass", target: 0.08, missing: [] });
      expect(r.banner.text).toBe("Meets all Centerbridge criteria");
    }
    expect(run({ dealType: "lease-up", stabilizedYoc: 0.079 }).tests[1]).toMatchObject({ status: "fail", varianceBps: -10 });
  });

  it("asks for WALT on single-user deals only", () => {
    const r = run({ waltMonths: null });
    expect(r.tests[1]).toMatchObject({ status: "needs-input", missing: ["WALT at closing"] });
  });

  it("marks blank fields Needs Input", () => {
    const r = run({ marketType: null, dealType: null, untrendedYoc: null, unleveredIrr: null });
    expect(status(r)).toEqual({ untrended: "needs-input", stabilized: "needs-input", irr: "needs-input" });
    expect(r.tests[0].targetText).toBe("7.00% / 7.50%");
  });

  it("counts misses and lists them", () => {
    const r = run({ untrendedYoc: 0.068, unleveredIrr: 0.098 });
    expect(r.banner).toMatchObject({ text: "Misses 2 of 3", detail: "Untrended Yield on Cost, Unlevered IRR" });
    expect(r.takeaway).toBe("Untrended YoC is 20 bps short of 7.00%; Unlevered IRR is 120 bps short of 11.00%.");
  });

  it("fills blank IRR and WALT from the model, and manual entries win", () => {
    const m = model(0.1371, 2.5);
    const filled = resolveCenterbridgeInputs(inputs({ unleveredIrr: null, waltMonths: null }), m);
    expect(filled).toMatchObject({ unleveredIrr: 0.1371, waltMonths: 30 });
    expect(filled.sources.unleveredIrr?.from).toBe("model");
    expect(filled.sources.waltMonths?.from).toBe("model");
    const manual = resolveCenterbridgeInputs(inputs({ unleveredIrr: 0.105, waltMonths: 12 }), m);
    expect(manual).toMatchObject({ unleveredIrr: 0.105, waltMonths: 12 });
    expect(manual.sources.unleveredIrr?.from).toBe("manual");
    expect(evaluateCenterbridge(filled).tests[2].fromModel).toBe(true);
  });

  it("edits only the fields sent, keeping IRR and WALT overrides", () => {
    const saved = inputs({ unleveredIrr: 0.105, waltMonths: 12 });
    const merged = mergeCenterbridgeInputs(saved, { marketType: "growth", dealType: "single-user", untrendedYoc: 0.0755, stabilizedYoc: null });
    expect(merged).toEqual({ ...saved, marketType: "growth", untrendedYoc: 0.0755, stabilizedYoc: null });
  });

  it("writes nothing for a blank edit on a deal with no inputs, but lets saved inputs be cleared", () => {
    const blank = { marketType: null, dealType: null, untrendedYoc: null, stabilizedYoc: null };
    expect(mergeCenterbridgeInputs(null, blank)).toBeNull();
    expect(mergeCenterbridgeInputs(null, undefined)).toBeNull();
    expect(mergeCenterbridgeInputs(inputs({ unleveredIrr: null, waltMonths: null }), blank)).toEqual({ ...blank, waltMonths: null, unleveredIrr: null, goingInYield: null });
    expect(mergeCenterbridgeInputs(null, { ...blank, marketType: "existing" })).toMatchObject({ marketType: "existing", dealType: null });
  });

  it("fills blank yields on cost from the model, and manual entries win", () => {
    const m = model(0.1371, 6, 0.0847, 0.0894);
    const filled = resolveCenterbridgeInputs(inputs({ untrendedYoc: null, stabilizedYoc: null }), m);
    expect(filled).toMatchObject({ untrendedYoc: 0.0847, stabilizedYoc: 0.0894 });
    expect([filled.sources.untrendedYoc?.from, filled.sources.stabilizedYoc?.from]).toEqual(["model", "model"]);
    const r = evaluateCenterbridge(filled);
    expect(r.tests.slice(0, 2).map((t) => [t.status, t.fromModel])).toEqual([["pass", true], ["pass", true]]);
    const manual = resolveCenterbridgeInputs(inputs({ untrendedYoc: 0.069 }), m);
    expect(manual.untrendedYoc).toBe(0.069);
    expect(manual.sources.untrendedYoc?.from).toBe("manual");
    expect(evaluateCenterbridge(manual).tests[0]).toMatchObject({ status: "fail", fromModel: false });
  });

  it("parses posted values as percents or decimals", () => {
    expect(parseCenterbridgeInputs({ marketType: "Growth", dealType: "Lease-up", untrendedYoc: "7.25%", stabilizedYoc: 0.08, waltMonths: "", unleveredIrr: "11", marketProFormaYield: "8.5" }))
      .toEqual({ marketType: "growth", dealType: "lease-up", untrendedYoc: 0.0725, stabilizedYoc: 0.08, waltMonths: null, unleveredIrr: 0.11, goingInYield: null });
    expect(parseCenterbridgeInputs(null).marketType).toBeNull();
  });
});

// ---- Fixtures ---------------------------------------------------------------
// 14555 US-75 (rejected): the 36-month model's own cells.
const FIX_14555: CenterbridgeInputs = {
  marketType: "growth", dealType: "single-user", waltMonths: 77,
  untrendedYoc: 0.06833969585080418,   // Assumptions!J7, MTM Cap Rate vs. All-in Cost
  stabilizedYoc: 0.0772411289817886,   // Assumptions!J8, Yield on Cost at Exit
  unleveredIrr: 0.11926144957542417,   // Assumptions!F5, IRR / Unlevered
  goingInYield: 0.06873230769230769,   // Assumptions!J5, Going-in Cap Rate
};
const PASSING: CenterbridgeInputs = { ...FIX_14555, marketType: "existing", untrendedYoc: 0.0735, stabilizedYoc: 0.0790, unleveredIrr: 0.1250 };
const SHORT_WALT: CenterbridgeInputs = { ...PASSING, waltMonths: 14 };

describe("Centerbridge fixtures", () => {
  it("14555 US-75 misses 2 of 3", () => {
    const r = evaluateCenterbridge(resolveCenterbridgeInputs(FIX_14555, null));
    expect(r.banner).toEqual({ text: "Misses 2 of 3", tone: "fail", detail: "Untrended Yield on Cost, Stabilized Yield on Cost" });
    expect(r.tests.map((t) => [t.key, t.varianceBps, t.status])).toEqual([
      ["untrended", -67, "fail"], ["stabilized", -3, "fail"], ["irr", 93, "pass"]]);
    expect(r.tests[1].target).toBe(0.0775);
    expect(r.takeaway).toBe("Untrended YoC is 67 bps short of 7.50%; Stabilized YoC is 3 bps short of 7.75%.");
    // Going-in yield is informational: shown, never tested or counted.
    expect(r.goingIn.value).toBeCloseTo(0.0687, 4);
    expect(r.tests.some((t) => /going/i.test(t.label))).toBe(false);
  });

  it("a passing deal meets all criteria", () => {
    const r = evaluateCenterbridge(resolveCenterbridgeInputs(PASSING, null));
    expect(r.banner).toEqual({ text: "Meets all Centerbridge criteria", tone: "pass", detail: "" });
    expect(r.misses).toEqual([]);
  });

  it("a passing deal with WALT of 18 months or less misses only the stabilized test", () => {
    const r = evaluateCenterbridge(resolveCenterbridgeInputs(SHORT_WALT, null));
    expect(r.banner).toEqual({ text: "Misses 1 of 3", tone: "fail", detail: "Stabilized Yield on Cost" });
    expect(r.tests.map((t) => t.status)).toEqual(["pass", "not-eligible", "pass"]);
  });

  it("labels model-sourced values with their cells and can switch the untrended basis", () => {
    const trace = {
      mtmAllIn: { ref: "Assumptions!J7", label: "MTM", value: 0.0683 }, stabilizedYoc: { ref: "Assumptions!J8", label: "Yield on Cost at Exit, % Cap Rate", value: 0.0772 },
      unleveredIrr: { ref: "Assumptions!F5", label: "IRR", value: 0.1193 }, goingIn: { ref: "Assumptions!J5", label: "Going-in", value: 0.0687 },
      inPlaceNoi: { ref: "Assumptions!K5", label: "NOI", value: 268056 }, allInBasis: { ref: "Assumptions!L7", label: "Basis", value: 3994750 },
      waltYears: { ref: "'Rent Roll'!K18", label: "WALT", value: 6.416666666666667 },
    };
    const m = { ...model(null, null), yields: {}, totalCost: { amount: 3994750 }, trace } as unknown as ModelSummary;
    const blank = { ...FIX_14555, untrendedYoc: null, stabilizedYoc: null, unleveredIrr: null, goingInYield: null, waltMonths: null };
    const r = resolveCenterbridgeInputs(blank, m);
    expect(r).toMatchObject({ untrendedYoc: 0.0683, stabilizedYoc: 0.0772, unleveredIrr: 0.1193, goingInYield: 0.0687, waltMonths: 77, basis: "mtm-all-in" });
    expect(r.sources.untrendedYoc?.detail).toMatch(/^Assumptions!J7 /);
    expect(r.sources.waltMonths?.detail).toMatch(/^'Rent Roll'!K18 /);
    const inPlace = resolveCenterbridgeInputs(blank, m, "in-place-all-in");
    expect(inPlace.untrendedYoc).toBeCloseTo(268056 / 3994750, 10);
    expect(inPlace.sources.untrendedYoc?.detail).toMatch(/^Assumptions!K5 \/ Assumptions!L7 /);
    expect(evaluateCenterbridge(inPlace).basis).toEqual({ key: "in-place-all-in", label: "In-place NOI / all-in cost" });
  });

  // The real workbook, when present locally (it is not committed).
  const workbook = resolve(process.cwd(), ".scratch/14555.xlsx");
  it.skipIf(!existsSync(workbook))("reads 14555's cells from the workbook and still misses 2 of 3", () => {
    const m = extractModel(openWorkbook(readFileSync(workbook)), "14555.xlsx");
    const r = resolveCenterbridgeInputs({ ...EMPTY_CENTERBRIDGE, marketType: "growth", dealType: "single-user" }, m);
    expect(Object.fromEntries((["untrendedYoc", "stabilizedYoc", "unleveredIrr", "goingInYield", "waltMonths"] as const).map((k) => [k, r.sources[k]?.detail?.split(" (")[0]])))
      .toEqual({ untrendedYoc: "Assumptions!J7", stabilizedYoc: "Assumptions!J8", unleveredIrr: "Assumptions!F5", goingInYield: "Assumptions!J5", waltMonths: "'Rent Roll'!K18" });
    expect(r.waltMonths).toBe(77);
    const e = evaluateCenterbridge(r);
    expect(e.banner.text).toBe("Misses 2 of 3");
    expect(e.tests.map((t) => t.varianceBps)).toEqual([-67, -3, 93]);
  });
});
