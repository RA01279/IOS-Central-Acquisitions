# IC deck from the acquisition model

On a deal page, **IC Deck — Executive Summary** builds the 23-slide executive summary in the Golden Spike v2 order and Dalfen template.

1. Choose the current UW workbook (`.xlsx`/`.xlsm`). It is read in the browser; only the extracted figures are sent to Hopper.
2. Review the headline numbers and **model checks**.
3. Download the `.pptx`. All text and tables are editable.

## Where each slide's content comes from

| Source | Slides |
|---|---|
| Model, cached values as Excel last calculated (visible tabs only: ES Summary, Pro Forma, Market Leasing Summary, Rent Roll, Memo Pro Forma) | Exec summary metrics and tables, Model, Market leasing assumptions, Cash flow, Sensitivities |
| Hopper deal record and saved LOI terms | Deal status, Pursuit terms, DD budget deposit |
| Hopper comps (confirmed, ranked like the deal page: 15 mi, 24 months, top 10) | Lease comps, Sale comps (+ maps) |
| Hopper owned assets within 50 mi | Portfolio context and summary |
| Google Static Maps of the recorded pin | Cover, location, aerials, comp and portfolio maps |
| IC deck narrative agent (optional, below) | Location highlights, zoning, tenant overview, market — tagged "Agent draft — verify", sources in notes |
| Dalfen ArcGIS IOS inventory (below) | Market canvas tables and maps |
| Not available to Hopper: left as orange `[Analyst: …]` text or grey "Exhibit needed" boxes | Anything the agent could not source, photos, DD costs |

Values are found by row label, not cell address, so they survive inserted rows. Nothing is recalculated except labelled display arithmetic (PSF, coverage).

## Automatic drafts

Every UW upload builds the deck from the saved workbook and files it in the deal's Documents (`… - Exec Summary v{N} (auto draft).pptx`). If the uploader's Hopper helper is running, IC research is queued too; when it finishes, the deck is rebuilt as `(auto draft, researched)`. The helper copies each new deck to `F:\Investments\Acquisitions\Live\IOS\<ST>\<ST> (<City>) <Address>\01. Exec Sum\` (`--exec-summary-root` to change, `--no-exec-summaries` to turn off), matched by street address and never overwriting. Code: `lib/ic-deck/auto.ts`, `app/api/exec-summaries/outbox`, `scripts/outlook-helper/exec-summaries.mjs`.

## Photos and the other hold length

Both live in the deal's Documents under fixed names, and every build uses the latest:

- `IC Exhibit - <slot> - <file>`: a JPEG or PNG photo. The slots are `cover` (one wide photo), `cover-left`, `cover-right`, `site` (Property Snapshots, up to 4), `tenant-logo` and `tenant` (up to 2). They replace the Google imagery and placeholders on slides 1, 6 and 7. With tenant photos, slide 7 drops its lease table, since the rent roll on slide 9 has it.
- `IC Alternate Hold - <36|60>mo - v<UW version> - <model>`: the model recalculated at the other hold length. It fills the second sensitivity section. One made from an older UW version is left out, with a model check.

They come from two places:

1. **The Hopper helper, automatically.** After each automatic deck (`exec_summary_built`), the helper (`scripts/outlook-helper/exec-inputs.mjs`) handles that UW version once:
   - It finds the deal folder (as for the F: drive copy) and takes pictures from `09. Pictures`, plus top-level files named for a slot. Slots follow the team's names: `Cover_Left`, `Cover_Right`, `Cover_Single`/`Cover`, `Tenant_Logo`, `Tenant_1`, `Tenant_2`; any other picture in `09. Pictures` is a snapshot. Each is shrunk to 1920 px with Windows Imaging Component (`shrink-photo.ps1`), which also reads WebP and AVIF files saved under a `.jpg` name.
   - It downloads the workbook and recalculates a copy in Excel (`excel-exhibits.ps1`): it writes 36 or 60 into Pro Forma's "Month of Sale" (D) and "Capitalized NOI" (C) cells, found by label, then runs a full recalc so the data tables refresh. This is how South Central's generator does it.
   - It uploads everything through `/api/exec-summaries/inputs`, and Hopper rebuilds the deck as `(auto draft, photos, 36-mo hold)`, which is copied to `01. Exec Sum` as usual. Photos already on file are not sent again. Turn either part off with `--no-exec-photos` or `--no-exec-holds`.
2. **The deck panel.** *Photos and logo* uploads (the slot is picked from the file name unless chosen) and lists or removes what is on file. A recalculated workbook attached there is saved to the deal too.

## Excel pictures of the model (as on the master)

The helper's Excel session (`scripts/outlook-helper/excel-exhibits.ps1`, the same method as South Central's `esg/snips.py`) also exports every `snip_` range as a picture, exactly as the workbook formats it. They are saved as `IC Snip - v<UW version> - <range>.png` and used only for that version:

| Picture | Slide |
|---|---|
| `snip_overview` | 2, right side (replaces the redrawn Site / Capitalization / Yields tables) |
| `snip_model` | 8 |
| `snip_cashflow` (cropped after the last year with figures) | 10 |
| `snip_sensitivity_1/_2`, `alt_snip_sensitivity_1/_2`, `snip_delayeddeal/lp` | 11: base hold, other hold, delayed financing (the master's three rows) |

Without them (no helper yet, or a workbook chosen in the browser) these slides fall back to tables redrawn from the model. Alternate-hold pictures identical to the base ones are withheld, because that means the hold change did not recalculate. Excel is visible for about a minute while it copies the pictures, since the clipboard hand-off is unreliable when Excel is hidden.

## Computed site exhibits

- **Slide 5 parcel outline:** the parcel under the pin plus touching parcels with the same owner of record (TxGIO in Texas; county layers in Georgia). Acreage is the assessor's recorded legal area, compared with the underwritten acreage; a difference over 5% is shown in orange.
- **Slide 4 highway access:** nearest numbered highway from Census TIGERweb, with Google Routes (no traffic) drive distance and time to the closest point of the highway and to that highway's nearest on-ramp (H and R on the map).
- **Slides 12-15 market canvas:** every IOS property in the team's ArcGIS inventory within 5 miles of the pin. Slide 12 has the Tenant Usage and Owner Profile tables (properties, gross acres, share, occupied acres, vacancy by acreage, mean and sample std. dev. of site acres); slides 13-15 plot the properties over satellite imagery, colored by verified occupancy, tenant use and owner type (dots are native shapes). Inventories are tried newest first (`CANVAS_SOURCES` in `lib/ic-deck/canvas.ts`: South Central/Houston, Central, Southeast, West, Northeast) and the first with 10+ properties in range is used; one over a year old is flagged. Needs `ARCGIS_API_KEY` or `ARCGIS_USERNAME`/`ARCGIS_PASSWORD`; without them, or outside every inventory, the slides keep their placeholders.
- **Slide 7 tenant credit:** the research agent's `tenantCredit` section — public information only, sourced, never a credit conclusion.

## Model checks

The UW template carries hidden sheets and blocks from earlier deals, and Excel data tables that only refresh on a full recalc. The builder reports these instead of copying them:

- Site SF on ES Summary not matching the acreage. The deck uses acreage.
- Pro Forma's fixed "Base Case" exit-cap table not matching the base-case IRR (stale price).
- Sensitivity tables inconsistent with the base case. Recalculate (F9) and save.
- Pro Forma / Rent Roll / Market Leasing Summary titled for a different property.
- Model price differing from Hopper's contract price or latest offer (flagged on Pursuit Terms).
- Excel errors (`#REF!`, `#VALUE!`, `#DIV/0!`, `#NAME?`, `#NULL!`) on ES Summary, Pro Forma, Rent Roll, Market Leasing Summary or Memo Pro Forma. They would otherwise show as blank cells. `#N/A` and `#NUM!` are allowed: they can be legitimate in extreme sensitivity cases.
- An attached 36/60-month workbook whose sensitivity tables match the base case exactly. The hold change didn't recalculate, so it is rejected.
- A lease rolling, or still in downtime, inside the alternate hold's capitalized-NOI window (the 12 months after sale). The slide shows a caveat over that hold's grids.

