"use client";

// Build the IC executive summary from the acquisition model.
//
// The workbook is read here, in the browser: only the extracted figures are
// sent to Hopper, never the file. The analyst sees the headline numbers and
// every model check before downloading, because a deck that disagrees with
// the model is worse than no deck.

import { useEffect, useState } from "react";
import { openWorkbook } from "@/lib/ic-deck/xlsx-lite";
import { attachAlternateHold, extractModel, type ModelSummary } from "@/lib/ic-deck/model";
import { getSupabaseBrowserClient } from "@/lib/supabase-browser";
import { validateReference } from "@/lib/ic-deck/reference";
import IcDeckExhibits from "@/components/IcDeckExhibits";
import { zoningState, ddBudget, parseFormInputs, DEFAULT_DD_LINES, DALFEN_SHARE, PARTNER_SHARE, PARTNER_NAME, type IcDeckFormInputs } from "@/lib/ic-deck/form-inputs";
import { evaluateCenterbridge, parseCenterbridgeInputs, resolveCenterbridgeInputs, EMPTY_CENTERBRIDGE, UNTRENDED_BASIS, UNTRENDED_BASIS_LABEL, CENTERBRIDGE_SLIDE, type CenterbridgeInputs } from "@/lib/ic-deck/centerbridge";

const pct = (v: number | null, d = 2) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
const usd = (v: number | null) => (v == null ? "—" : `$${Math.round(v).toLocaleString("en-US")}`);

