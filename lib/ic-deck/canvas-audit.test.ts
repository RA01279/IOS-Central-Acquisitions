import { describe, expect, it } from "vitest";
import { ownerTypeOf, canvasAudit, type AuditRecord } from "./canvas";

describe("market canvas owner rule", () => {
  it("keeps the inventory's tag for private owners", () => {
    expect(ownerTypeOf("User", "RILEY MDT HOLDINGS LP").type).toBe("User");
    expect(ownerTypeOf("Institutional Owner", "HOU IND 2 LLC").type).toBe("Institutional Owner");
    expect(ownerTypeOf(null, "ANYONE").type).toBe("Other");
  });
  it("reads public bodies as Other, without catching private names that contain the words", () => {
    for (const n of ["CITY OF HOUSTON", "University of Houston", "PORT OF HOUSTON AUTHORITY", "SPRING BRANCH ISD", "YES PREP PUBLIC SCHOOLS INC"]) expect(ownerTypeOf("User", n)).toEqual({ type: "Other", changed: "public" });
    for (const n of ["BRITTMOORE FOUNDERS DISTRICT LLC", "B J SERVICES CO USA", "IGLESIA CRISTIANA PENA DE, CITY OF HOUSTON", "UNIVERSITY PARK HOLDINGS LLC"]) expect(ownerTypeOf("User", n).changed).toBeNull();
  });
  it("reads REITs and named institutions as Institutional Owner", () => {
    expect(ownerTypeOf("User", "Prologis, Inc.")).toEqual({ type: "Institutional Owner", changed: "institutional" });
    expect(ownerTypeOf("User", "Fortress Net Lease REIT").type).toBe("Institutional Owner");
    expect(ownerTypeOf("User", "Deboer Family Living Trust\nARMEN'S SOLUTIONS LLC").type).toBe("User");
  });
});

describe("market canvas audit", () => {
  const r = (o: Partial<AuditRecord>): AuditRecord => ({ address: null, ownerName: null, ownerTag: "User", occupancy: "Leased", acres: 2, occupiedAcres: 2, ...o });
  it("counts duplicates, conflicts, mixed tags and re-read owner types", () => {
    const a = canvasAudit([
      r({ address: "6410 Langfield Rd", ownerName: "TEXAS DEVELOPMENT COMPANY", ownerTag: "User" }),
      r({ address: "6410  LANGFIELD RD.", ownerName: "Texas Development Company", ownerTag: "Institutional Owner" }),
      r({ address: "1 Main St", occupancy: "Vacant", occupiedAcres: 1 }),
      r({ address: "2 Main St", occupancy: "Leased", occupiedAcres: 0 }),
      r({ address: "1302 Maury St", occupancy: "Leased", acres: 0, occupiedAcres: 0 }),
      r({ address: "3 Main St", ownerName: "City of Houston", ownerTag: "Institutional Owner" }),
    ], "data");
    expect(a).toEqual({ reclassified: { public: 1, institutional: 0 }, mixedOwnerTags: ["TEXAS DEVELOPMENT COMPANY"], duplicateAddresses: 2, occupancyConflicts: 2, dateBasis: "data" });
  });
});
