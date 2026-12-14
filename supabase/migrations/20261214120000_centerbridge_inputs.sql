-- Additive only. The Centerbridge returns test inputs an analyst enters on the
-- deal's IC Deck page; the exec summary's last slide reads them.
alter table public.deals add column if not exists centerbridge_inputs jsonb;
comment on column public.deals.centerbridge_inputs is 'Centerbridge returns test inputs: marketType (existing|growth), dealType (single-user|lease-up), untrendedYoc, stabilizedYoc, unleveredIrr, marketProFormaYield (decimals), waltMonths. Blank IRR and WALT fall back to the UW model.';