Slide 2 follows the exec summary master: an italic headline, six bordered KPI badges (GLIRR, Levered LP IRR, GUIRR, equity multiple, Avg. Cash-on-Cash and MTM on all-in cost, falling back to going-in cap and yield-to-cost when the model lacks the last two), and a business plan written from the model: hold dates, WALT and mark-to-market, re-leasing terms, debt, and the exit (sales proceeds, IRR, multiple, profit). The cover's strategy tag reads "Mark-to-Market Opportunity" when in-place rent is at least 10% below the model's market rent.

Checks also appear in slide 2's speaker notes. Hidden tabs (Deal Overview, Summary Table, Memo Table) are never read: figures come from the visible tabs the team reviews. Debt terms use Pro Forma's pre-stabilization rate block; LTPP is the initial loan over the purchase price; the acquisition date is the cash flow's Year 1 start; "Model as of" is the date Excel last saved the file.

## Agent drafts

**Draft with agent** in the panel queues the *IC deck narrative* agent on your connected computer (the same helper as the other agents; web search enabled). It receives only the address, city, acreage, building SF and tenant names — never price, returns or rent. It must cite a source for every bullet; a result with an unsourced bullet is rejected. Leads it could not confirm go to the notes as "Unverified". Credit always stays an analyst item.

The latest completed run for the deal is included when you build (untick to leave it out). Only your own runs, for that deal, are used.

Install: apply `20261001200000_ic_narrative_agent.sql`, deploy, and restart `npm run outlook:helper` so the helper knows the new agent.

## Template

`lib/ic-deck/templates/ic-deck.pptx` was built with `scripts/prepare-ic-template.cjs` from the Golden Spike v2 deck. It keeps only the master, two layouts, theme and Dalfen logos; no deal content.

Validation: `node scripts/test-ic-deck.mjs`, typecheck/build, and opening the rendered deck in installed PowerPoint.
