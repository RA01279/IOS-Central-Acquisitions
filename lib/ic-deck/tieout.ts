// Tie-out: every number the deck prints on the Executive Summary, Centerbridge
// and Tenant Demand content, set against its source. A model number must match
// the cell found by label (trace.ts) at the precision shown; a form number names
// its field; a canvas number must re-add from the inventory rows. Any mismatch
// fails the build.

import type { ModelTrace, TraceKey } from "./trace";

export interface TieRow {
  slide: string;
  item: string;
  /** As printed on the slide. */
  shown: string;
  /** Where it comes from: a cell ref, a form field, or the canvas dataset. */
  source: string;
  /** The source value formatted the same way; equal to `shown` when it ties. */
  sourceShown: string;
  status: "tied" | "mismatch" | "untraced";
}

export class TieOutError extends Error {
  constructor(public rows: TieRow[]) {
    super(`Tie-out failed: ${rows.filter((r) => r.status === "mismatch").map((r) => `${r.slide} · ${r.item}: slide shows ${r.shown}, ${r.source} is ${r.sourceShown}`).join("; ")}`);
  }
}

export class TieOut {
  rows: TieRow[] = [];
  constructor(private trace: ModelTrace | undefined) {}

  /** A model number, checked against the labeled cell when one was found. */
  cell(slide: string, item: string, shown: string, key: TraceKey, fmt: (v: number) => string) {
    const t = this.trace?.[key];
    if (!t) { this.rows.push({ slide, item, shown, source: `model (no labeled cell for ${key})`, sourceShown: "—", status: "untraced" }); return; }
    const sourceShown = fmt(t.value);
    this.rows.push({ slide, item, shown, source: t.ref, sourceShown, status: sourceShown === shown ? "tied" : "mismatch" });
  }

  /** A number entered on the deal (form field) or computed from one. */
  field(slide: string, item: string, shown: string, source: string, sourceShown = shown) {
    this.rows.push({ slide, item, shown, source, sourceShown, status: sourceShown === shown ? "tied" : "mismatch" });
  }

  get mismatches() { return this.rows.filter((r) => r.status === "mismatch"); }
  get untraced() { return this.rows.filter((r) => r.status === "untraced"); }

  /** Throws when anything printed differs from its source. */
  assert() { if (this.mismatches.length) throw new TieOutError(this.rows); }

  /** Plain-text report, one line per number. */
  lines(): string[] {
    const mark = { tied: "OK      ", mismatch: "MISMATCH", untraced: "UNTRACED" } as const;
    return this.rows.map((r) => `${mark[r.status]} ${r.slide} · ${r.item}: ${r.shown} ← ${r.source}${r.status === "tied" ? "" : ` (${r.sourceShown})`}`);
  }
}
