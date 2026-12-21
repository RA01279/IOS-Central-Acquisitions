// lib/ic-deck/exhibits.ts
//
// Photos and the alternate-hold workbook that the executive summary uses but
// can't compute. They live in the deal's Documents under fixed names, so every
// build (deck panel or automatic) picks up the latest:
//   "IC Exhibit - <slot> - <original name>"         (JPEG/PNG)
//   "IC Alternate Hold - <months>mo - <model>.xlsx"  (recalculated workbook)
// They arrive from the deck panel or from the Hopper helper, which reads the
// deal's "09. Pictures" folder and recalculates the model in Excel.

import type { Picture } from "./pptx-kit";

export const EXHIBIT_SLOTS = ["cover", "cover-left", "cover-right", "site", "tenant-logo", "tenant"] as const;
export type ExhibitSlot = (typeof EXHIBIT_SLOTS)[number];
export const EXHIBIT_PREFIX = "IC Exhibit - ";
export const ALTERNATE_PREFIX = "IC Alternate Hold - ";
/** Most photos each multi-photo slot shows (slide 6 has four frames, slide 7 two). */
export const SLOT_LIMIT: Record<ExhibitSlot, number> = { cover: 1, "cover-left": 1, "cover-right": 1, site: 4, "tenant-logo": 1, tenant: 2 };
export const SLOT_LABEL: Record<ExhibitSlot, string> = {
  cover: "Cover (single wide photo)", "cover-left": "Cover, left", "cover-right": "Cover, right",
  site: "Property snapshots", "tenant-logo": "Tenant logo", tenant: "Tenant photos",
};

export const isSlot = (v: unknown): v is ExhibitSlot => typeof v === "string" && (EXHIBIT_SLOTS as readonly string[]).includes(v);
const clean = (name: string) => name.replace(/[^\w .()-]+/g, "_").slice(-100);
export const exhibitFileName = (slot: ExhibitSlot, original: string) => `${EXHIBIT_PREFIX}${slot} - ${clean(original)}`;
/** Names the UW version it was recalculated from, so a newer model upload makes it stale. */
export const alternateFileName = (months: number, version: number, model: string) => `${ALTERNATE_PREFIX}${months}mo - v${version} - ${clean(model)}`;
export function alternateOf(fileName: string): { months: number; version: number } | null {
  const m = fileName.match(/^IC Alternate Hold - (\d+)mo - v(\d+) - /);
  return m ? { months: Number(m[1]), version: Number(m[2]) } : null;
}
export function slotOf(fileName: string): ExhibitSlot | null {
  if (!fileName.startsWith(EXHIBIT_PREFIX)) return null;
  const slot = fileName.slice(EXHIBIT_PREFIX.length).split(" - ")[0];
  return isSlot(slot) ? slot : null;
}

/**
 * Which slot a picture in the deal folder belongs to, from the team's naming
 * (Cover_Left, Cover_Right, Cover_Single, Tenant_Logo, Tenant_1 ...). Anything
 * else in "09. Pictures" is a property snapshot.
 */
export function classifyPicture(fileName: string): ExhibitSlot {
  const n = fileName.toLowerCase();
  if (/logo/.test(n)) return "tenant-logo";
  if (/cover|hero/.test(n)) return /left/.test(n) ? "cover-left" : /right/.test(n) ? "cover-right" : "cover";
  if (/tenant/.test(n)) return "tenant";
  return "site";
}

/** PNG or JPEG by signature; anything else is not placed. */
export function pictureExt(bytes: Uint8Array): "png" | "jpeg" | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  return null;
}

// ---- Excel pictures of the model's snip_ ranges -----------------------------
// Exported by the helper from the UW version they belong to, exactly as the
// workbook formats them (as South Central's generator pastes them):
// snip_overview, snip_model, snip_cashflow, snip_sensitivity_1/_2,
// snip_delayeddeal/lp, and alt_snip_sensitivity_1/_2 for the other hold.
export const SNIP_PREFIX = "IC Snip - ";
export const SNIP_NAME = /^(alt_)?snip_[a-z0-9_]{1,40}$/;
export const snipFileName = (version: number, name: string) => `${SNIP_PREFIX}v${version} - ${name}.png`;
export function snipOf(fileName: string): { version: number; name: string } | null {
  const m = fileName.match(/^IC Snip - v(\d+) - ((?:alt_)?snip_[a-z0-9_]+)\.png$/);
  return m ? { version: Number(m[1]), name: m[2] } : null;
}
export type DeckSnips = Record<string, Picture>;

