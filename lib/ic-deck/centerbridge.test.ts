import { describe, expect, it } from "vitest";
import { evaluateCenterbridge, mergeCenterbridgeInputs, parseCenterbridgeInputs, resolveCenterbridgeInputs, type CenterbridgeInputs } from "./centerbridge";
import type { ModelSummary } from "./model";

const inputs = (over: Partial<CenterbridgeInputs> = {}): CenterbridgeInputs => ({
  marketType: "existing", dealType: "single-user", untrendedYoc: 0.0725, stabilizedYoc: 0.078,
  waltMonths: 46, unleveredIrr: 0.124, marketProFormaYield: 0.0835, ...over,
});
const run = (over: Partial<CenterbridgeInputs> = {}, model: ModelSummary | null = null) =>
  evaluateCenterbridge(resolveCenterbridgeInputs(inputs(over), model));
const status = (r: ReturnType<typeof run>) => Object.fromEntries(r.tests.map((t) => [t.key, t.status]));
const model = (irr: number | null, waltYears: number | null, untrended: number | null = null, stabilized: number | null = null) =>
  ({ returns: { unlevered: { irr, multiple: null } }, rentRoll: { waltYears }, yields: { mtmCapAllIn: untrended, returnOnCostAtExit: stabilized } }) as unknown as ModelSummary;

describe("Centerbridge returns test", () => {
  it("passes a deal that clears every hurdle", () => {
    const r = run();
    expect(status(r)).toEqual({ untrended: "pass", stabilized: "pass", irr: "pass", market: "pass" });
    expect(r.banner).toEqual({ text: "Meets all Centerbridge criteria", tone: "pass" });
    expect(r.tests.map((t) => t.varianceBps)).toEqual([25, 30, 140, 35]);
    expect(r.takeaway).toBe("Clears all four hurdles; the thinnest cushion is Untrended Yield on Cost at +25 bps over 7.00%.");
  });

  it("treats exactly-on-target as a pass", () => {
    const r = run({ untrendedYoc: 0.07, stabilizedYoc: 0.075, unleveredIrr: 0.11, marketProFormaYield: 0.08 });
    expect(r.banner.text).toBe("Meets all Centerbridge criteria");
    expect(r.tests.every((t) => t.varianceBps === 0)).toBe(true);
  });

  it("uses the growth-market targets", () => {
    const r = run({ marketType: "growth", untrendedYoc: 0.0745, stabilizedYoc: 0.077 });
    expect(r.tests[0]).toMatchObject({ target: 0.075, varianceBps: -5, status: "fail" });
    expect(r.tests[1]).toMatchObject({ target: 0.0775, varianceBps: -5, status: "fail" });
  });

  it("fails every yield test when only the market pro forma yield misses (Footnote 1)", () => {
    const r = run({ marketProFormaYield: 0.076 });
    expect(r.tests.slice(0, 2).map((t) => t.dealLevel)).toEqual(["pass", "pass"]);
    expect(status(r)).toEqual({ untrended: "fail", stabilized: "fail", irr: "pass", market: "fail" });
    expect(r.banner).toEqual({ text: "Misses 3 of 4: Untrended Yield on Cost, Stabilized Yield on Cost, Market Pro Forma Yield", tone: "fail" });
    expect(r.tests[0].note).toMatch(/does not count: market pro forma yield 7\.60% is below 8\.00% \(Footnote 1\)/);
    expect(r.takeaway).toBe("Both deal-level yields clear their targets, but the market pro forma yield of 7.60% is 40 bps under 8.00%, so the yield tests do not count (Footnote 1).");
  });

  it("holds a deal-level yield pass as Needs Input until the market yield is entered", () => {
    const r = run({ marketProFormaYield: null });
    expect(status(r)).toEqual({ untrended: "needs-input", stabilized: "needs-input", irr: "pass", market: "needs-input" });
    expect(r.banner).toEqual({ text: "No misses yet · 3 of 4 awaiting input: Untrended Yield on Cost, Stabilized Yield on Cost, Market Pro Forma Yield", tone: "needs-input" });
    expect(r.takeaway).toBe("Needs market pro forma yield to finish the test.");
  });

  it("flags single-user deals with WALT of 18 months or less as not eligible", () => {
    for (const walt of [18, 12]) {
      const r = run({ waltMonths: walt });
      expect(r.tests[1].status).toBe("not-eligible");
      expect(r.tests[1].note).toMatch(/^Not eligible for single-user test/);
      expect(r.banner.text).toBe("Misses 1 of 4: Stabilized Yield on Cost");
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
    expect(status(r)).toEqual({ untrended: "needs-input", stabilized: "needs-input", irr: "needs-input", market: "pass" });
    expect(r.tests[0].targetText).toBe("7.00% / 7.50%");
  });

  it("counts misses and lists them", () => {
    const r = run({ untrendedYoc: 0.068, unleveredIrr: 0.098 });
    expect(r.banner.text).toBe("Misses 2 of 4: Untrended Yield on Cost, Unlevered IRR");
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
    const merged = mergeCenterbridgeInputs(saved, { marketType: "growth", dealType: "single-user", untrendedYoc: 0.0755, stabilizedYoc: null, marketProFormaYield: 0.081 });
    expect(merged).toEqual({ ...saved, marketType: "growth", untrendedYoc: 0.0755, stabilizedYoc: null, marketProFormaYield: 0.081 });
  });

  it("writes nothing for a blank edit on a deal with no inputs, but lets saved inputs be cleared", () => {
    const blank = { marketType: null, dealType: null, untrendedYoc: null, stabilizedYoc: null, marketProFormaYield: null };
    expect(mergeCenterbridgeInputs(null, blank)).toBeNull();
    expect(mergeCenterbridgeInputs(null, undefined)).toBeNull();
    expect(mergeCenterbridgeInputs(inputs({ unleveredIrr: null, waltMonths: null }), blank)).toEqual({ ...blank, waltMonths: null, unleveredIrr: null });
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
    expect(parseCenterbridgeInputs({ marketType: "Growth", dealType: "Lease-up", untrendedYoc: "7.25%", stabilizedYoc: 0.08, waltMonths: "", unleveredIrr: "11", marketProFormaYield: "abc" }))
      .toEqual({ marketType: "growth", dealType: "lease-up", untrendedYoc: 0.0725, stabilizedYoc: 0.08, waltMonths: null, unleveredIrr: 0.11, marketProFormaYield: null });
    expect(parseCenterbridgeInputs(null).marketType).toBeNull();
  });
});