export default function IcDeckBuilder({ dealId, fileNameStem }: { dealId: string; fileNameStem?: string | null }) {
  const [model, setModel] = useState<ModelSummary | null>(null);
  const [reading, setReading] = useState(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<{ id: string; status: string; error?: string | null; finished_at?: string | null } | null>(null);
  const [useDraft, setUseDraft] = useState(true);
  const [starting, setStarting] = useState(false);
  const [references, setReferences] = useState<Array<{ id: string; file_name: string }>>([]);
  const [referenceId, setReferenceId] = useState("");
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [loadingSaved, setLoadingSaved] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [pendingBuild, setPendingBuild] = useState(false);
  const [progress, setProgress] = useState("");
  const [auto, setAuto] = useState<any>(null);
  const [centerbridge, setCenterbridge] = useState<CenterbridgeInputs | null>(null);
  const [deckForm, setDeckForm] = useState<IcDeckFormInputs | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingSaved(true);
    fetch(`/api/deals/${dealId}/ic-deck`, { cache: "no-store" }).then(async response => {
      const body = await response.json();
      if (!active) return;
      setReferences(body.references ?? []);
      setAuto(body.auto ?? null);
      setCenterbridge(body.centerbridge ?? null);
      setDeckForm(body.form ?? null);
      setReferenceId(body.references?.find((ref: { file_name: string }) => ref.file_name.startsWith("IC Source - "))?.id ?? "");
      if (!response.ok) throw new Error(body.error);
      if (body.saved) { setModel(body.saved.model); setSavedVersion(body.saved.version); }
    }).catch(error => { if (active) setError(error.message); }).finally(() => { if (active) setLoadingSaved(false); });
    return () => { active = false; };
  }, [dealId]);

  // Latest IC narrative run for this deal; poll while it is queued or running.
  useEffect(() => {
    let live = true;
    async function refresh() {
      try {
        const r = await fetch(`/api/agents?latest=ic-narrative&deal=${encodeURIComponent(dealId)}`, { cache: "no-store" });
        if (r.ok && live) setRun((await r.json()).run);
      } catch { /* agents unavailable: the deck still builds without a draft */ }
    }
    void refresh();
    const timer = setInterval(() => { if (run && ["queued", "processing"].includes(run.status)) void refresh(); }, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [dealId, run?.status]);

  async function startNarrative() {
    if (!model) return;
    setStarting(true);
    setError(null);
    // Public property facts only: no price, returns or rent go to a web-searching agent.
    const p = model.property;
    const text = [
      `Subject: ${p.address ?? ""}, ${p.cityState ?? ""}.`,
      p.acres ? `Site: ${p.acres} acres.` : "",
      p.buildingSf ? `Building: ${Math.round(p.buildingSf).toLocaleString("en-US")} SF.` : "",
      model.rentRoll.rows.length ? `Tenant(s): ${model.rentRoll.rows.map((r) => r.tenant).join("; ")}.` : "Vacant at closing.",
    ].filter(Boolean).join(" ");
    try {
      const r = await fetch("/api/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agent: "ic-narrative", dealId, text }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error ?? "Could not start the agent.");
      setRun({ id: data.id, status: "queued" });
      return true;
    } catch (e: any) {
      setError(e.message);
      setPendingBuild(false); setProgress("");
      return false;
    } finally {
      setStarting(false);
    }
  }

  async function choose(file: File | undefined) {
    setModel(null);
    setError(null);
    if (!file) return;
    setReading(true);
    try {
      const book = openWorkbook(await file.arrayBuffer());
      setModel(extractModel(book, file.name));
      setSavedVersion(null);
    } catch (e: any) {
      setError(e?.message ?? "Could not read that workbook.");
    } finally {
      setReading(false);
    }
  }

  async function chooseAlternate(file: File | undefined) {
    if (!file || !model) return;
    setReading(true);
    setError(null);
    try {
      const alternate = extractModel(openWorkbook(await file.arrayBuffer()), file.name);
      const attached = attachAlternateHold(model, alternate);
      setModel(attached);
      // Keep it on the deal so later builds (and the automatic drafts) use it too.
      if (savedVersion != null) {
        const api = `/api/deals/${dealId}/ic-exhibits`;
        const post = async (body: object) => {
          const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
          const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error ?? "Upload failed."); return d;
        };
        try {
          const signed = await post({ action: "upload-url", kind: "alternate", ext: "xlsx" });
          const { error: upErr } = await getSupabaseBrowserClient().storage.from("documents").uploadToSignedUrl(signed.path, signed.token, file);
          if (upErr) throw upErr;
          await post({ action: "register", kind: "alternate", months: attached.sensitivities.alternate!.months, path: signed.path, fileName: file.name, size: file.size });
        } catch (e) { setError(`Attached for this build, but not saved to the deal: ${(e as Error).message}`); }
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not read the alternate workbook.");
    } finally {
      setReading(false);
    }
  }

  async function attachReference(file: File | undefined) {
    if (!file || !model) return;
    setUploading(true); setError(null);
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error("Source decks are limited to 50 MB.");
      validateReference(new Uint8Array(await file.arrayBuffer()), model.property.address ?? "");
      const vault = `/api/deals/${dealId}/vault`;
      const request = async (body: object) => {
        const response = await fetch(vault, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error); return data;
      };
      const signed = await request({ action: "upload-url", fileName: file.name });
      const { error: uploadError } = await getSupabaseBrowserClient().storage.from("documents").uploadToSignedUrl(signed.path, signed.token, file);
      if (uploadError) throw uploadError;
      const sourceName = `IC Source - ${file.name}`;
      const doc = await request({ action: "register", path: signed.path, fileName: sourceName, docType: "other" });
      setReferences(prev => [{ id: doc.id, file_name: sourceName }, ...prev]); setReferenceId(doc.id);
      setProgress("Source exhibits saved to this deal. They can be reused on the next build.");
    } catch (error) { setError((error as Error).message); } finally { setUploading(false); }
  }

  useEffect(() => {
    if (!pendingBuild) return;
    if (run?.status === "completed") { setPendingBuild(false); void build(run.id); }
    if (run?.status === "failed") { setPendingBuild(false); setError("Research failed. Retry research, or turn off the research draft to build from the recorded inputs."); setProgress(""); }
  }, [pendingBuild, run?.status]);

  async function build(completedRunId?: string) {
    if (!model) return;
    setBuilding(true);
    setError(null);
    setProgress("Assembling the executive summary: model tables, Centerbridge test, maps, market canvas, comps and source exhibits…");
    try {
      const res = await fetch(`/api/deals/${dealId}/ic-deck`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: savedVersion == null || model.sensitivities.alternate ? model : null, referenceId: referenceId || null, delivery: "vault", narrativeRunId: completedRunId || (useDraft && run?.status === "completed" ? run.id : null) }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Deck build failed (${res.status}).`);
      const result = await res.json();
      if (Array.isArray(result.warnings)) setModel(previous => previous ? { ...previous, warnings: result.warnings } : previous);
      const a = document.createElement("a");
      a.href = result.url;
      a.download = result.fileName;
      a.click();
      setProgress("Executive summary saved in Documents and downloaded. Review model checks and retained source exhibits before circulating.");
    } catch (e: any) {
      setError(e.message);
      setProgress("");
    } finally {
      setBuilding(false);
    }
  }

  async function automate() {
    if (!referenceId && useDraft && run?.status !== "completed") {
      setProgress("Researching location, zoning, tenant and market. The deck will build when research finishes.");
      if (!run || !["queued", "processing"].includes(run.status)) {
        if (await startNarrative()) setPendingBuild(true);
      } else setPendingBuild(true);
      return;
    }
    await build();
  }

  const price = model?.capitalization.find((c) => /price/i.test(c.label))?.amount ?? null;

  return (
    <section className="panel" aria-labelledby="ic-deck-builder-heading">
      <h2 id="ic-deck-builder-heading">Executive Summary — Build The Full Deck</h2>
      <p className="hint">
        Build the executive summary in the Lathrop order, with the Centerbridge returns test at slide 3, from the saved underwriting model and live deal records.
        Returns, rent roll, cash flow and sensitivities come from Excel; comps, maps, portfolio and terms come from Hopper.
        Attach this property’s existing executive summary once to retain its photos, tenant overview, market canvas and diligence budget.
      </p>
      {auto?.built && (
        <div className="panel-inset" role="status">
          <p><strong>Automatic draft:</strong> {auto.built.fileName} · {new Date(auto.built.at).toLocaleString()}
            {auto.built.researched ? " · with research" : " · research pending"}</p>
          <p className="hint">
            {auto.delivered?.outcome === "saved" || auto.delivered?.outcome === "exists" ? `Copied to ${auto.delivered.path}`
              : auto.delivered?.outcome === "no_folder" ? "No matching deal folder on the F: drive; it is in Documents only."
              : auto.delivered?.outcome === "failed" ? `Copy to the deal folder failed (${auto.delivered.note ?? "unknown error"}); it is in Documents.`
              : "In Documents. It is copied to the deal's 01. Exec Sum folder while the Hopper helper is running."}
            {!auto.built.researched && auto.researchSkipped === "helper_offline" ? " Research runs when you upload with the Hopper helper running, or press Build below." : ""}
          </p>
          {auto.built.checks?.length > 0 && <details><summary>{auto.built.checks.length} model checks to review</summary><ul>{auto.built.checks.map((c: string, i: number) => <li key={i}>{c}</li>)}</ul></details>}
        </div>
      )}
      {auto?.failed && <p className="warning">The automatic draft failed: {auto.failed.error}</p>}
      {loadingSaved && <p role="status">Loading the current saved underwriting model…</p>}
      {savedVersion != null && <p className="hint">Using saved UW version {savedVersion}. Choose a local workbook below only to use a different model.</p>}
      <label>
        {model ? "Use a different acquisition model (optional)" : "Acquisition model — upload the current workbook"}
        <input type="file" accept=".xlsx,.xlsm" disabled={loadingSaved || reading || building || pendingBuild} onChange={(e) => choose(e.target.files?.[0])} />
      </label>
      {reading && <p role="status">Reading the model…</p>}
      {error && <p role="alert" className="error">{error}</p>}
      {model && (
        <div aria-live="polite">
          <p>
            <strong>{model.property.address ?? "Unknown property"}</strong>
            {model.source.modelDate ? ` · model as of ${model.source.modelDate}` : ""}
          </p>
          {(model.returns.holdYears === 3 || model.returns.holdYears === 5) && (
            <label>
              Recalculated {model.returns.holdYears === 5 ? 36 : 60}-month workbook (optional)
              <input type="file" accept=".xlsx,.xlsm" disabled={reading || building || pendingBuild} onChange={event => void chooseAlternate(event.target.files?.[0])} />
              {model.sensitivities.alternate && <span>{model.sensitivities.alternate.source}</span>}
            </label>
          )}
          <IcDeckExhibits dealId={dealId} disabled={building || pendingBuild} />
          <div className="panel-inset">
            <label>Saved source exhibits
              <select value={referenceId} disabled={building || uploading || pendingBuild} onChange={event => setReferenceId(event.target.value)}>
                <option value="">Build new exhibits; flag missing source evidence</option>
                {references.map(ref => <option key={ref.id} value={ref.id}>{ref.file_name}</option>)}
              </select>
            </label>
            <label>Attach this property’s executive summary (.pptx), once
              <input type="file" accept=".pptx" disabled={building || uploading || pendingBuild} onChange={event => void attachReference(event.target.files?.[0])} />
            </label>
            <p className="hint">{referenceId ? "Retains photos, tenant, market canvas, portfolio financial exhibits and budget as source snapshots (slides 3–7, 12–15, 21–22 and 24). Refreshes underwriting tables, comps, portfolio map and pursuit terms. Review source dates, portfolio values and budget quotes." : "Without a source deck, research drafts the narrative; site photos, the market-canvas survey, portfolio financial model and budget quotes remain explicit evidence requests."}</p>
            <label><input type="checkbox" checked={useDraft} disabled={pendingBuild || building} onChange={event => setUseDraft(event.target.checked)} /> Research missing narrative automatically before building</label>
          </div>
          <table className="summary-table">
            <tbody>
              <tr><th scope="row">Price / all-in</th><td>{usd(price)} / {usd(model.totalCost.amount)}</td></tr>
              <tr><th scope="row">GLIRR · GUIRR · LP IRR</th><td>{pct(model.returns.levered.irr)} · {pct(model.returns.unlevered.irr)} · {pct(model.returns.lp.irr)}</td></tr>
              <tr><th scope="row">Equity multiple</th><td>{model.returns.levered.multiple?.toFixed(2) ?? "—"}x</td></tr>
              <tr><th scope="row">Going-in · exit cap</th><td>{pct(model.yields.goingIn, 2)} · {pct(model.yields.exitCap, 2)}</td></tr>
              <tr><th scope="row">Hold · WALT</th><td>{model.returns.holdYears ?? "—"} yrs · {model.rentRoll.waltYears?.toFixed(2) ?? "—"} yrs</td></tr>
            </tbody>
          </table>
          {model.warnings.length > 0 ? (
            <div className="warning" role="note">
              <strong>Model checks ({model.warnings.length}) — fix in the model or confirm before circulating:</strong>
              <ul>{model.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            </div>
          ) : (
            <p className="hint">Model checks passed.</p>
          )}
          <div className="panel-inset">
            <strong>Analyst sections (location, zoning, tenant, market)</strong>
            {!run && <p className="hint">No agent draft yet. The agent researches public sources on your connected computer and cites each point; it receives the address, size and tenant names only.</p>}
            {run && ["queued", "processing"].includes(run.status) && <p role="status">Agent is researching ({run.status})… this can take several minutes.</p>}
            {run?.status === "failed" && <p className="error">Last agent run failed: {run.error ?? "unknown error"}</p>}
            {run?.status === "completed" && (
              <label>
                <input type="checkbox" checked={useDraft} onChange={(e) => setUseDraft(e.target.checked)} /> Include the agent draft from {run.finished_at?.slice(0, 10) ?? "the last run"} (marked “Agent draft — verify”, sources in notes)
              </label>
            )}
            {!(run && ["queued", "processing"].includes(run.status)) && (
              <button type="button" className="secondary" onClick={startNarrative} disabled={starting}>
                {starting ? "Starting…" : run ? "Run the agent again" : "Draft with agent"}
              </button>
            )}
          </div>
          <CenterbridgeForm dealId={dealId} model={model} saved={centerbridge} onSaved={setCenterbridge} disabled={building || pendingBuild} />
          <IcDeckFieldsForm dealId={dealId} saved={deckForm} onSaved={setDeckForm} disabled={building || pendingBuild} />
          <button type="button" onClick={automate} disabled={building || uploading || pendingBuild}>
            {building ? "Building executive summary…" : pendingBuild ? "Researching executive summary…" : "Build executive summary (.pptx)"}
          </button>
          {progress && <p role="status">{progress}</p>}
        </div>
      )}
    </section>
  );
}

// Centerbridge returns test inputs (slide 3). Rates are typed as percents and
// saved as decimals. Blank yields, IRR, going-in and WALT use the model; the
// placeholder names the cell each one comes from.
type CbForm = Record<Exclude<keyof CenterbridgeInputs, "marketType" | "dealType">, string> & { marketType: string; dealType: string };
const RATE_FIELDS = [
  ["untrendedYoc", `Untrended yield on cost, ${UNTRENDED_BASIS_LABEL[UNTRENDED_BASIS]} (%)`],
  ["stabilizedYoc", "Stabilized yield on cost (%)"],
  ["unleveredIrr", "Unlevered IRR (%)"],
  ["goingInYield", "Going-in yield, in-place NOI / price (%, informational)"],
] as const;
const toForm = (v: CenterbridgeInputs | null): CbForm => {
  const x = { ...EMPTY_CENTERBRIDGE, ...(v ?? {}) };
  const p = (n: number | null) => (n == null ? "" : String(Math.round(n * 1e6) / 1e4));
  return { marketType: x.marketType ?? "", dealType: x.dealType ?? "", untrendedYoc: p(x.untrendedYoc), stabilizedYoc: p(x.stabilizedYoc),
    unleveredIrr: p(x.unleveredIrr), goingInYield: p(x.goingInYield), waltMonths: x.waltMonths == null ? "" : String(x.waltMonths) };
};
const fromForm = (f: CbForm): CenterbridgeInputs => {
  const rate = (s: string) => (s.trim() === "" || !Number.isFinite(Number(s)) ? null : Number(s) / 100);
  return parseCenterbridgeInputs({ ...f, untrendedYoc: rate(f.untrendedYoc), stabilizedYoc: rate(f.stabilizedYoc), unleveredIrr: rate(f.unleveredIrr), goingInYield: rate(f.goingInYield) });
};

function CenterbridgeForm({ dealId, model, saved, onSaved, disabled }: { dealId: string; model: ModelSummary; saved: CenterbridgeInputs | null; onSaved: (v: CenterbridgeInputs) => void; disabled: boolean }) {
  const [form, setForm] = useState<CbForm>(() => toForm(saved));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => { setForm(toForm(saved)); }, [saved]);
  const set = (k: keyof CbForm) => (e: { target: { value: string } }) => { setForm(f => ({ ...f, [k]: e.target.value })); setMessage(null); };
  const preview = evaluateCenterbridge(resolveCenterbridgeInputs(fromForm(form), model));
  const dirty = JSON.stringify(fromForm(form)) !== JSON.stringify({ ...EMPTY_CENTERBRIDGE, ...(saved ?? {}) });
  // What the model would fill for each blank field, with its cell.
  const fromModel = resolveCenterbridgeInputs(null, model);
  const hint = (k: keyof CenterbridgeInputs) => {
    const v = fromModel[k], src = fromModel.sources[k];
    if (v == null || typeof v !== "number" || src?.from !== "model") return "";
    return `From model: ${k === "waltMonths" ? v : (v * 100).toFixed(2)}${src.detail ? ` · ${src.detail.split(" (")[0]}` : ""}`;
  };

  async function save() {
    setSaving(true); setMessage(null);
    try {
      const r = await fetch(`/api/deals/${dealId}/ic-deck`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ centerbridge: fromForm(form) }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "Could not save.");
      onSaved(body.centerbridge); setMessage("Saved. The next build uses these inputs.");
    } catch (error) { setMessage((error as Error).message); } finally { setSaving(false); }
  }

  return (
    <div className="panel-inset">
      <strong>Centerbridge returns test (slide {CENTERBRIDGE_SLIDE})</strong>
      <p className="hint">Blank yields, unlevered IRR, going-in yield and WALT use the model (cell shown); anything you enter here overrides it. Market type and deal type are always entered.</p>
      <label>Market type
        <select value={form.marketType} disabled={disabled} onChange={set("marketType")}>
          <option value="">—</option><option value="existing">Existing</option><option value="growth">Growth</option>
        </select>
      </label>
      <label>Deal type
        <select value={form.dealType} disabled={disabled} onChange={set("dealType")}>
          <option value="">—</option><option value="single-user">Single-user (100% leased)</option><option value="lease-up">Lease-up</option>
        </select>
      </label>
      {RATE_FIELDS.map(([k, label]) => (
        <label key={k}>{label}
          <input type="number" step="0.01" inputMode="decimal" value={form[k]} disabled={disabled} onChange={set(k)}
            placeholder={hint(k)} />
        </label>
      ))}
      {form.dealType !== "lease-up" && (
        <label>WALT at closing (months)
          <input type="number" step="1" inputMode="decimal" value={form.waltMonths} disabled={disabled} onChange={set("waltMonths")}
            placeholder={hint("waltMonths")} />
        </label>
      )}
      <p role="status" className="hint"><strong>{preview.banner.text}{preview.banner.detail ? ` (${preview.banner.detail})` : ""}.</strong> {preview.takeaway}</p>
      <button type="button" className="secondary" onClick={save} disabled={disabled || saving || !dirty}>{saving ? "Saving…" : "Save Centerbridge inputs"}</button>
      {message && <p role="status" className="hint">{message}</p>}
    </div>
  );
}

// IC deck form fields (Executive Summary zoning, Pursuit Terms, DD Budget).
// Zoning prints as confirmed only with status, district or permitted use, and a source.
type DeckForm = { zStatus: string; zDistrict: string; zText: string; zSource: string; ddTotal: string; initialDeposit: string; additionalDeposit: string; lines: Array<{ label: string; amount: string }> };
const toDeckForm = (v: IcDeckFormInputs | null): DeckForm => {
  const d = (n: number | null | undefined) => (n == null ? "" : String(n));
  const saved = v?.ddBudgetLines ?? [];
  const lines = saved.length ? saved.map(l => ({ label: l.label, amount: d(l.amount) })) : DEFAULT_DD_LINES.map(label => ({ label, amount: "" }));
  return { zStatus: v?.zoning?.status ?? "unconfirmed", zDistrict: v?.zoning?.district ?? "", zText: v?.zoning?.text ?? "", zSource: v?.zoning?.source ?? "",
    ddTotal: d(v?.ddBudgetTotal), initialDeposit: d(v?.initialDeposit), additionalDeposit: d(v?.additionalDeposit), lines };
};
const fromDeckForm = (f: DeckForm): IcDeckFormInputs => parseFormInputs({
  zoning: { status: f.zStatus, district: f.zDistrict, text: f.zText, source: f.zSource },
  ddBudgetTotal: f.ddTotal, initialDeposit: f.initialDeposit, additionalDeposit: f.additionalDeposit,
  ddBudgetLines: f.lines.filter(l => l.label.trim()).map(l => ({ label: l.label, amount: l.amount })),
});

function IcDeckFieldsForm({ dealId, saved, onSaved, disabled }: { dealId: string; saved: IcDeckFormInputs | null; onSaved: (v: IcDeckFormInputs) => void; disabled: boolean }) {
  const [form, setForm] = useState<DeckForm>(() => toDeckForm(saved));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => { setForm(toDeckForm(saved)); }, [saved]);
  const set = (k: Exclude<keyof DeckForm, "lines">) => (e: { target: { value: string } }) => { setForm(f => ({ ...f, [k]: e.target.value })); setMessage(null); };
  const setLine = (i: number, k: "label" | "amount") => (e: { target: { value: string } }) => { setForm(f => ({ ...f, lines: f.lines.map((l, j) => j === i ? { ...l, [k]: e.target.value } : l) })); setMessage(null); };
  const value = fromDeckForm(form);
  const zoning = zoningState(value.zoning);
  const budget = ddBudget(value);
  const contingency = budget.lines[budget.lines.length - 1]?.total;
  const dirty = JSON.stringify(value) !== JSON.stringify(fromDeckForm(toDeckForm(saved)));

  async function save() {
    setSaving(true); setMessage(null);
    try {
      const r = await fetch(`/api/deals/${dealId}/ic-deck`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ form: value }) });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? "Could not save.");
      onSaved(body.form); setMessage("Saved. The next build uses these fields.");
    } catch (error) { setMessage((error as Error).message); } finally { setSaving(false); }
  }

  return (
    <div className="panel-inset">
      <strong>Zoning, deposits and diligence budget</strong>
      <p className="hint">Zoning prints on the Executive Summary as confirmed only with a district or permitted use and a source; otherwise it reads &quot;Zoning not yet confirmed&quot;. Deposits and every budget line are split Dalfen {Math.round(DALFEN_SHARE * 100)}% / {PARTNER_NAME} {Math.round(PARTNER_SHARE * 100)}%; contingency is the plug to the total.</p>
      <label>Zoning status
        <select value={form.zStatus} disabled={disabled} onChange={set("zStatus")}>
          <option value="unconfirmed">Unconfirmed</option><option value="confirmed">Confirmed</option>
        </select>
      </label>
      <label>Zoning district<input value={form.zDistrict} disabled={disabled} onChange={set("zDistrict")} placeholder="e.g. I-2 Heavy Industrial" /></label>
      <label>Permitted use (outdoor storage)<input value={form.zText} disabled={disabled} onChange={set("zText")} placeholder="What the code allows for this use" /></label>
      <label>Zoning source<input value={form.zSource} disabled={disabled} onChange={set("zSource")} placeholder="Zoning letter, code section, planner call (name, date)" /></label>
      <p className="hint">{zoning.confirmed ? "Prints as confirmed." : `Prints as "Zoning not yet confirmed" (${zoning.why}).`}</p>
      <label>Initial deposit ($)<input type="number" step="1000" value={form.initialDeposit} disabled={disabled} onChange={set("initialDeposit")} placeholder="Blank uses the LOI deposit" /></label>
      <label>Additional deposit ($)<input type="number" step="1000" value={form.additionalDeposit} disabled={disabled} onChange={set("additionalDeposit")} /></label>
      <label>Total diligence budget ($)<input type="number" step="1000" value={form.ddTotal} disabled={disabled} onChange={set("ddTotal")} /></label>
      {form.lines.map((l, i) => (
        <div key={i} style={{ display: "flex", gap: 8 }}>
          <input aria-label="Diligence item" value={l.label} disabled={disabled} onChange={setLine(i, "label")} />
          <input aria-label={`${l.label || "Item"} amount ($)`} type="number" step="100" value={l.amount} disabled={disabled} onChange={setLine(i, "amount")} placeholder="Quote ($)" />
        </div>
      ))}
      <button type="button" className="secondary" disabled={disabled || form.lines.length >= 12} onClick={() => setForm(f => ({ ...f, lines: [...f.lines, { label: "", amount: "" }] }))}>Add diligence item</button>
      <p role="status" className="hint">
        {contingency != null ? `Contingency (plug): $${contingency.toLocaleString("en-US")}. ` : ""}
        {budget.problems.filter(p => !/deposit/.test(p) || !form.initialDeposit).join(" ")}
      </p>
      <button type="button" className="secondary" onClick={save} disabled={disabled || saving || !dirty}>{saving ? "Saving…" : "Save deck fields"}</button>
      {message && <p role="status" className="hint">{message}</p>}
    </div>
  );
}
