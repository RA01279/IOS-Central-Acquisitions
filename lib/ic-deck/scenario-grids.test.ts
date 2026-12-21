import { describe, expect, it } from "vitest";
import { priceGrids, gridText, buildScenarioSpec, type ScenarioInputs, type ScenarioRun } from "./scenarios";

const at = { sheet: "Pro Forma", headerRow: 205, keyCol: 2, firstCol: 3, rows: 2, cols: 2 };
const prices = [2300000, 2400000], caps = [0.065, 0.0675];
const inputs: ScenarioInputs = {
  hold: { refs: ["'Pro Forma'!D151", "'Pro Forma'!C154"], base: 60 }, exitCap: { ref: "'Pro Forma'!F168", base: 0.0675 },
  caseSwitch: null, cases: [], rentCases: [], staleCases: [], grids: { deal: at, lp: { ...at, headerRow: 217 }, prices, caps },
};
const base = { dealIrr: 0.25341, dealEm: 2.9312, lpIrr: 0.21683, lpEm: 2.5471 };
const other = { dealIrr: 0.27, dealEm: 3.1, lpIrr: 0.23, lpEm: 2.7 };
const run = (baseCell = base): ScenarioRun => ({
  version: 1, engine: "Excel 16.0", base: { saved: base, recalculated: base }, results: [],
  grids: [
    { hold: 60, prices, caps, cells: [[other, other], [other, baseCell]] },
    { hold: 36, prices, caps, cells: [[other, other], [other, { dealIrr: 0.297, dealEm: 2.21, lpIrr: 0.2446, lpEm: 1.95 }]] },
  ],
});
const trace = { leveredIrr: { ref: "A!G5", label: "", value: 0 }, leveredMultiple: { ref: "A!G7", label: "", value: 0 }, lpIrr: { ref: "A!E5", label: "", value: 0 }, lpMultiple: { ref: "A!E7", label: "", value: 0 } } as any;

describe("price × exit cap grids recalculated in Excel", () => {
  it("asks for the base hold and the other of 60 / 36 months, on the model's own axis", () => {
    expect(buildScenarioSpec(inputs, trace).spec!.grids).toEqual({ holds: [60, 36], deal: at, lp: { ...at, headerRow: 217 }, prices, caps });
    expect(buildScenarioSpec({ ...inputs, hold: { ...inputs.hold!, base: 36 } }, trace).spec!.grids!.holds).toEqual([36, 60]);
  });
  it("writes cells the way the template does", () => expect(gridText(0.25341, 2.9312)).toBe("25.3% / 2.9x"));
  it("builds deal and LP tables for both holds when the base cell is the model", () => {
    const problems: string[] = [];
    const g = priceGrids(inputs, run(), problems, 2400000)!;
    expect(problems).toEqual([]);
    expect([g.base.months, g.alternate!.months]).toEqual([60, 36]);
    expect(g.base.deal.rows[1]).toEqual({ key: 2400000, cells: ["27.0% / 3.1x", "25.3% / 2.9x"] });
    expect(g.base.lp.rows[1].cells[1]).toBe("21.7% / 2.5x");
    expect(g.alternate!.deal.rows[1].cells[1]).toBe("29.7% / 2.2x");
  });
  it("fails when the base cell is off by more than 1 bp, the price is missing, or cells are blank", () => {
    const p1: string[] = [];
    priceGrids(inputs, run({ ...base, dealIrr: 0.429 }), p1, 2400000);
    expect(p1.join(" ")).toMatch(/base cell dealIrr is 0\.429 but the model's base case is 0\.25341/);
    const p2: string[] = [];
    priceGrids(inputs, run(), p2, 2500000);
    expect(p2.join(" ")).toMatch(/no cell at the model's price/);
    const p3: string[] = [];
    priceGrids(inputs, run({ ...base, lpEm: null as any }), p3, 2400000);
    expect(p3.join(" ")).toMatch(/60-month price × exit cap grid is incomplete \(1 cell/);
  });
});
