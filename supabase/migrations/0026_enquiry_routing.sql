-- ============================================================================
-- 0026_enquiry_routing.sql
-- Step 8 (enquiry -> paid project), changeset 1b: four choices on an enquiry.
--
-- 1. Two more outcomes for an enquiry: 'lead' (added as a lead, the team
--    follows up by hand) and 'call_invited' (the enquirer was emailed an
--    invitation to book the free 20-minute call).
-- 2. Columns the routing and the follow-up reminders need:
--      ai_route          what the AI suggested: book_call | lead | urgent
--      urgent            the approver's choice carried an URGENT flag
--      followup_count    how many reminders admin@ has had (0, 1 or 2)
--      last_followup_at  when the last reminder went
-- 3. enquiry.received tells n8n which form it came from and, when the email
--    matches a contact, who that is ("Existing contact: Jo at Acme").
-- 4. The `call_booking_url` setting (blank until a booking page exists).
--
-- Additive and idempotent. Safe to re-run.
-- ============================================================================

-- ── 1 + 2. enquiries ────────────────────────────────────────────────────────

alter table public.enquiries
  add column if not exists ai_route         text,
  add column if not exists urgent           boolean     not null default false,
  add column if not exists followup_count   integer     not null default 0,
  add column if not exists last_followup_at timestamptz;

alter table public.enquiries drop constraint if exists enquiries_status_check;
alter table public.enquiries add constraint enquiries_status_check
  check (status in ('new', 'spam', 'poor_fit', 'declined', 'approved', 'proposal_sent',
                    'lead', 'call_invited'));

-- The daily follow-up job reads only the enquiries still owed a reminder.
create index if not exists enquiries_followup_idx
  on public.enquiries (decided_at)
  where status in ('lead', 'call_invited') and followup_count < 2;


-- ── 3. richer enquiry.received payload ──────────────────────────────────────

create or replace function public.enquiries_emit_received() returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_contact_name   text;
  v_company_name   text;
  v_company_status text;
begin
  if new.contact_id is not null then
    select nullif(trim(concat_ws(' ', c.first_name, c.last_name)), '')
      into v_contact_name
      from public.contacts c where c.id = new.contact_id;
  end if;
  if new.company_id is not null then
    select co.name, co.status
      into v_company_name, v_company_status
      from public.companies co where co.id = new.company_id;
  end if;

  perform public.emit_event('enquiry.received', 'enquiry', new.id,
    jsonb_build_object(
      'enquiry_id',       new.id,
      'source',           new.source,
      'form_id',          new.form_id,
      'first_name',       new.first_name,
      'last_name',        new.last_name,
      'email',            new.email,
      'phone',            new.phone,
      'company_name',     new.company_name,
      'website',          new.website,
      'service_interest', new.service_interest,
      'message',          left(new.message, 4000),
      'company_id',       new.company_id,       -- set when this is an existing client
      'contact_id',       new.contact_id,
      'existing_contact_name',   v_contact_name,
      'existing_company_name',   v_company_name,
      'existing_company_status', v_company_status));
  return new;
end $$;


-- ── 4. booking link setting ─────────────────────────────────────────────────

insert into public.app_settings (key, value)
values ('call_booking_url', '')
on conflict (key) do nothing;

notify pgrst, 'reload schema';
