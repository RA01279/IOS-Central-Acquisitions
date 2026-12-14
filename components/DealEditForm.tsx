"use client";
// components/DealEditForm.tsx
//
// Edit the property + deal facts on any deal page. Everything the intake
// form captures is editable after the fact.

import { useState } from "react";
import { useRouter } from "next/navigation";
import LocationPreview, { type LocationPoint } from "./LocationPreview";
import type { CenterbridgeInputs } from "@/lib/ic-deck/centerbridge";

// Rates are typed as percents and sent as decimals.
const pctIn = (v: number | null | undefined) => (v == null ? "" : String(Math.round(v * 1e6) / 1e4));
const pctOut = (v: FormDataEntryValue | null) => (v == null || String(v).trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v) / 100);

export default function DealEditForm({
  dealId,
  property,
  assetClass,
  marketingStatus,
  acquisitionType,
  ddEndOn,
  closingOn,
  contractPrice,
  closedPrice,
  owner,
  team,
  centerbridge,
}: {
  dealId: string;
  /** Saved Centerbridge returns test inputs (exec summary slide 25). */
  centerbridge?: CenterbridgeInputs | null;
  owner: string | null;
  team: { email: string; name: string }[];
  assetClass: string | null;
  ddEndOn: string | null;
  closingOn: string | null;
  contractPrice: number | null;
  closedPrice: number | null;
  property: {
    address: string | null;
    city: string | null;
    market: string | null;
    submarket: string | null;
    asset_type: string | null;
    lot_sf: number | null;
    building_sf: number | null;
    occupancy_status: string | null;
    walt_years: number | null;
    tenancy: string | null;
  };
  marketingStatus: string | null;
  acquisitionType: string | null;
}) {
  const router = useRouter();
  const [address,setAddress] = useState(property.address ?? "");
  const [city,setCity] = useState(property.city ?? "");
  const [market,setMarket] = useState(property.market ?? "");
  const [location,setLocation] = useState<LocationPoint | null>(null);
  const [open, setOpen] = useState(false);
  const [occupancy, setOccupancy] = useState(property.occupancy_status ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(e.currentTarget);
    try {
      const res = await fetch(`/api/deals/${dealId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_details",
          latitude: location?.latitude,
          longitude: location?.longitude,
          address: form.get("address"),
          city: form.get("city"),
          market: form.get("market"),
          submarket: form.get("submarket"),
          assetType: form.get("assetType"),
          assetClass: form.get("assetClass"),
          acres: form.get("acres"),
          buildingSf: form.get("buildingSf"),
          occupancyStatus: form.get("occupancyStatus"),
          waltYears: form.get("waltYears"),
          tenancy: form.get("tenancy"),
          marketingStatus: form.get("marketingStatus"),
          acquisitionType: form.get("acquisitionType"),
          ddEndOn: form.get("ddEndOn"),
          closingOn: form.get("closingOn"),
          contractPrice: form.get("contractPrice"),
          closedPrice: form.get("closedPrice"),
          assignedAnalyst: form.get("assignedAnalyst"),
          // Only these five; IRR and WALT overrides from the IC Deck page are kept.
          centerbridge: {
            marketType: form.get("cbMarketType") || null,
            dealType: form.get("cbDealType") || null,
            untrendedYoc: pctOut(form.get("cbUntrendedYoc")),
            stabilizedYoc: pctOut(form.get("cbStabilizedYoc")),
            marketProFormaYield: pctOut(form.get("cbMarketProFormaYield")),
          },
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Save failed");
      setOpen(false);
      router.refresh();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button className="secondary" onClick={() => setOpen(true)}>
        Edit details
      </button>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="inline-add-form">
      <label>
        Property address *
        <input name="address" value={address} onChange={e => {setAddress(e.target.value);setLocation(null);}} required />
      </label>
      {(address !== (property.address ?? "") || city !== (property.city ?? "") || market !== (property.market ?? "")) && <LocationPreview key={JSON.stringify([address,city,market])} address={address} city={city} market={market} value={location} onChange={setLocation} />}
      <div className="grid-2">
        <label>
          City
          <input name="city" value={city} onChange={e => {setCity(e.target.value);setLocation(null);}} />
        </label>
        <label>
          Market
          <input name="market" value={market} onChange={e => {setMarket(e.target.value);setLocation(null);}} />
        </label>
        <label>
          Submarket
          <input name="submarket" defaultValue={property.submarket ?? ""} />
        </label>
        <label>
          Owner
          <select name="assignedAnalyst" defaultValue={owner ?? ""}>
            <option value="">Unassigned</option>
            {team.map((t) => <option key={t.email} value={t.email}>{t.name}</option>)}
            {owner && !team.some((t) => t.email === owner) && <option value={owner}>{owner}</option>}
          </select>
        </label>
        <label>
          Pipeline
          <select name="assetClass" defaultValue={assetClass ?? "ios"}>
            <option value="ios">IOS</option>
            <option value="industrial">Industrial</option>
          </select>
        </label>
        <label>
          Asset type
          <select name="assetType" defaultValue={property.asset_type ?? "ios"}>
            <option value="ios">IOS</option>
            <option value="industrial">Industrial</option>
            <option value="flex">Flex</option>
            <option value="other">Other</option>
          </select>
        </label>
        <label>
          Acres
          <input
            name="acres"
            type="number"
            step="0.01"
            defaultValue={property.lot_sf ? (property.lot_sf / 43560).toFixed(2) : ""}
          />
        </label>
        <label>
          Building SF
          <input name="buildingSf" type="number" defaultValue={property.building_sf ?? ""} />
        </label>
        <label>
          Current occupancy
          <select
            name="occupancyStatus"
            value={occupancy}
            onChange={(e) => setOccupancy(e.target.value)}
          >
            <option value="">—</option>
            <option value="vacant">Vacant</option>
            <option value="occupied">Occupied</option>
          </select>
        </label>
        {occupancy === "occupied" ? (
          <label>
            WALT (years)
            <input
              name="waltYears"
              type="number"
              step="0.1"
              defaultValue={property.walt_years ?? ""}
            />
          </label>
        ) : (
          <span />
        )}
        <label>
          Tenancy
          <select name="tenancy" defaultValue={property.tenancy ?? ""}>
            <option value="">—</option>
            <option value="single_tenant">Single-tenant</option>
            <option value="multi_tenant">Multi-tenant</option>
          </select>
        </label>
        <label>
          Source
          <select name="marketingStatus" defaultValue={marketingStatus ?? ""}>
            <option value="">—</option>
            <option value="off_market">Off-Market</option>
            <option value="marketed">Marketed</option>
          </select>
        </label>
        <label>
          Acquisition type
          <select name="acquisitionType" defaultValue={acquisitionType ?? ""}>
            <option value="">—</option>
            <option value="standard">Standard</option>
            <option value="slb">Sale-leaseback (SLB)</option>
            <option value="unsolicited">Unsolicited</option>
          </select>
        </label>
        <label>
          DD expires
          <input name="ddEndOn" type="date" defaultValue={ddEndOn ?? ""} />
        </label>
        <label>
          Target closing
          <input name="closingOn" type="date" defaultValue={closingOn ?? ""} />
        </label>
        <label>
          Contract price ($)
          <input
            name="contractPrice"
            type="number"
            step="1000"
            defaultValue={contractPrice ?? ""}
            placeholder="agreed PSA price"
          />
        </label>
        <label>
          Final closing price ($)
          <input
            name="closedPrice"
            type="number"
            step="1000"
            defaultValue={closedPrice ?? ""}
            placeholder="what it actually closed at"
          />
        </label>
      </div>
      <fieldset>
        <legend>Centerbridge returns test</legend>
        <p className="hint">Fills the exec summary’s Centerbridge slide. Unlevered IRR and WALT come from the model (override them on the IC Deck page).</p>
        <div className="grid-2">
          <label>
            Market type
            <select name="cbMarketType" defaultValue={centerbridge?.marketType ?? ""}>
              <option value="">—</option>
              <option value="existing">Existing</option>
              <option value="growth">Growth</option>
            </select>
          </label>
          <label>
            Deal type
            <select name="cbDealType" defaultValue={centerbridge?.dealType ?? ""}>
              <option value="">—</option>
              <option value="single-user">Single-user (100% leased)</option>
              <option value="lease-up">Lease-up</option>
            </select>
          </label>
          <label>
            Untrended yield on cost (%)
            <input name="cbUntrendedYoc" type="number" step="0.01" min="0" max="100" inputMode="decimal" defaultValue={pctIn(centerbridge?.untrendedYoc)} />
          </label>
          <label>
            Stabilized yield on cost (%)
            <input name="cbStabilizedYoc" type="number" step="0.01" min="0" max="100" inputMode="decimal" defaultValue={pctIn(centerbridge?.stabilizedYoc)} />
          </label>
          <label>
            Market-wide stabilized yield, pro forma for this deal (%)
            <input name="cbMarketProFormaYield" type="number" step="0.01" min="0" max="100" inputMode="decimal" defaultValue={pctIn(centerbridge?.marketProFormaYield)} />
          </label>
        </div>
      </fieldset>
      {error && <p className="error">{error}</p>}
      <div className="stage-actions" style={{ marginBottom: 0 }}>
        <button type="submit" disabled={busy}>
          {busy ? "Saving…" : "Save changes"}
        </button>
        <button type="button" className="secondary" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
