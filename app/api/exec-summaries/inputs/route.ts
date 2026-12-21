// app/api/exec-summaries/inputs/route.ts
//
// The Hopper helper's work for each automatic executive summary that only the
// user's PC can do: photos from the deal's "09. Pictures" folder, and the model
// recalculated in Excel at the other hold length (36 <-> 60 months).
// GET  -> recently built decks whose UW version hasn't been processed yet, with
//         a short-lived link to that workbook and the photos already on file.
// GET items also carry scenarioSpec (lib/ic-deck/scenarios.ts) when the model has
//         labeled hold / exit-cap inputs: the helper runs it in Excel.
// POST { action: "upload-url", dealId, kind: "photo" | "alternate" | "snip" | "scenarios", ext }
// POST { action: "done", dealId, version, photos: [{ slot, path, fileName }],
//        alternate?: { months, path, fileName, size }, scenarios?: { path }, notes?: string[] }
//      -> registers the files, records the pass and rebuilds the deck if anything new arrived.

import { NextRequest } from "next/server";
import { workerContext, json } from "@/lib/agents/server";
import { UUID } from "@/lib/agents/catalog";
import { logDealEvent } from "@/lib/deals";
import { BUILT_EVENT, INPUTS_EVENT, autoExecSummary } from "@/lib/ic-deck/auto";
import { EXHIBIT_PREFIX, isSlot } from "@/lib/ic-deck/exhibits";
import { exhibitUploadSlot, registerPhoto, registerAlternate, registerSnip, registerScenarios } from "@/lib/ic-deck/exhibit-store";
import { loadSavedDeckModel } from "@/lib/ic-deck/saved-model";
import { buildScenarioSpec, type ScenarioSpec } from "@/lib/ic-deck/scenarios";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

type Ctx = NonNullable<Awaited<ReturnType<typeof workerContext>>>;
// Pass 2 adds the Excel pictures. A helper that asks for ?pass=2 gets versions done
// before them again; an older helper (no pass) is never sent the same version twice.
// Pass 3 adds the Excel-recalculated sensitivities (scenarioSpec): a ?pass=3 helper
// gets every recent version again once, to run them.
const PASSES = [2, 3];
const passOf = (v: unknown) => (PASSES.includes(Number(v)) ? Number(v) : 1);

/** Deals whose deck this helper's owner built in the last 14 days, with the UW version each was built from. */
async function recentBuilds({ db, helper }: Ctx, minPass = 1) {
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const [built, done] = await Promise.all([
    db.from("deal_events").select("deal_id,detail,created_at").eq("event_type", BUILT_EVENT).eq("actor", helper.owner_email)
      .gte("created_at", since).order("created_at", { ascending: false }).limit(100),
    db.from("deal_events").select("deal_id,detail").eq("event_type", INPUTS_EVENT).eq("actor", helper.owner_email).gte("created_at", since).limit(500),
  ]);
  if (built.error || done.error) throw new Error("Inputs queue unavailable.");
  const processed = new Set((done.data ?? []).filter((e: any) => (e.detail?.pass ?? 1) >= minPass).map((e: any) => `${e.deal_id}:${e.detail?.version}`));
  const latest = new Map<string, number>();
  for (const e of (built.data ?? []) as any[]) if (!latest.has(e.deal_id) && Number.isInteger(e.detail?.version)) latest.set(e.deal_id, e.detail.version);
  return { latest, processed };
}

