import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase";
import { logDealEvent, isValidAcqStage, STAGE_LABELS } from "@/lib/deals";
import { fireStageChangeWebhook } from "@/lib/webhooks";
import { getCurrentUser, canConfirmPsa } from "@/lib/auth";
import { canonicalMarket } from "@/lib/markets";
import { generateSchedule, syncDealDates } from "@/lib/diligence-db";
import { listTeam } from "@/lib/team";
import { closeStaleStageTasks, createStageTasks } from "@/lib/stage-tasks-db";
import { icRequiredForPsa, isApproval, listIcDecisions } from "@/lib/ic-decisions";
import { parseMoney, parseRate } from "@/lib/money";
import { transitionError, validDate } from "@/lib/stage-rules";
import { geocodeAddress } from "@/lib/geocode";
import { validCoordinates } from "@/lib/location";
import { mergeCenterbridgeInputs } from "@/lib/ic-deck/centerbridge";

// A price off a form: "4,200,000" / "$4.2M" -> 4200000, or null when there's
// no usable positive number. The DB has CHECK (> 0) on both price columns, so a
// zero or a stray character has to become null rather than reach Postgres.

// Every stage move goes through here so the audit event and the outbound
// webhook fire in exactly one place per transition.
async function advance(
  dealId: string,
  toStage: string,
  eventType: string,
  detail: Record<string, unknown>,
  actor: string,
  extraColumns: Record<string, unknown> = {}
) {
  const supabase = getServiceClient();
  const { data: before, error: readError } = await supabase
    .from("deals")
    .select("stage")
    .eq("id", dealId)
    .maybeSingle();

  if (readError || !before) return { error: "Deal not found or unavailable" };
  const invalid = transitionError(before.stage, toStage, eventType === "stage_corrected");
  if (invalid) return { error: invalid };
  const { error } = await supabase.rpc("transition_deal", {
    p_id: dealId, p_expected: before.stage, p_to: toStage,
    p_event: eventType, p_detail: detail, p_actor: actor, p_columns: extraColumns,
  });
  if (error) return { error: error.message };

  // Moving forward hands the deal that stage's checklist; corrections don't.
  if (eventType !== "stage_corrected") await createStageTasks(dealId, toStage, actor);
  // ...and retires the earlier stages' checklist items it no longer needs.
  await closeStaleStageTasks(dealId, toStage);
  await fireStageChangeWebhook(dealId, { from: before?.stage ?? null, to: toStage, actor });
  return { error: null };
}

