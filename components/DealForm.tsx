"use client";
// components/DealForm.tsx
//
// The single intake point for v1.
// - Occupancy: vacant or occupied; if occupied, WALT (weighted average lease
//   term remaining, in years) opens inline.
// - MLA status drives which fields show:
//   - "provided": the full MLA - Base Case field set opens inline
//   - "requested": no extra fields -- notifies the market lead on submit
//   - "assumed": no extra fields -- analyst proceeds on their own judgment

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import BrokerPicker, { brokerEntriesOf, unresolvedBrokers, type PickedBroker } from "./BrokerPicker";
import LocationPreview, { type LocationPoint } from "./LocationPreview";
import type { DealImport } from "@/lib/agents/deal-import";
import type { ImportedFile } from "./DealImport";

type MlaChoice = "provided" | "requested" | "assumed";
type Occupancy = "" | "vacant" | "occupied";

// `prefill` comes from New Deal > Import (an OM or broker email). The parent
// remounts this form with a new key when an import lands, so the uncontrolled
// fields pick up their new defaultValues.
export default function DealForm({ prefill, importedFile }: { prefill?: DealImport["fields"] | null; importedFile?: ImportedFile | null } = {}) {
  const f = prefill ?? null;
  const [address, setAddress] = useState(f?.address ?? "");
  const [city, setCity] = useState(f?.city ?? "");
  const [state, setState] = useState(f?.state ?? "");
  const [market, setMarket] = useState(f?.market ?? f?.city ?? "");
  const [location, setLocation] = useState<LocationPoint | null>(null);
  const router = useRouter();
  const [mlaChoice, setMlaChoice] = useState<MlaChoice>("requested");
  const [occupancy, setOccupancy] = useState<Occupancy>(f?.occupancy ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intakeKey = useRef<string | undefined>(undefined);
  const [substantialYard,setSubstantialYard] = useState(false);
  const [pipeline,setPipeline] = useState<string>(f?.assetClass ?? "");
  const [duplicates, setDuplicates] = useState<{id:string;address:string;city:string;stage:string}[]>([]);
  const [buyerBrokers, setBuyerBrokers] = useState<PickedBroker[]>([]);
  const [sellerBrokers, setSellerBrokers] = useState<PickedBroker[]>([]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!location) { setError("Check the property location with Google or place a pin before creating the deal."); return; }
    const unsure = unresolvedBrokers([...buyerBrokers, ...sellerBrokers]);
    if (unsure.length) { setError(`Confirm who ${unsure.join(" and ")} is under Brokers: pick the existing contact or add them as new.`); return; }
    setSubmitting(true);
    setError(null);
    setDuplicates([]);
    intakeKey.current ??= crypto.randomUUID();

    const form = new FormData(e.currentTarget);
    const num = (key: string) => (form.get(key) ? Number(form.get(key)) : undefined);

    const mla =
      mlaChoice === "provided"
        ? {
            status: "provided" as const,
            marketBaseRent: num("marketBaseRent"),
            termYears: num("termYears"),
            termMonths: num("termMonths"),
            renewalProbability: num("renewalProbability"),
            monthsVacant: num("monthsVacant"),
            freeRentMonths: num("freeRentMonths"),
            tiNew: num("tiNew"),
            tiRenew: num("tiRenew"),
            lcNewPct: num("lcNewPct"),
            lcRenewPct: num("lcRenewPct"),
            recoveryType: (form.get("recoveryType") as string) || undefined,
          }
        : { status: mlaChoice };

    const payload = {
      intakeKey: intakeKey.current,
      callForOffersOn: form.get("callForOffersOn") || null,
      deadlineSourceDate: form.get("deadlineSourceDate") || null,
      deadlineSourceQuote: form.get("deadlineSourceQuote") || null,
      latitude: location?.latitude,
      longitude: location?.longitude,
      geocodePrecision: location?.geocode_precision,
      state,
      address: form.get("address"),
      market: form.get("market"),
      city: (form.get("city") as string) || undefined,
      assetType: form.get("assetType"),
      assetClass: substantialYard ? "ios" : pipeline,
      substantialYard,
      acres: form.get("acres") ? Number(form.get("acres")) : undefined,
      buildingSf: form.get("buildingSf") ? Number(form.get("buildingSf")) : undefined,
      askingPrice: (form.get("askingPrice") as string) || undefined,
      marketingStatus: (form.get("marketingStatus") as string) || undefined,
      acquisitionType: (form.get("acquisitionType") as string) || undefined,
      occupancyStatus: occupancy || undefined,
      // WALT only matters when occupied; send undefined otherwise.
      waltYears: occupancy === "occupied" ? num("waltYears") : undefined,
      tenancy: (form.get("tenancy") as string) || undefined,
      currentOwnerName: (form.get("currentOwnerName") as string) || undefined,
      // Saved to Contacts (or matched there) and linked to the deal.
      buyerBrokers: brokerEntriesOf(buyerBrokers),
      sellerBrokers: brokerEntriesOf(sellerBrokers),
      sourceBrokerId: form.get("sourceBrokerId") || undefined,
      mla,
      // Centerbridge returns test (exec summary slide 25). Percents typed,
      // decimals sent; blank fields stay blank.
      centerbridge: {
        marketType: (form.get("cbMarketType") as string) || null,
        dealType: (form.get("cbDealType") as string) || null,
        untrendedYoc: num("cbUntrendedYoc") != null ? num("cbUntrendedYoc")! / 100 : null,
        stabilizedYoc: num("cbStabilizedYoc") != null ? num("cbStabilizedYoc")! / 100 : null,
        marketProFormaYield: num("cbMarketProFormaYield") != null ? num("cbMarketProFormaYield")! / 100 : null,
      },
    };

    try {
      const res = await fetch("/api/deals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.json();
        if (res.status === 409) setDuplicates(body.duplicates ?? []);
        throw new Error(body.error ?? "Failed to create deal");
      }
      const { deal } = await res.json();
      // File the imported OM to the new deal. A failure here must not lose
      // the deal that was just created -- it can be re-uploaded from Notes.
      if (importedFile) {
        await fetch(`/api/deals/${deal.id}/documents`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ importPath: importedFile.path, fileName: importedFile.name }),
        }).catch(() => {});
      }
      router.push(`/deals/${deal.id}`);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="deal-form">
      <fieldset><legend>Explicit offer deadline (optional)</legend>
        <label>Call for offers date<input name="callForOffersOn" type="date" defaultValue={f?.callForOffersOn??""}/></label>
        <label>Original source date<input name="deadlineSourceDate" type="date" defaultValue={f?.deadlineSourceDate??""}/></label>
        <label>Verbatim quote / source reference<input name="deadlineSourceQuote" defaultValue={f?.deadlineSourceQuote??""}/></label>
        <p className="hint">Unknown or ambiguous dates stay blank. Confirm the year and source before creating.</p>
      </fieldset>
      {duplicates.map(match => <p key={match.id}><a href={`/deals/${match.id}`}>Open {match.address}, {match.city} ({match.stage})</a></p>)}
      <p className="hint">Choose IOS when a warehouse has a substantial, separately usable outdoor storage yard. Ordinary parking or loading areas alone do not establish IOS.</p>
      <label>
        Property address
        <input name="address" required value={address} onChange={e => { setAddress(e.target.value); setLocation(null); }} />
      </label>

      <label>State<input value={state} maxLength={2} placeholder="TX" onChange={e => { setState(e.target.value.toUpperCase()); setLocation(null); }} /></label>
      <LocationPreview key={JSON.stringify([address,city,state,market])} address={address} city={city} state={state} market={market} value={location} onChange={setLocation} />
      <div className="grid-2">
        <label>
          City
          <input name="city" value={city} onChange={e => { setCity(e.target.value); setLocation(null); }} />
        </label>
        <label>
          Market
          <input name="market" value={market} onChange={e => { setMarket(e.target.value); setLocation(null); }} />
        </label>
        <label>
          Current owner
          <input name="currentOwnerName" defaultValue={f?.currentOwner ?? ""} placeholder="Seller — created as a contact automatically" />
        </label>
        <label>
          Source
          <select name="marketingStatus" defaultValue={f?.marketingStatus ?? "off_market"}>
            <option value="off_market">Off-Market</option>
            <option value="marketed">Marketed</option>
          </select>
        </label>
        <label>
          Acquisition type
          <select name="acquisitionType" defaultValue={f?.acquisitionType ?? "standard"}>
            <option value="standard">Standard</option>
            <option value="slb">Sale-leaseback (SLB)</option>
            <option value="unsolicited">Unsolicited</option>
          </select>
        </label>
      </div>

      <div className="grid-2">
        <div className="picker-field">
          Buyer broker
          <BrokerPicker value={buyerBrokers} onChange={setBuyerBrokers} placeholder="Broker repping us" />
        </div>
        <div className="picker-field">
          Sales broker
          <BrokerPicker value={sellerBrokers} onChange={setSellerBrokers} initialText={f?.sellerBroker} initialPeople={f?.sellerBrokers} placeholder="Broker repping the seller" />
        </div>
        <p className="hint" style={{ gridColumn: "1 / -1", margin: 0 }}>
          Brokers are saved to Contacts and linked to this deal, so their scorecard counts it.
        </p>
      </div>

      <div className="grid-2">
        <label>
          Pipeline
          <select name="assetClass" value={substantialYard ? "ios" : pipeline} onChange={e=>setPipeline(e.target.value)} disabled={substantialYard} required>
            <option value="" disabled>Choose pipeline</option>
            <option value="ios">IOS</option>
            <option value="industrial">Industrial</option>
          </select>
        </label>
        <label>
          Asset type
          <select name="assetType" defaultValue={f?.assetClass === "industrial" ? "industrial" : "ios"}>
            <option value="ios">IOS</option>
            <option value="industrial">Industrial</option>
            <option value="flex">Flex</option>
            <option value="other">Other</option>
          </select>
        </label>
      </div>

      <label><input type="checkbox" checked={substantialYard} onChange={e=>setSubstantialYard(e.target.checked)}/> This property has a substantial, separately usable outdoor storage yard (classify as IOS)</label>

      <div className="grid-2">
        <label>
          Acres
          <input name="acres" type="number" step="0.01" placeholder="converts to lot SF" defaultValue={f?.acres != null ? Math.round(f.acres * 100) / 100 : ""} />
        </label>
        <label>
          Building SF
          <input name="buildingSf" type="number" defaultValue={f?.buildingSf ?? ""} />
        </label>
        <label>
          Asking price
          <input name="askingPrice" placeholder="Seller's ask, e.g. 8.4M (optional)" defaultValue={f?.askingPrice != null ? Math.round(f.askingPrice).toLocaleString("en-US") : ""} />
        </label>
      </div>

      <div className="grid-2">
        <label>
          Current occupancy
          <select
            name="occupancyStatus"
            value={occupancy}
            onChange={(e) => setOccupancy(e.target.value as Occupancy)}
          >
            <option value="">Unknown / not verified</option>
            <option value="vacant">Vacant</option>
            <option value="occupied">Occupied</option>
          </select>
        </label>
        <label>
          Tenancy
          <select name="tenancy" defaultValue={f?.tenancy ?? ""}>
            <option value="">—</option>
            <option value="single_tenant">Single-tenant</option>
            <option value="multi_tenant">Multi-tenant</option>
          </select>
        </label>
        {occupancy === "occupied" && (
          <label>
            WALT (years)
            <input name="waltYears" type="number" step="0.1" min="0" defaultValue={f?.waltYears ?? ""} />
          </label>
        )}
      </div>

      <fieldset>
        <legend>Centerbridge returns test (optional)</legend>
        <p className="hint">
          Fills the exec summary’s Centerbridge slide. Unlevered IRR and WALT come from the model; you can change these later on the IC Deck page.
        </p>
        <div className="grid-2">
          <label>
            Market type
            <select name="cbMarketType" defaultValue="">
              <option value="">—</option>
              <option value="existing">Existing</option>
              <option value="growth">Growth</option>
            </select>
          </label>
          <label>
            Deal type
            <select name="cbDealType" defaultValue="">
              <option value="">—</option>
              <option value="single-user">Single-user (100% leased)</option>
              <option value="lease-up">Lease-up</option>
            </select>
          </label>
          <label>
            Untrended yield on cost (%)
            <input name="cbUntrendedYoc" type="number" step="0.01" min="0" max="100" inputMode="decimal" />
          </label>
          <label>
            Stabilized yield on cost (%)
            <input name="cbStabilizedYoc" type="number" step="0.01" min="0" max="100" inputMode="decimal" />
          </label>
          <label>
            Market-wide stabilized yield, pro forma for this deal (%)
            <input name="cbMarketProFormaYield" type="number" step="0.01" min="0" max="100" inputMode="decimal" />
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>MLA status</legend>
        {(["provided", "requested", "assumed"] as MlaChoice[]).map((choice) => (
          <label key={choice} className="radio-row">
            <input
              type="radio"
              name="mlaChoice"
              value={choice}
              checked={mlaChoice === choice}
              onChange={() => setMlaChoice(choice)}
            />
            {choice === "provided" && "Provided now"}
            {choice === "requested" && "Request from market lead"}
            {choice === "assumed" && "Use assumptions"}
          </label>
        ))}
      </fieldset>

      {mlaChoice === "provided" && (
        <div className="grid-2">
          <label>
            Market base rent ($/SF/mo)
            <input name="marketBaseRent" type="number" step="0.01" />
          </label>
          <label>
            Recovery type
            <input name="recoveryType" placeholder="e.g. Continue Prior" />
          </label>
          <label>
            Term (years)
            <input name="termYears" type="number" step="0.1" />
          </label>
          <label>
            Term (months, if partial)
            <input name="termMonths" type="number" />
          </label>
          <label>
            Renewal probability (0–1)
            <input name="renewalProbability" type="number" step="0.01" min="0" max="1" />
          </label>
          <label>
            Months vacant (blended)
            <input name="monthsVacant" type="number" step="0.1" />
          </label>
          <label>
            Free rent (months, blended)
            <input name="freeRentMonths" type="number" step="0.1" />
          </label>
          <label>
            TI — new ($)
            <input name="tiNew" type="number" />
          </label>
          <label>
            TI — renew ($)
            <input name="tiRenew" type="number" />
          </label>
          <label>
            LC — new (%)
            <input name="lcNewPct" type="number" step="0.001" />
          </label>
          <label>
            LC — renew (%)
            <input name="lcRenewPct" type="number" step="0.001" />
          </label>
        </div>
      )}

      {error && <p className="error">{error}</p>}

      <button type="submit" disabled={submitting}>
        {submitting ? "Creating…" : "Create deal"}
      </button>
    </form>
  );
}