export async function GET(req: NextRequest) {
  const ctx = await workerContext(req); if (!ctx) return json({ error: "Pairing expired." }, 401);
  const { db } = ctx;
  try {
    const { latest, processed } = await recentBuilds(ctx, passOf(req.nextUrl.searchParams.get("pass")));
    const items = [];
    for (const [dealId, version] of latest) {
      if (processed.has(`${dealId}:${version}`)) continue;
      const [{ data: uw }, { data: deal }, { data: photos }] = await Promise.all([
        db.from("uw_versions").select("version_number,excel_document_id").eq("deal_id", dealId).eq("version_number", version).maybeSingle(),
        db.from("deals").select("properties(address, city)").eq("id", dealId).maybeSingle(),
        db.from("documents").select("file_name").eq("deal_id", dealId).like("file_name", `${EXHIBIT_PREFIX}%`).limit(100),
      ]);
      const { data: doc } = uw ? await db.from("documents").select("storage_path,file_name").eq("id", uw.excel_document_id).eq("deal_id", dealId).maybeSingle() : { data: null };
      const link = doc ? (await db.storage.from("documents").createSignedUrl(doc.storage_path, 900)).data : null;
      const prop: any = Array.isArray(deal?.properties) ? deal!.properties[0] : deal?.properties;
      // The sensitivities' cells, found by label in this same UW version.
      let scenarioSpec: ScenarioSpec | null = null;
      try {
        const saved = await loadSavedDeckModel(dealId);
        if (saved && saved.version === version && saved.model.scenarioInputs) scenarioSpec = buildScenarioSpec(saved.model.scenarioInputs, saved.model.trace).spec;
      } catch { scenarioSpec = null; }
      items.push({
        scenarioSpec,
        dealId, version, address: prop?.address ?? null, city: prop?.city ?? null,
        model: link ? { url: link.signedUrl, fileName: doc!.file_name ?? "model.xlsx" } : null,
        photosOnFile: (photos ?? []).map((p: any) => p.file_name as string),
      });
      if (items.length >= 3) break;
    }
    return json({ items });
  } catch (e) { return json({ error: (e as Error).message }, 500); }
}

export async function POST(req: NextRequest) {
  const ctx = await workerContext(req); if (!ctx) return json({ error: "Pairing expired." }, 401);
  const { helper } = ctx;
  const body = await req.json().catch(() => null);
  if (!body || typeof body.dealId !== "string" || !UUID.test(body.dealId)) return json({ error: "Invalid request." }, 400);
  const { latest } = await recentBuilds(ctx).catch(() => ({ latest: new Map<string, number>() }));
  // Only deals whose deck this helper's owner built recently.
  if (!latest.has(body.dealId)) return json({ error: "Unknown deal." }, 404);
  try {
    if (body.action === "upload-url") {
      const kind = body.kind === "alternate" ? "alternate" : body.kind === "snip" ? "snip" : body.kind === "scenarios" ? "scenarios" : "photo";
      return json(await exhibitUploadSlot(body.dealId, kind, String(body.ext ?? "").toLowerCase()));
    }
    if (body.action !== "done" || !Number.isInteger(body.version)) return json({ error: "Unknown action." }, 400);
    const errors: string[] = [];
    let added = 0;
    for (const p of Array.isArray(body.photos) ? body.photos.slice(0, 12) : []) {
      if (!isSlot(p?.slot) || typeof p?.path !== "string") { errors.push("bad photo entry"); continue; }
      try { await registerPhoto(body.dealId, p.slot, p.path, String(p.fileName ?? "photo").slice(0, 200), helper.owner_email); added++; }
      catch (e) { errors.push(`${p.fileName}: ${(e as Error).message}`); }
    }
    let snips = 0;
    for (const p of Array.isArray(body.snips) ? body.snips.slice(0, 20) : []) {
      if (typeof p?.name !== "string" || typeof p?.path !== "string") { errors.push("bad picture entry"); continue; }
      try { await registerSnip(body.dealId, body.version, p.name, p.path, helper.owner_email); snips++; added++; }
      catch (e) { errors.push(`${p.name}: ${(e as Error).message}`); }
    }
    const alt = body.alternate;
    if (alt && typeof alt.path === "string") {
      try { await registerAlternate(body.dealId, Number(alt.months), body.version, alt.path, String(alt.fileName ?? "model.xlsx").slice(0, 200), Number(alt.size) || 0, helper.owner_email); added++; }
      catch (e) { errors.push(`alternate hold: ${(e as Error).message}`); }
    }
    if (body.scenarios && typeof body.scenarios.path === "string") {
      try { await registerScenarios(body.dealId, body.version, body.scenarios.path, helper.owner_email); added++; }
      catch (e) { errors.push(`scenarios: ${(e as Error).message}`); }
    }
    const notes = (Array.isArray(body.notes) ? body.notes : []).filter((n: unknown) => typeof n === "string").slice(0, 10).map((n: string) => n.slice(0, 300));
    await logDealEvent(body.dealId, INPUTS_EVENT, { version: body.version, pass: passOf(body.pass), added, snips, alternateMonths: alt ? Number(alt.months) || null : null, notes, errors }, helper.owner_email);
    // New photos or a recalculated hold: rebuild so the deck (and its F: drive copy) has them.
    const rebuilt = added ? await autoExecSummary(body.dealId, helper.owner_email, "inputs_ready") : null;
    return json({ ok: true, added, errors, rebuilt });
  } catch (e) { return json({ error: (e as Error).message }, 422); }
}