/** Pictures exported from this UW version only (latest upload of each name). */
export async function loadDeckSnips(db: Db, dealId: string, version: number): Promise<DeckSnips> {
  const { data } = await db.from("documents").select("storage_path,file_name,uploaded_at").eq("deal_id", dealId)
    .like("file_name", `${SNIP_PREFIX}v${version} - %`).order("uploaded_at", { ascending: false }).limit(40);
  const snips: DeckSnips = {};
  const latest = new Map<string, Doc>();
  for (const d of (data ?? []) as Doc[]) { const s = snipOf(d.file_name ?? ""); if (s && s.version === version && !latest.has(s.name)) latest.set(s.name, d); }
  await Promise.all([...latest].map(async ([name, d]) => {
    const { data: file } = await db.storage.from("documents").download(d.storage_path);
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (pictureExt(bytes) !== "png") return;
    snips[name] = { bytes, ext: "png", source: `Excel picture of the model's ${name.replace(/^alt_/, "")} range${name.startsWith("alt_") ? " (other hold length, recalculated)" : ""}, UW v${version}` };
  }));
  return snips;
}

// The required sensitivities, recalculated in Excel by the helper from this UW
// version (scripts/outlook-helper/excel-scenarios.ps1); see scenarios.ts.
export const SCENARIOS_PREFIX = "IC Scenarios - ";
export const scenariosFileName = (version: number) => `${SCENARIOS_PREFIX}v${version}.json`;
/** The latest scenario run for this UW version, as uploaded; null if none. */
export async function loadScenarioRun(db: Db, dealId: string, version: number): Promise<{ run: unknown; uploadedAt: string | null } | null> {
  const { data } = await db.from("documents").select("storage_path,file_name,uploaded_at").eq("deal_id", dealId)
    .eq("file_name", scenariosFileName(version)).order("uploaded_at", { ascending: false }).limit(1);
  const d = (data ?? [])[0] as Doc | undefined;
  if (!d) return null;
  const { data: file } = await db.storage.from("documents").download(d.storage_path);
  if (!file) return null;
  try { return { run: JSON.parse((await file.text()).replace(/^\uFEFF/, "")), uploadedAt: d.uploaded_at ?? null }; } catch { return null; }
}

export interface DeckPhotos {
  cover?: Picture; coverLeft?: Picture; coverRight?: Picture;
  site: Picture[]; tenantLogo?: Picture; tenant: Picture[];
}

type Doc = { storage_path: string; file_name: string | null; uploaded_at?: string | null };
type Db = { from: (t: string) => any; storage: { from: (b: string) => any } };

/** Latest exhibit per slot (up to the slot's limit), newest first. */
export function pickExhibits<T extends { file_name: string | null }>(docs: T[]): Array<T & { slot: ExhibitSlot }> {
  const used = new Map<ExhibitSlot, number>();
  const out: Array<T & { slot: ExhibitSlot }> = [];
  for (const d of docs) {
    const slot = slotOf(d.file_name ?? "");
    if (!slot || (used.get(slot) ?? 0) >= SLOT_LIMIT[slot]) continue;
    used.set(slot, (used.get(slot) ?? 0) + 1);
    out.push({ ...d, slot });
  }
  return out;
}

/** Photos for the deck, from the deal's Documents. Unreadable files are skipped. */
export async function loadDeckPhotos(db: Db, dealId: string): Promise<DeckPhotos> {
  const photos: DeckPhotos = { site: [], tenant: [] };
  const { data } = await db.from("documents").select("storage_path,file_name,uploaded_at").eq("deal_id", dealId)
    .like("file_name", `${EXHIBIT_PREFIX}%`).order("uploaded_at", { ascending: false }).limit(60);
  const picked = pickExhibits((data ?? []) as Doc[]);
  const loaded = await Promise.all(picked.map(async (d) => {
    const { data: file } = await db.storage.from("documents").download(d.storage_path);
    if (!file) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = pictureExt(bytes);
    if (!ext) return null;
    const pic: Picture = { bytes, ext, source: `Deal Documents: ${d.file_name}${d.uploaded_at ? ` (added ${String(d.uploaded_at).slice(0, 10)})` : ""}` };
    return { slot: d.slot, pic };
  }));
  // Oldest first within a multi-photo slot, so Tenant_1 comes before Tenant_2.
  for (const item of loaded.filter(Boolean).reverse() as Array<{ slot: ExhibitSlot; pic: Picture }>) {
    if (item.slot === "site") photos.site.push(item.pic);
    else if (item.slot === "tenant") photos.tenant.push(item.pic);
    else if (item.slot === "tenant-logo") photos.tenantLogo = item.pic;
    else if (item.slot === "cover") photos.cover = item.pic;
    else if (item.slot === "cover-left") photos.coverLeft = item.pic;
    else photos.coverRight = item.pic;
  }
  return photos;
}

/** The latest recalculated alternate-hold workbook on the deal, if any. */
export async function loadAlternateWorkbook(db: Db, dealId: string): Promise<{ bytes: Uint8Array; fileName: string } | null> {
  const { data } = await db.from("documents").select("storage_path,file_name").eq("deal_id", dealId)
    .like("file_name", `${ALTERNATE_PREFIX}%`).order("uploaded_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return null;
  const { data: file } = await db.storage.from("documents").download(data.storage_path);
  return file ? { bytes: new Uint8Array(await file.arrayBuffer()), fileName: data.file_name ?? "alternate hold workbook" } : null;
}
