import { describe, expect, it } from "vitest";
import { TieOut, TieOutError } from "./tieout";

const trace = { leveredIrr: { ref: "Assumptions!G5", label: "IRR, Levered column", value: 0.18913 } };
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

describe("TieOut", () => {
  it("ties a printed number to its cell at the precision shown", () => {
    const t = new TieOut(trace);
    t.cell("ES", "GLIRR", "18.91%", "leveredIrr", pct);
    expect(t.rows[0]).toMatchObject({ source: "Assumptions!G5", status: "tied" });
    expect(() => t.assert()).not.toThrow();
    expect(t.lines()[0]).toBe("OK       ES · GLIRR: 18.91% ← Assumptions!G5");
  });

  it("fails the build when the slide and the cell disagree", () => {
    const t = new TieOut(trace);
    t.cell("ES", "GLIRR", "20.89%", "leveredIrr", pct);
    expect(() => t.assert()).toThrow(TieOutError);
    expect(() => t.assert()).toThrow("ES · GLIRR: slide shows 20.89%, Assumptions!G5 is 18.91%");
  });

  it("marks a number with no labeled cell as untraced, not tied", () => {
    const t = new TieOut({});
    t.cell("ES", "GLIRR", "18.91%", "leveredIrr", pct);
    expect(t.untraced).toHaveLength(1);
    expect(() => t.assert()).not.toThrow();
  });

  it("checks form and computed values against their recomputation", () => {
    const t = new TieOut(undefined);
    t.field("CB", "variance", "−67 bps", "deal − target", "−67 bps");
    t.field("TD", "sites", "289", "sum of rows", "288");
    expect(t.mismatches.map((r) => r.item)).toEqual(["sites"]);
  });
});