// PATCH /api/deals/[id]
// body:
//   { action: "move_to_pipeline" }                         -- Outreach -> Prospect
//   { action: "mark_offered" }
//   { action: "confirm_psa" }                              -- gated by canConfirmPsa()
//   { action: "move_to_due_diligence", ddEndOn, closingOn } -- PSA executed
//   { action: "mark_closed", closedOn }                     -- deal closed
//   { action: "set_acq_stage", toStage: "uw" }              -- stage correction
//   { action: "set_targeting", ... }                        -- archive scoring
//   { action: "update_details", ... }                       -- edit deal + property
//   { action: "provide_mla", ...mlaFields }                 -- fills in MLA after a request
export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const user = await getCurrentUser(req as any);
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const body = await req.json();
  const supabase = getServiceClient();
  // Validate before any property or deal writes, including optional prices.
  try {
    for (const field of ["contractPrice", "closedPrice"]) {
      if (field in body) body[field] = parseMoney(body[field]);
    }
    for (const field of ["ddEndOn", "closingOn", "closedOn", "psaEffectiveOn"]) {
      if (body[field] && !validDate(body[field])) throw new Error("Enter a valid calendar date");
    }
  } catch (error) { return NextResponse.json({ error: (error as Error).message }, { status: 400 }); }

  if (body.action === "start_underwriting") {
    const { error } = await advance(params.id, "uw", "advanced_to_uw", { via: "manual_stage_action" }, user.email);
    if (error) return NextResponse.json({ error }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  // Owner will entertain an offer: the deal joins the pipeline as a Prospect.
  if (body.action === "move_to_pipeline") {
    const { error } = await advance(params.id, "prospect", "moved_to_pipeline", { from: "outreach" }, user.email);
    if (error) return NextResponse.json({ error }, { status: 409 });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "mark_offered") {
    const { error } = await advance(params.id, "offered", "marked_offered", {}, user.email);
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "confirm_psa") {
    if (!canConfirmPsa(user.email)) {
      return NextResponse.json(
        { error: "Only Rhett/John can confirm Moving to PSA" },
        { status: 403 }
      );
    }
    // Optionally (REQUIRE_IC_APPROVAL_FOR_PSA=1) IC must have approved first.
    if (icRequiredForPsa() && !isApproval((await listIcDecisions(params.id))[0])) {
      return NextResponse.json({ error: "Record an IC approval (IC Deck tab) before moving to PSA" }, { status: 400 });
    }
    // The PSA price is usually agreed by the time this is confirmed. Optional --
    // a missing price must not block the stage move -- and only written when
    // present, so confirming without one can't wipe a price already recorded.
    const contractPrice = parseMoney(body.contractPrice);
    const { error } = await advance(
      params.id,
      "moving_to_psa",
      "confirmed_psa",
      contractPrice === null ? {} : { contract_price: contractPrice },
      user.email,
      contractPrice === null ? {} : { contract_price: contractPrice }
    );
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  // PSA executed -> the deal enters Due Diligence, carrying the two dates the
  // morning brief warns on. Both optional: a DD period that isn't pinned down
  // yet shouldn't block the stage move.
  if (body.action === "move_to_due_diligence") {
    const columns: Record<string, unknown> = {
      dd_end_on: body.ddEndOn ?? null,
      closing_on: body.closingOn ?? null,
    };
    // By PSA execution the contract price is known for certain. Same rule as
    // above: only written when present.
    const contractPrice = parseMoney(body.contractPrice);
    if (contractPrice !== null) columns.contract_price = contractPrice;

    const { error } = await advance(
      params.id,
      "due_diligence",
      "entered_due_diligence",
      columns,
      user.email,
      columns
    );
    if (error) return NextResponse.json({ error }, { status: 500 });
    // With the PSA date in hand, lay out the diligence schedule (Diligence tab).
    // The stage move has already happened; a schedule failure is reported, not fatal.
    if (body.psaEffectiveOn) {
      try {
        await generateSchedule(
          params.id,
          { psaEffectiveOn: body.psaEffectiveOn, ddEndOn: body.ddEndOn ?? null, closingOn: body.closingOn ?? null },
          user.email
        );
      } catch (err: any) {
        return NextResponse.json({ ok: true, warning: `In Due Diligence, but the schedule wasn't created: ${err.message}` });
      }
    }
    return NextResponse.json({ ok: true });
  }

  // Closed. closed_on is what the home screen's date ranges count on, so it's
  // required rather than defaulted silently to today.
  if (body.action === "mark_closed") {
    if (!body.closedOn) {
      return NextResponse.json({ error: "A closing date is required" }, { status: 400 });
    }
    // The closing price is required here, unlike the contract price. This is the
    // number that ends up in the boss's closed subtotal, and a closing with no
    // price forces that subtotal to fall back to an offer -- which is the exact
    // problem these columns exist to remove.
    const closedPrice = parseMoney(body.closedPrice);
    if (closedPrice === null) {
      return NextResponse.json(
        { error: "A closing price is required (this is what the closed totals report)" },
        { status: 400 }
      );
    }
    const columns = { closed_on: body.closedOn, closed_price: closedPrice };
    const { error } = await advance(
      params.id,
      "closed",
      "marked_closed",
      columns,
      user.email,
      columns
    );
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  // Stage correction -- lets a deal move BACKWARD when someone advanced it by
  // mistake. Any acquisition stage is a legal target; the DB constraint still
  // guards against cross-pipeline stages. Moving back out of Closed clears the
  // closing date AND price, otherwise an un-closed deal keeps contributing to
  // the closing totals. contract_price is deliberately NOT cleared -- the PSA
  // price is still true after a mis-click is corrected.
  if (body.action === "set_acq_stage") {
    const toStage = body.toStage;
    if (!isValidAcqStage(toStage)) {
      return NextResponse.json({ error: "Not a valid acquisition stage" }, { status: 400 });
    }
    const { error } = await advance(
      params.id,
      toStage,
      "stage_corrected",
      { to: toStage, label: STAGE_LABELS[toStage] ?? toStage },
      user.email,
      toStage === "closed" ? {} : { closed_on: null, closed_price: null }
    );
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true });
  }

  // Target repository scoring on archived deals: why it's parked, how badly
  // we want it (1-5), and when to re-approach the owner.
  if (body.action === "set_targeting") {
    const { error } = await supabase
      .from("deals")
      .update({
        disposition: body.disposition ?? null,
        pursuit_score: body.pursuitScore ?? null,
        follow_up_on: body.followUpOn ?? null,
      })
      .eq("id", params.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await logDealEvent(
      params.id,
      "targeting_updated",
      { disposition: body.disposition ?? null, score: body.pursuitScore ?? null, follow_up: body.followUpOn ?? null },
      user.email
    );
    return NextResponse.json({ ok: true });
  }

  // Edit deal + property details in one shot ("all things editable").
  // Recorded so /ic can list recently exported decks.
  if (body.action === "log_ic_export") {
    const kind = ["summary_slide", "exec_deck", "demand_map"].includes(body.kind) ? body.kind : "summary_slide";
    await logDealEvent(params.id, "ic_deck_exported", { kind, view: typeof body.view === "string" ? body.view.slice(0, 200) : null }, user.email);
    return NextResponse.json({ ok: true });
  }

  // The summary's "Next dates" and the Rent Upside input. Only the keys sent
  // are written, so the dates card and the rent form can save independently.
  if (body.action === "update_milestones") {
    const map: Record<string, string> = {
      callForOffersOn: "call_for_offers_on",
      icOn: "ic_on",
      loiResponseDueOn: "loi_response_due_on",
      phase1OrderedOn: "phase1_ordered_on",
    };
    const update: Record<string, unknown> = {};
    for (const [k, col] of Object.entries(map)) {
      if (!(k in body)) continue;
      if (body[k] && !validDate(body[k])) return NextResponse.json({ error: "Enter a valid calendar date" }, { status: 400 });
      update[col] = body[k] || null;
    }
    if ("inPlaceRent" in body) {
      // A rate, not a price: ".80" and "$0.875" per SF are normal, so this
      // takes a leading decimal point and up to four places (parseMoney
      // wants a price and threw on ".80", which surfaced as an empty 500).
      const rent = parseRate(body.inPlaceRent);
      if (rent === undefined) return NextResponse.json({ error: "Enter the rent as a number, e.g. 0.80 or 18,500" }, { status: 400 });
      const basis = body.inPlaceRentBasis ?? null;
      const BASES = ["per_acre_monthly", "per_sf_bldg_monthly", "per_sf_bldg_annual", "per_sf_land_monthly", "total_monthly"];
      if (rent !== null && !BASES.includes(basis)) return NextResponse.json({ error: "Pick how the rent is quoted" }, { status: 400 });
      update.in_place_rent = rent;
      update.in_place_rent_basis = rent === null ? null : basis;
    }
    // The seller's ask -- for a portfolio site, the price allocated to it.
    // Blank clears it.
    if ("askingPrice" in body) {
      let ask: number | null;
      try {
        ask = parseMoney(body.askingPrice);
      } catch (err) {
        return NextResponse.json({ error: (err as Error).message }, { status: 400 });
      }
      if (ask !== null && !(ask > 0)) return NextResponse.json({ error: "Enter a positive price" }, { status: 400 });
      update.asking_price = ask;
    }
    // Typed as a percent (6.5), stored as a fraction like the model's.
    // Blank clears it, so the model's exit cap applies again.
    if ("exitCapPct" in body) {
      const raw = String(body.exitCapPct ?? "").replace(/%/g, "").trim();
      const pct = raw === "" ? null : Number(raw);
      if (pct !== null && !(Number.isFinite(pct) && pct > 0 && pct < 25)) {
        return NextResponse.json({ error: "Enter the exit cap as a percent between 0 and 25, e.g. 6.5" }, { status: 400 });
      }
      update.exit_cap_rate = pct === null ? null : pct / 100;
    }
    if ("icRecommendation" in body) {
      const text = typeof body.icRecommendation === "string" ? body.icRecommendation.trim().slice(0, 1200) : "";
      update.ic_recommendation = text || null;
    }
    if (!Object.keys(update).length) return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    const { error } = await supabase.from("deals").update(update).eq("id", params.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await logDealEvent(params.id, "milestones_edited", update, user.email);
    return NextResponse.json({ ok: true });
  }

  if (body.action === "update_details") {
    const { data: deal } = await supabase
      .from("deals")
      .select("property_id,stage,closed_price,asset_class,centerbridge_inputs")
      .eq("id", params.id)
      .single();
    if (!deal) return NextResponse.json({ error: "Deal not found" }, { status: 404 });
    // Everything that can be rejected is rejected before the first write, so
    // the property and deal halves of this edit can't end up half-saved.
    for (const [field, label] of [["acres", "Acres"], ["buildingSf", "Building SF"], ["waltYears", "WALT"]] as const) {
      const v = body[field];
      if (v != null && v !== "" && !(Number.isFinite(Number(v)) && Number(v) >= 0)) {
        return NextResponse.json({ error: `${label} must be a number` }, { status: 400 });
      }
    }
    if (deal.stage === "closed" && "closedPrice" in body && body.closedPrice == null) {
      return NextResponse.json({ error: "A closed deal must retain its closing price" }, { status: 400 });
    }

    if (deal.property_id) {
      const { data: existingProperty } = await supabase.from("properties").select("address,city,market,longitude").eq("id", deal.property_id).single();
      // One spelling per metro, settled before the change check so retyping
      // "DFW" for a deal already in Dallas isn't treated as a move.
      if ("market" in body) body.market = canonicalMarket(body.market, body.city, body.longitude ?? existingProperty?.longitude);
      const locationChanged = existingProperty && ["address", "city", "market"].some(key => key in body && String(body[key] ?? "").trim() !== String((existingProperty as any)[key] ?? "").trim());
      let locationUpdate = {};
      if (locationChanged) {
        const g = validCoordinates(body) ? { lat: Number(body.latitude), lng: Number(body.longitude), precision: "manual" } : await geocodeAddress([body.address, body.city, body.market], { requirePrecise: true });
        if (!g) return NextResponse.json({ error: "The changed address needs a verified location. Check Google or place a pin in this form before saving." }, { status: 400 });
        locationUpdate = { latitude: g.lat, longitude: g.lng, geocode_precision: g.precision, geocoded_at: new Date().toISOString() };
      }
      const { error: propErr } = await supabase
        .from("properties")
        .update({
          address: body.address,
          ...locationUpdate,
          city: body.city || null,
          market: body.market || null,
          submarket: body.submarket || null,
          asset_type: body.assetType || null,
          lot_sf: body.acres ? Math.round(Number(body.acres) * 43560) : null,
          building_sf: body.buildingSf ? Number(body.buildingSf) : null,
          occupancy_status: body.occupancyStatus || null,
          walt_years:
            body.occupancyStatus === "occupied" && body.waltYears ? Number(body.waltYears) : null,
          tenancy: body.tenancy || null,
        })
        .eq("id", deal.property_id);
      if (propErr) return NextResponse.json({ error: propErr.message }, { status: 500 });
    }

    const dealUpdate: Record<string, unknown> = {
      marketing_status: body.marketingStatus || null,
      acquisition_type: body.acquisitionType || null,
      dd_end_on: body.ddEndOn || null,
      closing_on: body.closingOn || null,
      // Both prices are clearable here (unlike the stage transitions, where a
      // blank must not wipe a recorded price) -- the edit form always submits
      // both fields, so a cleared input genuinely means "remove this".
      ...("contractPrice" in body ? { contract_price: body.contractPrice } : {}),
      ...("closedPrice" in body ? { closed_price: body.closedPrice } : {}),
    };
    // asset_class is NOT NULL -- only write it when a valid value came in, so a
    // caller that omits the field can't null out which pipeline a deal is in.
    // Owner: one of Hopper's users, or blank for unassigned.
    if ("assignedAnalyst" in body) {
      const owner = String(body.assignedAnalyst ?? "").trim().toLowerCase();
      if (owner && !(await listTeam()).some((t) => t.email === owner)) {
        return NextResponse.json({ error: "The owner must be a Hopper user" }, { status: 400 });
      }
      dealUpdate.assigned_analyst = owner || null;
    }
    if (body.assetClass === "ios" || body.assetClass === "industrial") {
      dealUpdate.asset_class = body.assetClass;
      if (body.assetClass !== deal.asset_class) dealUpdate.classification_basis = `User selected ${body.assetClass} on edit`;
    }
    // Centerbridge returns test inputs (exec summary slide 25). Only the fields
    // sent are changed: the IRR and WALT overrides set on the IC Deck page stay.
    const centerbridge = mergeCenterbridgeInputs((deal as any).centerbridge_inputs, body.centerbridge);
    if (centerbridge) dealUpdate.centerbridge_inputs = centerbridge;

    const { error: dealErr } = await supabase
      .from("deals")
      .update(dealUpdate)
      .eq("id", params.id);
    if (dealErr) return NextResponse.json({ error: dealErr.message }, { status: 500 });
    // DD expiry and closing are also milestones on the Diligence tab.
    await syncDealDates(params.id).catch(() => {});

    await logDealEvent(params.id, "details_edited", {}, user.email);
    return NextResponse.json({ ok: true });
  }

  if (body.action === "provide_mla") {
    const { data: mla, error: mlaError } = await supabase.from("mla_data").insert({
      deal_id: params.id,
      market_base_rent: body.marketBaseRent ?? null,
      term_years: body.termYears ?? null,
      term_months: body.termMonths ?? null,
      renewal_probability: body.renewalProbability ?? null,
      months_vacant: body.monthsVacant ?? null,
      free_rent_months: body.freeRentMonths ?? null,
      ti_new: body.tiNew ?? null,
      ti_renew: body.tiRenew ?? null,
      lc_new_pct: body.lcNewPct ?? null,
      lc_renew_pct: body.lcRenewPct ?? null,
      recovery_type: body.recoveryType ?? null,
      provided_by: user.email,
      provided_at: new Date().toISOString(),
    }).select("id").single();
    if (mlaError) return NextResponse.json({ error: mlaError.message }, { status: 500 });

    const { error: dealError } = await supabase
      .from("deals")
      .update({ mla_status: "provided" })
      .eq("id", params.id);
    if (dealError) {
      // Undo the MLA row so a retry doesn't stack a second one.
      await supabase.from("mla_data").delete().eq("id", mla.id);
      return NextResponse.json({ error: dealError.message }, { status: 500 });
    }

    await logDealEvent(params.id, "mla_provided", {}, user.email);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

// DELETE /api/deals/[id]
// Permanent removal, for duplicates and deals entered in error. Child rows
// (mla_data, uw_versions, documents, deal_events, deal_contacts, activities,
// tasks) all cascade via FK. The property row is deleted too when no other
// deal references it, so a duplicate intake leaves nothing behind. Files in
// storage are left as-is -- harmless orphans, cheap to keep.
export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const user = await getCurrentUser(req as any);
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const supabase = getServiceClient();

  const { data: deal, error: findError } = await supabase
    .from("deals")
    .select("id, property_id, stage, portfolio_asset_id")
    .eq("id", params.id)
    .single();
  if (findError || !deal) return NextResponse.json({ error: "Deal not found" }, { status: 404 });
  // A closed deal (or one tied to an owned asset) is the asset's purchase
  // record; deleting it would leave the asset marked owned with no deal behind
  // it. In-contract deals carry money and dates -- only the PSA signers delete
  // those, and archiving is usually what's wanted.
  if (deal.stage === "closed" || deal.portfolio_asset_id) {
    return NextResponse.json({ error: "Closed deals can't be deleted. Record a sale on the asset instead." }, { status: 400 });
  }
  if (["moving_to_psa", "due_diligence"].includes(deal.stage) && !canConfirmPsa(user.email)) {
    return NextResponse.json({ error: "Only Rhett/John can delete a deal that's under contract. Archive it instead." }, { status: 403 });
  }

  const { error: delError } = await supabase.from("deals").delete().eq("id", params.id);
  if (delError) return NextResponse.json({ error: delError.message }, { status: 500 });

  if (deal.property_id) {
    const { data: siblings } = await supabase
      .from("deals")
      .select("id")
      .eq("property_id", deal.property_id)
      .limit(1);
    if (!siblings || siblings.length === 0) {
      const { error: propError } = await supabase.from("properties").delete().eq("id", deal.property_id);
      // The deal is gone either way; say so rather than hiding a stray property.
      if (propError) return NextResponse.json({ ok: true, warning: `Deal deleted, but its property row remains: ${propError.message}` });
    }
  }

  return NextResponse.json({ ok: true });
}
