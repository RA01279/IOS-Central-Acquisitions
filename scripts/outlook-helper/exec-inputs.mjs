// scripts/outlook-helper/exec-inputs.mjs
//
// The parts of each automatic executive summary that only this PC can supply:
//  1. Photos from the deal's folder: "09. Pictures", plus cover/tenant/logo
//     images left in the folder itself. Named the team's way (Cover_Left,
//     Cover_Right, Cover_Single, Tenant_Logo, Tenant_1 ...); anything else in
//     09. Pictures is a property snapshot. Shrunk to 1920px before upload.
//  2. The model recalculated in Excel at the other hold length (60 <-> 36
//     months), so the deck's sensitivity slide has both holds.
// Hopper registers both in the deal's Documents and rebuilds the deck, which
// the exec summary loop then copies to 01. Exec Sum as usual.

import { readdir, readFile, writeFile, mkdir, rm, stat } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findDealFolder, DEFAULT_ROOT } from "./exec-summaries.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PICTURES = "09. Pictures";
const IMAGE = /\.(jpe?g|png)$/i;
const LIMIT = { cover: 1, "cover-left": 1, "cover-right": 1, site: 4, "tenant-logo": 1, tenant: 2 };

// Keep in step with lib/ic-deck/exhibits.ts (classifyPicture, exhibitFileName).
export function classifyPicture(fileName) {
  const n = fileName.toLowerCase();
  if (/logo/.test(n)) return "tenant-logo";
  if (/cover|hero/.test(n)) return /left/.test(n) ? "cover-left" : /right/.test(n) ? "cover-right" : "cover";
  if (/tenant/.test(n)) return "tenant";
  return "site";
}
export const exhibitFileName = (slot, original) => `IC Exhibit - ${slot} - ${original.replace(/[^\w .()-]+/g, "_").slice(-100)}`;

/** Pictures to send: per slot, in name order, up to the slot's limit, minus those already in Hopper. */
export function choosePictures(files, onFile) {
  const have = new Set(onFile);
  const bySlot = new Map(), seen = new Set();
  // 09. Pictures first, so a copy of the same file at the top level is ignored.
  const ordered = [...files].sort((a, b) => Number(b.inPictures) - Number(a.inPictures) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  for (const f of ordered) {
    const slot = classifyPicture(f.name);
    // Loose files at the folder's top level only count when named for a slot.
    if ((!f.inPictures && slot === "site") || seen.has(f.name.toLowerCase())) continue;
    seen.add(f.name.toLowerCase());
    const list = bySlot.get(slot) ?? [];
    if (list.length < LIMIT[slot]) list.push({ ...f, slot });
    bySlot.set(slot, list);
  }
  return [...bySlot.values()].flat().filter((f) => !have.has(exhibitFileName(f.slot, f.name)));
}

function powershell(script, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", join(HERE, script), ...args], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out: out.trim() }); });
  });
}

async function listPictures(folder) {
  const files = [];
  try {
    for (const d of await readdir(join(folder, PICTURES), { withFileTypes: true })) if (d.isFile() && IMAGE.test(d.name)) files.push({ name: d.name, path: join(folder, PICTURES, d.name), inPictures: true });
  } catch { /* no 09. Pictures folder */ }
  try {
    for (const d of await readdir(folder, { withFileTypes: true })) if (d.isFile() && IMAGE.test(d.name)) files.push({ name: d.name, path: join(folder, d.name), inPictures: false });
  } catch { /* unreadable */ }
  return files;
}

