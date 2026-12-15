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
