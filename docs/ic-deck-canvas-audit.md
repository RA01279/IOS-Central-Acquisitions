# IC deck market canvas: data audit (2026-12-21)

The market canvas slides (tables, occupancy, tenancy and ownership maps) and the
Tenant Demand paragraph read the Dalfen IOS inventory on ArcGIS (`lib/ic-deck/canvas.ts`).
This audit checks that data against an independent source and records the rules the deck
now applies. The scripts are in `.scratch/canvas-audit.mts`, `canvas-checks.cjs`,
`canvas-owner.cjs` and `canvas-sample.mts` (not committed).

## Coverage and staleness

| Layer | Data last edited | Item modified |
|---|---|---|
| South Central IOS (Houston) | 2026-09-16 | 2026-10-22 |
| Central / Southeast / West / Northeast | see `canvas-diag.mts` | 2026-09-09 / 2025-08-29 / 2025-05-28 / 2024-08-12 |

- The deck used to print the item's *modified* date. That date moves with metadata edits, so
  it overstated freshness by five weeks. It now prints the layer's last **data** edit.
- The per-site fields `Status`, `Notes (Status)` and `Date of last status update` are blank
  on all 648 records checked. No site carries its own verification date, so a site's
  occupancy may be older than the layer date. The deck says so in the slide's data-checks line.
- There is no inventory within 15 miles of 14555 (Van Alstyne, TX) in any layer. That deck
  shows the canvas placeholders.

## 20-site sample against the county appraisal roll

Ten seeded-random sites within 5 miles each of Tanner Rd and Lathrop St (Houston) were
checked against the parcel under each point, using Hopper's `lookupParcel`, which reads the
county appraisal roll. Occupancy cannot be checked this way; it needs imagery or a visit.

| # | Site | Inventory acres / owner (tag) | County roll acres / owner | Result |
|---|---|---|---|---|
| 1 | 10646 W Little York Rd | 2.42 / CWF Restoration (User) | 12.81 / Prologis USLV SubREIT 1 LLC | Owner wrong (the tenant is listed); the point is on a 12.8 ac Prologis parcel |
| 2 | 1467 Brittmoore Rd | 2.28 / DTK Facility Services (Inst.) | 2.29 / DTK Brittmoore LLC | Acres OK; owner-occupier tagged Institutional |
| 3 | 6718 Northwinds Dr | 1.09 / Riley MDT Holdings LP (User) | 1.04 / same | OK |
| 4 | 1600 Brittmoore Rd | 7.18 / US Living Corporate Office Houston LLC (Inst.) | 7.19 / same | Acres and owner OK; tag debatable |
| 5 | 11240 Brittmoore Park Dr | 1.02 / LS Petrochem Equipment Corp (User) | 1.02 / same | OK |
| 6 | 12502 Taylor Rd | 5.00 / Deboer Family Living Trust (User) | 5.02 / withheld | Acres OK; owner can't be checked |
| 7 | 11927 FM-529 | 39.01 / Texas Development Company (Inst.) | 2.04 / 529 #38 Ltd | Acres wrong (19x); a second record at the same address has 8.73 ac |
| 8 | 7131 Jackrabbit Rd | 1.00 / Dick Monte N & Betty (User) | 1.00 / same | OK |
| 9 | 12424 Taylor Rd | 1.42 / City of Jersey Village (User) | 1.42 / Agrohansa Inc | Owner wrong |
| 10 | 6410 Langfield Rd | 3.27 / HOU IND 2 LLC (Inst.) | 3.28 / same | OK |
| 11 | 5312 E Houston Rd | 1.16 / Clinton 786 Business Inc (User) | 0.14 / same (5314) | Owner OK; acres unconfirmed (point is on a small adjoining parcel) |
| 12 | 4040 Gulf Fwy | 3.14 / Pamela McKellop (User) | 3.19 / Wholesale Electric Supply | Owner wrong (a contact name is listed) |
| 13 | 2505 Galveston Rd | 1.14 / Heavy Crane & Rigging Inc (Inst.) | 1.12 / same | Acres OK; owner-occupier tagged Institutional |
| 14 | 5618 E Houston Rd | 2.00 / Oxford Plaza (User) | 0.57 / withheld | Acres unconfirmed |
| 15 | 7920 East Fwy | 2.12 / Cook Charles W (User) | 2.22 / same | OK |
| 16 | 6855 North Loop E | 50.00 / Performance Truck (User) | 4.43 / Sunbelt Houston Properties | Acres wrong (11x); owner wrong |
| 17 | 3611 N McCarty | 2.88 / Garland Holdings LLC (User) | 2.85 / same | OK |
| 18 | 8700 Market St | 4.24 / Market Street Recycling LLC (User) | 4.27 / same | OK |
| 19 | 5000 Gulf Fwy | 29.65 / University of Houston (User) | 34.92 / University of Houston System | Acres 15% low; public owner tagged User (now Other by rule) |
| 20 | 4513 Oates Rd | 14.77 / Roadmaster Trucking Holding Co LLC (Inst.) | 14.96 / same | Acres OK; owner-occupier tagged Institutional |

