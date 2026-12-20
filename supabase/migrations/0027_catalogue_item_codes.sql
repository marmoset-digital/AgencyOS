-- ============================================================================
-- 0027_catalogue_item_codes.sql
-- Catalogue standardisation, changeset 1 (decided 20 December 2026).
--
-- Agency OS is the master for each offering and its price. Xero holds a
-- matching item with the SAME item code. This migration gives the catalogue
-- what it needs to hold that list:
--
-- 1. services.item_code     the code shared with Xero (WCPS, EWH1, DPR-GEO ...).
--                           Upper case letters, digits and dashes, 30 at most
--                           (Xero's own limit). Unique.
-- 2. services.yearly_fee    and a 'yearly' pricing type, for hosting and domains.
-- 3. services.price_basis   'set'        the price is the price
--                           'from'       the price is a starting price
--                           'per_client' no catalogue price; the amount sits on
--                                        the client's quote or recurring charge
-- 4. recurring_charges.service_id   links a charge to its catalogue item, so the
--                           charge carries the item code to Xero.
-- 5. app_settings 'xero_send_item_codes' = 'false'. Codes are only sent to Xero
--    once this is switched on, because Xero rejects an invoice line whose item
--    code it does not know. Switch it on after the items exist in Xero.
--
-- Prices in the catalogue are ex GST, as everywhere else in Agency OS.
-- Additive and idempotent. Safe to re-run. Changes no existing row's meaning.
-- ============================================================================

-- ── 1 to 3. services ────────────────────────────────────────────────────────

alter table public.services
  add column if not exists item_code   text,
  add column if not exists yearly_fee  numeric(10,2),
  add column if not exists price_basis text not null default 'set';

alter table public.services drop constraint if exists services_pricing_type_check;
alter table public.services add constraint services_pricing_type_check
  check (pricing_type in ('fixed', 'subscription', 'yearly', 'hourly'));

alter table public.services drop constraint if exists services_price_basis_check;
alter table public.services add constraint services_price_basis_check
  check (price_basis in ('set', 'from', 'per_client'));

alter table public.services drop constraint if exists services_item_code_format_check;
alter table public.services add constraint services_item_code_format_check
  check (item_code is null or item_code ~ '^[A-Z0-9][A-Z0-9-]{0,29}$');

create unique index if not exists services_item_code_key
  on public.services (item_code) where item_code is not null;

comment on column public.services.item_code is
  'Item code shared with Xero. Never reuse or change one that has been invoiced; retire the service instead.';
comment on column public.services.price_basis is
  'set = fixed catalogue price; from = starting price; per_client = amount set on the quote or recurring charge.';

-- ── 4. recurring_charges ────────────────────────────────────────────────────

alter table public.recurring_charges
  add column if not exists service_id uuid references public.services(id) on delete set null;

create index if not exists recurring_charges_service_id_idx
  on public.recurring_charges (service_id) where service_id is not null;

comment on column public.recurring_charges.service_id is
  'Catalogue item this charge bills. The charge keeps its own amount: a catalogue price change does not alter it.';

-- ── 5. setting ──────────────────────────────────────────────────────────────

insert into public.app_settings (key, value)
values ('xero_send_item_codes', 'false')
on conflict (key) do nothing;
