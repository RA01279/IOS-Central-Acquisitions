-- Additive only. IC deck form fields an analyst enters on the deal's IC Deck
-- page: zoning (status, district, permitted use, source), the diligence budget
-- (total and quoted lines; contingency is the plug) and the deposits.
alter table public.deals add column if not exists ic_deck_inputs jsonb;
comment on column public.deals.ic_deck_inputs is 'IC deck form fields: zoning {status confirmed|unconfirmed, district, text, source}, ddBudgetTotal, ddBudgetLines [{label, amount}], initialDeposit, additionalDeposit (dollars, before the Dalfen 5% / partner 95% split).';