**Error rate.** 8 of 20 sites (40%) have a confirmed material error: #1, 2, 7, 9, 12, 13, 16, 20.
That counts a wrong owner name, acreage off by more than 2x, or an owner-occupier tagged
Institutional. Two more (#11, #14) have acreage the roll does not confirm, which may be
multi-parcel sites. One (#19) is 15% low. Owner names are wrong on 4 of 18 checkable sites
(22%); in those cases the inventory often holds the tenant or a contact person. Acreage within
10% of the roll: 14 of 20.

What this means for the deck: counts and the tenant-use mix are usable as context. The
owner-type split is weak; treat it as indicative. Per-site acreage is right in most cases, but a
few large errors (39 ac and 50 ac records) move the gross-acre totals and the mean/std. dev.

## Internal checks (all records within 5 miles)

| Check | Tanner (359) | Lathrop (289) |
|---|---|---|
| Records sharing a street address with another | 12 (6 pairs) | 20 |
| Same owner name tagged both User and Institutional | 4 (e.g. Texas Development Co: 15 I / 9 U) | 4 (e.g. Port of Houston Authority) |
| Owner type re-read by the rule below | 3 (2 public, 1 REIT) | 14 (13 public, 1 REIT) |
| Verified occupancy vs. occupied acres in conflict | 0 | 0 (one Leased record has 0 acres of land) |
| `Percent_Leased` vs. verified occupancy in conflict | 11 | 20 |
| Lat/long fields vs. map point more than 200 m apart | 0 of 180 | 0 of 150 |
| Land SF vs. acres mismatch | 0 | 0 |

- Same-address records have different acreage and building area. They may be separate parcels,
  so they are counted, not merged. The deck prints the count.
- `Percent_Leased` is unreliable (it is 100 on "Vacant" records) and the deck does not use it.
  Vacancy comes from occupied acreage, which agrees with verified occupancy.

## Rules the deck applies

- **Occupancy**: the inventory's verified occupancy (Leased / Vacant / Partially Leased). Blank or
  other values count as Other. Vacancy % is 1 − occupied acres / gross acres, over records with
  occupied acres.
- **Tenant use**: the inventory's tag; blank counts as Other.
- **Owner type** (`ownerTypeOf` in `canvas.ts`): the inventory's User / Institutional Owner tag,
  except an owner of record named as a public body (city/county/state of, ISD, public schools,
  university, college, port, TxDOT, housing or transit authority) counts as **Other**, and a REIT
  or named institutional landlord (Prologis, Link, Blackstone, Rexford, EastGroup, Brookfield, …)
  counts as **Institutional Owner**. Names that are LLCs, LPs or Ltds are never read as public.
  Blank counts as Other. The rule reads only the recorded name and never looks an owner up. It
  cannot fix owner-occupiers tagged Institutional (#2, #13, #20). Fixing those needs the inventory
  owner to re-tag them, or a county lookup per site (about 360 lookups per deck).
- **Every canvas slide** shows the layer, the data-edit date, the property count and the radius. The
  table slide adds a data-checks line. The ownership map states the owner rule.

## Recommended fixes in the inventory (data owner)

1. Fill `Date of last status update` when a site's occupancy is verified.
2. Re-tag owner-occupiers that are tagged Institutional, and make one owner's tag consistent across sites.
3. Put the owner of record in `True_Owner_Name`, not the tenant or a contact.
4. Review the 6–10 same-address groups and the 39 ac / 50 ac records flagged above.
