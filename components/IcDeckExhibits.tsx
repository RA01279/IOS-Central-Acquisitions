"use client";

// Photos for the executive summary (cover, property snapshots, tenant logo and
// photos). They are saved to the deal's Documents as "IC Exhibit - …" files and
// used by every later build, including the automatic ones. The Hopper helper
// adds them from the deal folder's "09. Pictures" on its own; this is for
// anything not there, or to replace a pick.

import { useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { classifyPicture, EXHIBIT_SLOTS, SLOT_LABEL, type ExhibitSlot } from "@/lib/ic-deck/exhibits";

type Listed = { id: string; file_name: string | null; uploaded_at: string; slot: ExhibitSlot };

/** Re-encode in the browser: max 1920px, JPEG (PNG for logos). Also converts WebP/AVIF/HEIC the browser can decode. */
async function shrink(file: File, png: boolean): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d")!;
  if (!png) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, png ? "image/png" : "image/jpeg", 0.85));
  if (!blob) throw new Error(`Could not read ${file.name}.`);
  return blob;
}

export default function IcDeckExhibits({ dealId, disabled }: { dealId: string; disabled?: boolean }) {
  const [photos, setPhotos] = useState<Listed[]>([]);
  const [alternate, setAlternate] = useState<{ file_name: string | null; uploaded_at: string } | null>(null);
  const [slot, setSlot] = useState<"auto" | ExhibitSlot>("auto");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const api = `/api/deals/${dealId}/ic-exhibits`;

  async function refresh() {
    const r = await fetch(api, { cache: "no-store" });
    const body = await r.json().catch(() => ({}));
    if (r.ok) { setPhotos(body.photos ?? []); setAlternate(body.alternate ?? null); }
  }
  useEffect(() => { void refresh(); }, [dealId]);

  async function post(body: object) {
    const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error ?? "Upload failed.");
    return data;
  }

  async function add(files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    const failed: string[] = [];
    for (const [i, file] of [...files].entries()) {
      setBusy(`Uploading ${file.name} (${i + 1} of ${files.length})…`);
      try {
        const target = slot === "auto" ? classifyPicture(file.name) : slot;
        const png = target === "tenant-logo" && file.type === "image/png";
        const blob = await shrink(file, png);
        const signed = await post({ action: "upload-url", kind: "photo", ext: png ? "png" : "jpg" });
        const { error: upErr } = await getSupabaseBrowserClient().storage.from("documents").uploadToSignedUrl(signed.path, signed.token, blob, { contentType: png ? "image/png" : "image/jpeg" });
        if (upErr) throw upErr;
        await post({ action: "register", kind: "photo", slot: target, path: signed.path, fileName: file.name });
      } catch (e) { failed.push(`${file.name}: ${(e as Error).message}`); }
    }
    setBusy("");
    if (failed.length) setError(failed.join("; "));
    await refresh();
  }

  async function remove(documentId: string) {
    setError(null);
    const r = await fetch(api, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentId }) });
    if (!r.ok) setError((await r.json().catch(() => ({}))).error ?? "Could not remove it.");
    await refresh();
  }

  const name = (f: string | null) => (f ?? "").replace(/^IC Exhibit - [\w-]+ - /, "");
  return (
    <div className="panel-inset">
      <strong>Photos and logo</strong>
      <p className="hint">
        Used on the cover, Property Snapshots and Tenant Overview of every build, replacing satellite imagery and placeholders.
        The Hopper helper adds them from the deal folder&apos;s 09. Pictures automatically (Cover_Left, Cover_Right or Cover_Single;
        Tenant_Logo; Tenant_1, Tenant_2; anything else is a property snapshot). Add or replace them here.
      </p>
      {photos.length > 0 ? (
        <ul>
          {EXHIBIT_SLOTS.flatMap((s) => photos.filter((p) => p.slot === s)).map((p) => (
            <li key={p.id}>
              {SLOT_LABEL[p.slot]}: {name(p.file_name)}{" "}
              <button type="button" className="secondary" disabled={disabled || !!busy} onClick={() => void remove(p.id)}>Remove</button>
            </li>
          ))}
        </ul>
      ) : <p className="hint">No photos on file yet.</p>}
      {alternate && <p className="hint">Other hold length on file: {alternate.file_name?.replace(/^IC Alternate Hold - /, "")} ({alternate.uploaded_at.slice(0, 10)}).</p>}
      <label>Photo slot
        <select value={slot} disabled={disabled || !!busy} onChange={(e) => setSlot(e.target.value as typeof slot)}>
          <option value="auto">Automatic, from the file name</option>
          {EXHIBIT_SLOTS.map((s) => <option key={s} value={s}>{SLOT_LABEL[s]}</option>)}
        </select>
      </label>
      <label>Add photos
        <input type="file" accept="image/*" multiple disabled={disabled || !!busy} onChange={(e) => { void add(e.target.files); e.target.value = ""; }} />
      </label>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  );
}
