// lib/ic-deck/exhibit-store.ts
//
// Server side of the exec summary's photos and alternate-hold workbook: a
// one-time storage slot (files go straight to storage; Vercel caps request
// bodies at ~4.5MB and models run ~4.4MB), then registration in the deal's
// Documents under the names lib/ic-deck/exhibits.ts reads back.

import { getServiceClient } from "../supabase";
import { exhibitFileName, alternateFileName, snipFileName, scenariosFileName, pictureExt, pickExhibits, EXHIBIT_PREFIX, ALTERNATE_PREFIX, SNIP_NAME, type ExhibitSlot } from "./exhibits";

export type ExhibitKind = "photo" | "alternate" | "snip" | "scenarios";
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const pathPattern = (dealId: string) => new RegExp(`^deals/${dealId}/ic-(exhibit|alternate|snip|scenarios)-\\d+-[a-f0-9]{8}\\.(jpg|png|xlsx|json)$`);

export async function exhibitUploadSlot(dealId: string, kind: ExhibitKind, ext: string) {
  const want = kind === "alternate" ? (ext === "xlsx" ? "xlsx" : null) : kind === "scenarios" ? (ext === "json" ? "json" : null) : kind === "snip" ? (ext === "png" ? "png" : null) : ({ png: "png", jpg: "jpg", jpeg: "jpg" } as Record<string, string>)[ext] ?? null;
  if (!want) throw new Error(kind === "alternate" ? "The alternate hold must be an .xlsx workbook." : "Photos must be JPEG or PNG.");
  const path = `deals/${dealId}/ic-${kind === "photo" ? "exhibit" : kind}-${Date.now()}-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}.${want}`;
  const { data, error } = await getServiceClient().storage.from("documents").createSignedUploadUrl(path);
  if (error || !data) throw new Error("Could not prepare the upload.");
  return { path: data.path, token: data.token, signedUrl: data.signedUrl };
}

/** Register an uploaded photo. The file must be a real JPEG/PNG at a path this deal was issued. */
export async function registerPhoto(dealId: string, slot: ExhibitSlot, path: string, originalName: string, actorEmail: string) {
  const db = getServiceClient();
  if (!pathPattern(dealId).test(path) || !path.includes("/ic-exhibit-")) throw new Error("Unknown upload.");
  const { data: file } = await db.storage.from("documents").download(path);
  if (!file) throw new Error("The photo didn't finish uploading.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!pictureExt(bytes) || bytes.length > MAX_PHOTO_BYTES) {
    await db.storage.from("documents").remove([path]);
    throw new Error("Photos must be JPEG or PNG under 8 MB.");
  }
  const { data, error } = await db.from("documents").insert({ deal_id: dealId, doc_type: "other", storage_path: path, file_name: exhibitFileName(slot, originalName), size_bytes: bytes.length, uploaded_by: actorEmail })
    .select("id,file_name").single();
  if (error || !data) throw new Error("Could not save the photo to Documents.");
  return data as { id: string; file_name: string };
}

/** Register an Excel picture of one snip_ range, for one UW version. */
export async function registerSnip(dealId: string, version: number, name: string, path: string, actorEmail: string) {
  const db = getServiceClient();
  if (!pathPattern(dealId).test(path) || !path.includes("/ic-snip-") || !SNIP_NAME.test(name) || !Number.isInteger(version)) throw new Error("Unknown upload.");
  const { data: file } = await db.storage.from("documents").download(path);
  const bytes = file ? new Uint8Array(await file.arrayBuffer()) : null;
  if (!bytes || pictureExt(bytes) !== "png" || bytes.length > MAX_PHOTO_BYTES) {
    await db.storage.from("documents").remove([path]);
    throw new Error("Not a PNG picture.");
  }
  const { error } = await db.from("documents").insert({ deal_id: dealId, doc_type: "other", storage_path: path, file_name: snipFileName(version, name), size_bytes: bytes.length, uploaded_by: actorEmail });
  if (error) throw new Error("Could not save the picture to Documents.");
}

/** Register a scenario run (JSON from excel-scenarios.ps1) for one UW version; checked again when the deck is built. */
export async function registerScenarios(dealId: string, version: number, path: string, actorEmail: string) {
  const db = getServiceClient();
  if (!pathPattern(dealId).test(path) || !path.includes("/ic-scenarios-") || !Number.isInteger(version)) throw new Error("Unknown upload.");
  const { data: file } = await db.storage.from("documents").download(path);
  const text = file ? await file.text() : "";
  let ok = false;
  try { const j = JSON.parse(text.replace(/^\uFEFF/, "")); ok = j?.version === 1 && Array.isArray(j.results) && text.length < 2_000_000; } catch { ok = false; }
  if (!ok) { await db.storage.from("documents").remove([path]); throw new Error("Not a scenario run."); }
  const { error } = await db.from("documents").insert({ deal_id: dealId, doc_type: "other", storage_path: path, file_name: scenariosFileName(version), size_bytes: text.length, uploaded_by: actorEmail });
  if (error) throw new Error("Could not save the scenario run to Documents.");
}

/** Register a recalculated alternate-hold workbook (validated when the deck is built). */
export async function registerAlternate(dealId: string, months: number, version: number, path: string, modelName: string, size: number, actorEmail: string) {
  if (!pathPattern(dealId).test(path) || !path.includes("/ic-alternate-") || ![36, 60].includes(months) || !Number.isInteger(version)) throw new Error("Unknown upload.");
  const { data, error } = await getServiceClient().from("documents").insert({ deal_id: dealId, doc_type: "excel", storage_path: path, file_name: alternateFileName(months, version, modelName), size_bytes: size, uploaded_by: actorEmail })
    .select("id,file_name").single();
  if (error || !data) throw new Error("Could not save the workbook to Documents.");
  return data as { id: string; file_name: string };
}

/** What the deck will use right now: the latest photo per slot and the latest alternate hold. */
export async function listExhibits(dealId: string) {
  const db = getServiceClient();
  const [{ data: photos }, { data: alternate }] = await Promise.all([
    db.from("documents").select("id,file_name,uploaded_at,uploaded_by").eq("deal_id", dealId).like("file_name", `${EXHIBIT_PREFIX}%`).order("uploaded_at", { ascending: false }).limit(60),
    db.from("documents").select("id,file_name,uploaded_at,uploaded_by").eq("deal_id", dealId).like("file_name", `${ALTERNATE_PREFIX}%`).order("uploaded_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  return { photos: pickExhibits((photos ?? []) as Array<{ id: string; file_name: string | null; uploaded_at: string; uploaded_by: string | null }>), alternate: alternate ?? null };
}

/** Remove one exhibit (only IC Exhibit / IC Alternate Hold documents). */
export async function removeExhibit(dealId: string, documentId: string) {
  const db = getServiceClient();
  const { data: doc } = await db.from("documents").select("id,storage_path,file_name").eq("id", documentId).eq("deal_id", dealId).maybeSingle();
  if (!doc || !(doc.file_name?.startsWith(EXHIBIT_PREFIX) || doc.file_name?.startsWith(ALTERNATE_PREFIX))) throw new Error("Not an exec summary exhibit.");
  await db.from("documents").delete().eq("id", doc.id);
  await db.storage.from("documents").remove([doc.storage_path]);
}
