import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildScenarioSpec, scenarioTables, holdId, rentId, caseWarnings, CAP_STEPS_BPS, type ScenarioInputs, type ScenarioRun, type OutputKey } from "./scenarios";
import type { ModelTrace } from "./trace";

const inputs: ScenarioInputs = {
  hold: { refs: ["'Pro Forma'!D151", "'Pro Forma'!C154"], base: 36 },
  exitCap: { ref: "'Pro Forma'!F168", base: 0.065 },
  caseSwitch: { ref: "'Pro Forma'!B7", value: "Base Case" },
  cases: [{ name: "Base Case", tenant: "United Rentals", area: 13000, marketRent: 1.75 }, { name: "Upside", tenant: "EquipmentShare.com Inc", area: 90000, marketRent: 7.2 }],
  rentCases: [], staleCases: ["Upside"],
};
const cell = (ref: string, value: number) => ({ ref, label: ref, value });
const trace: ModelTrace = {
  leveredIrr: cell("Assumptions!G5", 0.18913), leveredMultiple: cell("Assumptions!G7", 1.6553), lpIrr: cell("Assumptions!E5", 0.16613), lpMultiple: cell("Assumptions!E7", 1.5678),
  unleveredIrr: cell("Assumptions!F5", 0.11926), mtmAllIn: cell("Assumptions!J7", 0.06834), stabilizedYoc: cell("Assumptions!J8", 0.07724), waltYears: cell("'Rent Roll'!K18", 6.4167),
};
const base: Record<OutputKey, number> = { dealIrr: 0.18913, dealEm: 1.6553, lpIrr: 0.16613, lpEm: 1.5678, unleveredIrr: 0.11926, untrendedYoc: 0.06834, stabilizedYoc: 0.07724, waltYears: 6.4167 };
const run = (over: (id: string, o: Record<OutputKey, number>) => Record<OutputKey, number> = (_, o) => o, ids?: string[]): ScenarioRun => ({
  version: 1, engine: "Excel 16.0", base: { saved: base, recalculated: base },
  results: (ids ?? buildScenarioSpec(inputs, trace).spec!.scenarios.map((s) => s.id)).map((id) => ({ id, outputs: over(id, { ...base }) })),
});

describe("required sensitivities", () => {
  it("writes a spec of the model's own inputs and a 3 x 5 hold grid", () => {
    const { spec } = buildScenarioSpec(inputs, trace);
    expect(spec!.inputs).toEqual({ hold: ["'Pro Forma'!D151", "'Pro Forma'!C154"], exitCap: ["'Pro Forma'!F168"] });
    expect(spec!.outputs.dealIrr).toBe("Assumptions!G5");
    expect(spec!.scenarios.map((s) => s.id).slice(0, 5)).toEqual(["h24_cm50", "h24_cm25", "h24_c0", "h24_cp25", "h24_cp50"]);
    expect(spec!.scenarios).toHaveLength(15);
    expect(spec!.scenarios.find((s) => s.id === "h48_cp25")!.set).toEqual({ hold: 48, exitCap: 0.0675 });
    expect(spec!.caseSlot).toBeUndefined();
  });

  it("adds rent cases only for ARGUS rent runs in the workbook, swapped through the case slot", () => {
    const withRent = { ...inputs, rentCases: [{ name: "Rent -10%", pct: -10 }, { name: "Rent +10%", pct: 10 }] };
    const { spec } = buildScenarioSpec(withRent, trace);
    expect(spec!.scenarios.filter((s) => s.id.startsWith("r")).map((s) => s.id)).toEqual(CAP_STEPS_BPS.map((b) => rentId(-10, b)).concat(CAP_STEPS_BPS.map((b) => rentId(10, b))));
    expect(spec!.scenarios.find((s) => s.id === "rm10_c0")!.set).toEqual({ case: "Rent -10%", exitCap: 0.065 });
    expect(spec!.caseSlot).toEqual({ switch: "'Pro Forma'!B7", slot: "Upside", prefixes: ["Argus - ", "Lease Audit - ", "MLA - "] });
  });

  it("refuses a model without labeled hold or exit cap inputs", () => {
    expect(buildScenarioSpec({ ...inputs, exitCap: null }, trace)).toEqual({ spec: null, why: expect.stringMatching(/Exit Cap/) });
  });

  it("builds the tables and a Centerbridge column per row", () => {
    const t = scenarioTables(inputs, run((id, o) => (id.startsWith("h48") ? { ...o, stabilizedYoc: 0.0803 } : o)), trace,
      { marketType: "growth", dealType: "single-user", untrendedYoc: null, stabilizedYoc: null, waltMonths: null, unleveredIrr: null, goingInYield: null });
    expect(t.problems).toEqual([]);
    expect(t.hold.rows.map((r) => [r.label, r.base, r.centerbridge.text])).toEqual([["24 months", false, "Misses 2 of 3"], ["36 months", true, "Misses 2 of 3"], ["48 months", false, "Misses 1 of 3"]]);
    expect(t.hold.caps.map((c) => c.label)).toEqual(["6.00%", "6.25%", "6.50%", "6.75%", "7.00%"]);
    expect(t.rent).toBeNull();
    expect(t.missingRent).toEqual([-10, -5, 5, 10]);
  });

  it("fails when the base case does not reproduce the model within 1 bp", () => {
    const t = scenarioTables(inputs, run((id, o) => (id === holdId(36, 0) ? { ...o, dealIrr: o.dealIrr + 0.0002 } : o)), trace, null);
    expect(t.problems.join(" ")).toMatch(/Base-case scenario dealIrr is 18\.93% but Assumptions!G5 is 18\.91%/);
    const drift = run(); drift.base.recalculated = { ...base, lpIrr: base.lpIrr + 0.0003 };
    expect(scenarioTables(inputs, drift, trace, null).problems.join(" ")).toMatch(/did not reproduce within 1 bp: lpIrr/);
  });

  it("fails on a run from a different model or with scenarios missing", () => {
    const other = run(); other.base.saved = { ...base, dealIrr: 0.21 };
    expect(scenarioTables(inputs, other, trace, null).problems.join(" ")).toMatch(/different model/);
    expect(scenarioTables(inputs, run(undefined, ["h36_c0"]), trace, null).problems.join(" ")).toMatch(/missing 14 scenario/);
  });

  it("flags ARGUS case tabs left over from another property", () => {
    expect(caseWarnings(inputs)[0]).toMatch(/"Argus - Upside" tab is a different property \(EquipmentShare\.com Inc, 90,000 SF\) from the base run \(United Rentals, 13,000 SF\)/);
  });

  const workbook = resolve(process.cwd(), ".scratch/14555.xlsx");
  it.skipIf(!existsSync(workbook))("finds 14555's inputs by label", async () => {
    const { openWorkbook } = await import("./xlsx-lite");
    const { findScenarioInputs } = await import("./scenarios");
    const found = findScenarioInputs(openWorkbook(readFileSync(workbook)));
    expect(found.hold).toEqual({ refs: ["'Pro Forma'!D151", "'Pro Forma'!C154"], base: 36 });
    expect(found.exitCap).toEqual({ ref: "'Pro Forma'!F168", base: 0.065 });
    expect(found.staleCases).toEqual(["Upside", "Downside"]);
    expect(found.rentCases).toEqual([]);
  });
});
