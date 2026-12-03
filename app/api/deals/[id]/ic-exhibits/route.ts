// app/api/deals/[id]/ic-exhibits/route.ts
//
// Photos (cover, property snapshots, tenant logo and photos) and the
// alternate-hold workbook for the executive summary, from the deck panel.
// GET    -> what the next build will use
// POST   { action: "upload-url", kind: "photo" | "alternate", ext } -> one-time storage slot
// POST   { action: "register", kind: "photo", slot, path, fileName }
// POST   { action: "register", kind: "alternate", months, path, fileName, size }
// DELETE { documentId }

import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getServiceClient } from "@/lib/supabase";
import { UUID } from "@/lib/agents/catalog";
import { isSlot } from "@/lib/ic-deck/exhibits";
import { exhibitUploadSlot, registerPhoto, registerAlternate, listExhibits, removeExhibit } from "@/lib/ic-deck/exhibit-store";

export const dynamic = "force-dynamic";
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

async function dealOrNull(id: string) {
  if (!UUID.test(id)) return null;
  const { data } = await getServiceClient().from("deals").select("id").eq("id", id).maybeSingle();
  return data;
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  if (!await getCurrentUser(req)) return bad("Not authenticated", 401);
  const { id } = await props.params;
  if (!await dealOrNull(id)) return bad("Unknown deal", 404);
  return NextResponse.json(await listExhibits(id), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return bad("Not authenticated", 401);
  const { id } = await props.params;
  if (!await dealOrNull(id)) return bad("Unknown deal", 404);
  const body = await req.json().catch(() => null);
  const kind = body?.kind === "alternate" ? "alternate" : body?.kind === "photo" ? "photo" : null;
  if (!kind) return bad("Unknown exhibit kind");
  try {
    if (body.action === "upload-url") return NextResponse.json(await exhibitUploadSlot(id, kind, String(body.ext ?? "").toLowerCase()));
    if (body.action !== "register" || typeof body.path !== "string") return bad("Unknown action");
    const fileName = String(body.fileName ?? "upload").slice(0, 200);
    if (kind === "photo") {
      if (!isSlot(body.slot)) return bad("Unknown photo slot");
      return NextResponse.json(await registerPhoto(id, body.slot, body.path, fileName, user.email));
    }
    // Tied to the current UW version, like the helper's recalculations.
    const { data: version } = await getServiceClient().from("uw_versions").select("version_number").eq("deal_id", id)
      .order("version_number", { ascending: false }).limit(1).maybeSingle();
    if (!version) return bad("Save an underwriting version before attaching an alternate hold.", 422);
    return NextResponse.json(await registerAlternate(id, Number(body.months), version.version_number, body.path, fileName, Number(body.size) || 0, user.email));
  } catch (error) { return bad((error as Error).message, 422); }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  if (!await getCurrentUser(req)) return bad("Not authenticated", 401);
  const { id } = await props.params;
  if (!await dealOrNull(id)) return bad("Unknown deal", 404);
  const body = await req.json().catch(() => null);
  if (typeof body?.documentId !== "string" || !UUID.test(body.documentId)) return bad("Unknown document");
  try { await removeExhibit(id, body.documentId); return NextResponse.json({ ok: true }); }
  catch (error) { return bad((error as Error).message, 422); }
}
