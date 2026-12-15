import { describe, it, expect } from "vitest";
import { zoningState } from "./form-inputs";

describe("zoningState", () => {
  it("is unconfirmed when nothing is entered", () => {
    expect(zoningState(null)).toMatchObject({ confirmed: false, why: "not marked confirmed on the deal" });
  });
  it("needs a source to count as confirmed", () => {
    expect(zoningState({ status: "confirmed", district: "I-2" }).confirmed).toBe(false);
    expect(zoningState({ status: "confirmed", district: "I-2", source: " " }).why).toMatch(/no source/);
  });
  it("needs a district or permitted-use text", () => {
    expect(zoningState({ status: "confirmed", source: "City letter 3/1" }).why).toMatch(/no district/);
  });
  it("is confirmed with status, text and source", () => {
    expect(zoningState({ status: "confirmed", district: "I-2", text: "Outdoor storage permitted by right", source: "Code §4.2" }))
      .toMatchObject({ confirmed: true, district: "I-2", source: "Code §4.2", why: null });
  });
  it("keeps entered text but stays unconfirmed when status is unconfirmed", () => {
    expect(zoningState({ status: "unconfirmed", district: "I-2", source: "x" })).toMatchObject({ confirmed: false, district: "I-2" });
  });
});

import { ddBudget, parseFormInputs, mergeFormInputs } from "./form-inputs";
describe("ddBudget", () => {
  const f = { ddBudgetTotal: 75000, ddBudgetLines: [{ label: "Phase I ESA", amount: 3500 }, { label: "Legal", amount: 40000 }, { label: "Title & survey", amount: null }], initialDeposit: 100000, additionalDeposit: 50000 };
  it("plugs contingency to the total and splits every row 5 / 95", () => {
    const b = ddBudget(f);
    expect(b.lines.map((l) => l.label)).toEqual(["Phase I ESA", "Legal", "Contingency"]);
    expect(b.lines[2]).toEqual({ label: "Contingency", total: 31500, dalfen: 1575, partner: 29925 });
    expect(b.total).toEqual({ label: "Total", total: 75000, dalfen: 3750, partner: 71250 });
    expect(b.lines.reduce((s, l) => s + l.total!, 0)).toBe(75000);
    expect(b.deposits[0]).toEqual({ label: "Initial deposit", total: 100000, dalfen: 5000, partner: 95000 });
    expect(b.depositTotal.total).toBe(150000);
    expect(b.problems).toEqual([]);
  });
  it("flags quotes above the total and a missing total", () => {
    expect(ddBudget({ ...f, ddBudgetTotal: 40000 }).problems[0]).toMatch(/exceed the total budget .* by 3,500/);
    expect(ddBudget({ ...f, ddBudgetTotal: null }).lines.at(-1)!.total).toBeNull();
    expect(ddBudget({ ...f, ddBudgetTotal: null }).problems[0]).toMatch(/No total/);
  });
  it("falls back to the LOI deposit", () => {
    const b = ddBudget({ ddBudgetTotal: 1000 }, 25000);
    expect(b.deposits).toHaveLength(1);
    expect(b.deposits[0].dalfen).toBe(1250);
    expect(b.depositSource).toBe("LOI terms");
  });
  it("parses and merges form bodies", () => {
    expect(parseFormInputs({ ddBudgetTotal: "$75,000", ddBudgetLines: [{ label: " ", amount: 1 }, { label: "Legal", amount: "-5" }], zoning: { status: "bogus", district: " I-2 " } }))
      .toEqual({ zoning: { status: "unconfirmed", district: "I-2", text: null, source: null }, ddBudgetTotal: 75000, ddBudgetLines: [{ label: "Legal", amount: null }], initialDeposit: null, additionalDeposit: null });
    expect(mergeFormInputs({ ddBudgetTotal: 5, initialDeposit: 9 }, { initialDeposit: 10 })).toMatchObject({ ddBudgetTotal: 5, initialDeposit: 10 });
  });
});
