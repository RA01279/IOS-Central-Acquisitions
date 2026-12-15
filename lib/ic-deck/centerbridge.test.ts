import { describe, expect, it } from "vitest";
import { evaluateCenterbridge, mergeCenterbridgeInputs, parseCenterbridgeInputs, resolveCenterbridgeInputs, type CenterbridgeInputs } from "./centerbridge";
import type { ModelSummary } from "./model";

const inputs = (over: Partial<CenterbridgeInputs> = {}): CenterbridgeInputs => ({
  marketType: "existing", dealType: "single-user", untrendedYoc: 0.0725, stabilizedYoc: 0.078,
  waltMonths: 46, unleveredIrr: 0.124, ...over,
});
const run = (over: Partial<CenterbridgeInputs> = {}, model: ModelSummary | null = null) =>
  evaluateCenterbridge(resolveCenterbridgeInputs(inputs(over), model));
const status = (r: ReturnType<typeof run>) => Object.fromEntries(r.tests.map((t) => [t.key, t.status]));
const model = (irr: number | null, waltYears: number | null, untrended: number | null = null, stabilized: number | null = null) =>
  ({ returns: { unlevered: { irr, multiple: null } }, rentRoll: { waltYears }, yields: { mtmCapAllIn: untrended, returnOnCostAtExit: stabilized } }) as unknown as ModelSummary;
const ONLY_TYPES = { marketType: "existing", dealType: "single-user", untrendedYoc: null, stabilizedYoc: null, waltMonths: null, unleveredIrr: null } as const;

describe("Centerbridge returns test", () => {
  it("has three tests, for this deal only", () => {
    const r = run();
    expect(r.tests.map((t) => t.key)).toEqual(["untrended", "stabilized", "irr"]);
    expect(status(r)).toEqual({ untrended: "pass", stabilized: "pass", irr: "pass" });
    expect(r.banner).toEqual({ text: "Meets all Centerbridge criteria", tone: "pass" });
    expect(r.tests.map((t) => t.varianceBps)).toEqual([25, 30, 140]);
    expect(r.takeaway).toBe("Clears all three hurdles; the thinnest cushion is Untrended Yield on Cost at +25 bps over 7.00%.");
  });

  it("needs only market type and deal type when the model supplies the numbers", () => {
    const r = evaluateCenterbridge(resolveCenterbridgeInputs({ ...ONLY_TYPES }, model(0.1371, 6, 0.0847, 0.0894)));
    expect(status(r)).toEqual({ untrended: "pass", stabilized: "pass", irr: "pass" });
    expect(r.tests.every((t) => t.fromModel)).toBe(true);
    expect(r.banner.text).toBe("Meets all Centerbridge criteria");
  });

  it("ignores a market pro forma yield saved before that test was removed", () => {
    const parsed = parseCenterbridgeInputs({ ...inputs(), marketProFormaYield: 0.07 });
    expect(parsed).not.toHaveProperty("marketProFormaYield");
    expect(evaluateCenterbridge(resolveCenterbridgeInputs(parsed, null)).banner.text).toBe("Meets all Centerbridge criteria");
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
    expect(r.banner.text).toBe("Misses 2 of 3: Untrended Yield on Cost, Stabilized Yield on Cost");
  });

  it("flags single-user deals with WALT of 18 months or less as not eligible", () => {
    for (const walt of [18, 12]) {
      const r = run({ waltMonths: walt });
      expect(r.tests[1].status).toBe("not-eligible");
      expect(r.tests[1].note).toMatch(/^Not eligible for single-user test/);
      expect(r.banner.text).toBe("Misses 1 of 3: Stabilized Yield on Cost");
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
    expect(r.banner).toEqual({ text: "No misses yet · 3 of 3 awaiting input: Untrended Yield on Cost, Stabilized Yield on Cost, Unlevered IRR", tone: "needs-input" });
    expect(r.takeaway).toBe("Needs market type, untrended yield on cost, deal type, unlevered IRR to finish the test.");
  });

  it("counts misses and lists them", () => {
    const r = run({ untrendedYoc: 0.068, unleveredIrr: 0.098 });
    expect(r.banner.text).toBe("Misses 2 of 3: Untrended Yield on Cost, Unlevered IRR");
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

  it("fills blank yields on cost from the model, and manual entries win", () => {
    const m = model(0.1371, 6, 0.0847, 0.0894);
    const filled = resolveCenterbridgeInputs(inputs({ untrendedYoc: null, stabilizedYoc: null }), m);
    expect(filled).toMatchObject({ untrendedYoc: 0.0847, stabilizedYoc: 0.0894 });
    expect([filled.sources.untrendedYoc?.from, filled.sources.stabilizedYoc?.from]).toEqual(["model", "model"]);
    const manual = resolveCenterbridgeInputs(inputs({ untrendedYoc: 0.069 }), m);
    expect(manual.untrendedYoc).toBe(0.069);
    expect(manual.sources.untrendedYoc?.from).toBe("manual");
    expect(evaluateCenterbridge(manual).tests[0]).toMatchObject({ status: "fail", fromModel: false });
  });

  it("edits only the fields sent, keeping the model overrides", () => {
    const saved = inputs({ unleveredIrr: 0.105, waltMonths: 12 });
    const merged = mergeCenterbridgeInputs(saved, { marketType: "growth", dealType: "lease-up" });
    expect(merged).toEqual({ ...saved, marketType: "growth", dealType: "lease-up" });
  });

  it("writes nothing for a blank edit on a deal with no inputs, but lets saved inputs be cleared", () => {
    const blank = { marketType: null, dealType: null };
    expect(mergeCenterbridgeInputs(null, blank)).toBeNull();
    expect(mergeCenterbridgeInputs(null, undefined)).toBeNull();
    expect(mergeCenterbridgeInputs({ marketType: "existing", dealType: "single-user" }, blank)).toMatchObject(blank);
    expect(mergeCenterbridgeInputs(null, { marketType: "existing", dealType: null })).toMatchObject({ marketType: "existing", dealType: null });
  });

  it("parses posted values as percents or decimals", () => {
    expect(parseCenterbridgeInputs({ marketType: "Growth", dealType: "Lease-up", untrendedYoc: "7.25%", stabilizedYoc: 0.08, waltMonths: "", unleveredIrr: "11" }))
      .toEqual({ marketType: "growth", dealType: "lease-up", untrendedYoc: 0.0725, stabilizedYoc: 0.08, waltMonths: null, unleveredIrr: 0.11 });
    expect(parseCenterbridgeInputs(null).marketType).toBeNull();
  });
});