export function startExecInputsLoop({ base, token, root = DEFAULT_ROOT, holds = true, photos = true }) {
  let stopped = false, warned = false;
  const call = async (method, body) => {
    const response = await fetch(new URL("/api/exec-summaries/inputs" + (method === "GET" ? "?pass=3" : ""), base), {
      method, redirect: "error", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(body?.action === "done" ? 150000 : 20000),
    });
    if (response.status === 401) { stopped = true; throw new Error("Pairing expired"); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error ?? "Exec summary inputs unavailable");
    return data;
  };
  const upload = async (dealId, kind, ext, bytes) => {
    const slot = await call("POST", { action: "upload-url", dealId, kind, ext });
    const type = ext === "png" ? "image/png" : ext === "json" ? "application/json" : ext === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "image/jpeg";
    const put = await fetch(slot.signedUrl, { method: "PUT", headers: { "Content-Type": type, "x-upsert": "false" }, body: bytes, signal: AbortSignal.timeout(120000) });
    if (!put.ok) throw new Error(`upload ${put.status}`);
    return slot.path;
  };

  async function processItem(item, work) {
    const notes = [], sent = [];
    let alternate = null;
    if (photos) {
      const folder = item.address ? await findDealFolder(root, item.address) : null;
      if (!folder) notes.push(`No single deal folder under ${root} matches ${item.address}; no photos taken.`);
      else {
        const chosen = choosePictures(await listPictures(folder), item.photosOnFile ?? []);
        for (const [i, f] of chosen.entries()) {
          try {
            const png = f.slot === "tenant-logo" && /\.png$/i.test(f.name);
            const out = join(work, `photo-${i}.${png ? "png" : "jpg"}`);
            const r = await powershell("shrink-photo.ps1", ["-InPath", f.path, "-OutPath", out, ...(png ? ["-Png"] : [])], 60000);
            if (r.code !== 0) throw new Error(r.out.split("\n").pop() || "could not read the image");
            const path = await upload(item.dealId, "photo", png ? "png" : "jpg", await readFile(out));
            sent.push({ slot: f.slot, path, fileName: f.name });
          } catch (e) { notes.push(`${f.name}: ${e?.message ?? e}`); }
        }
      }
    }
    const snips = [];
    let scenarios = null;
    if (item.model) {
      // One Excel session on a copy: pictures of every snip_ range, then (unless
      // turned off) the other hold length and its sensitivity pictures.
      try {
        const input = join(work, "model" + (extname(item.model.fileName) || ".xlsx"));
        const altPath = join(work, "model-alternate.xlsx");
        const pics = join(work, "snips");
        await mkdir(pics, { recursive: true });
        const r0 = await fetch(item.model.url, { signal: AbortSignal.timeout(120000) });
        if (!r0.ok) throw new Error(`download ${r0.status}`);
        await writeFile(input, new Uint8Array(await r0.arrayBuffer()));
        const r = await powershell("excel-exhibits.ps1", ["-InPath", input, "-OutDir", pics, "-AltPath", altPath, ...(holds ? [] : ["-NoHold"])], 10 * 60000);
        for (const name of (await readdir(pics)).filter((n) => /^(alt_)?snip_[a-z0-9_]+\.png$/.test(n))) {
          try { snips.push({ name: name.replace(/\.png$/, ""), path: await upload(item.dealId, "snip", "png", await readFile(join(pics, name))) }); }
          catch (e) { notes.push(`${name}: ${e?.message ?? e}`); }
        }
        const hold = r.out.match(/HOLD (\d+) (\d+)/), skipped = r.out.match(/SKIPHOLD (.+)/);
        if (r.code !== 0) notes.push(`Excel did not finish: ${r.out.split("\n").filter(Boolean).pop() || "unknown error"}`);
        else if (skipped && holds) notes.push(`Alternate hold skipped: ${skipped[1].trim()}.`);
        else if (hold) {
          const path = await upload(item.dealId, "alternate", "xlsx", await readFile(altPath));
          alternate = { months: Number(hold[2]), path, fileName: item.model.fileName, size: (await stat(altPath)).size };
        }
      } catch (e) { notes.push(`Excel pictures not made: ${e?.message ?? e}`); }
      // Required sensitivities: Hopper's spec run in Excel on the same downloaded model
      // (excel-exhibits never saves over it). Base case must reproduce within 1 bp.
      if (item.scenarioSpec) {
        try {
          const input = join(work, "model" + (extname(item.model.fileName) || ".xlsx"));
          const specPath = join(work, "scenario-spec.json"), outPath = join(work, "scenarios.json");
          await writeFile(specPath, JSON.stringify(item.scenarioSpec));
          const r = await powershell("excel-scenarios.ps1", ["-InPath", input, "-SpecPath", specPath, "-OutPath", outPath], 20 * 60000);
          if (r.code !== 0) notes.push(`Sensitivities not run: ${r.out.split("\n").filter(Boolean).pop() || "unknown error"}`);
          else scenarios = { path: await upload(item.dealId, "scenarios", "json", await readFile(outPath)) };
        } catch (e) { notes.push(`Sensitivities not run: ${e?.message ?? e}`); }
      }
    }
    const result = await call("POST", { action: "done", pass: 3, dealId: item.dealId, version: item.version, photos: sent, snips, alternate, scenarios, notes });
    console.log(`Exec summary inputs for ${item.address}: ${sent.length} photo(s), ${snips.length} Excel picture(s)${alternate ? `, ${alternate.months}-month hold` : ""}${scenarios ? ", sensitivities" : ""}${notes.length ? ` (${notes.length} note(s): ${notes.join("; ")})` : ""}${result.rebuilt ? "; deck rebuilt" : ""}.`);
  }

  void (async () => {
    while (!stopped) {
      try {
        const { items } = await call("GET");
        for (const item of items ?? []) {
          const work = join(tmpdir(), `hopper-exec-inputs-${Date.now()}`);
          await mkdir(work, { recursive: true });
          try { await processItem(item, work); }
          catch (e) { console.log(`Exec summary inputs for ${item.address} failed: ${e?.message ?? e}. Retrying later.`); }
          finally { await rm(work, { recursive: true, force: true }).catch(() => {}); }
        }
      } catch (e) {
        // Retried on the next pass; said once so a refused queue isn't invisible.
        if (!warned) { warned = true; console.log(`Exec summary photos / Excel pass unavailable: ${e?.message ?? e}${stopped ? ". Re-pair the helper." : ". Retrying every minute."}`); }
      }
      await new Promise((resolve) => setTimeout(resolve, 60000));
    }
  })();
  return () => { stopped = true; };
}
