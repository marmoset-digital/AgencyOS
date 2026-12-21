-- 0028: whether a project's hours are billed to the client.
--
-- Until now every timer entry was saved as billable, so the Billing screen
-- multiplied all logged hours by the hourly rate. Most work is fixed price
-- (monthly programs, care plans, hosting), so those figures were never invoiced.
--
-- After this:
--   * projects.bill_hours (default false) says whether hours on that project
--     are billed to the client.
--   * A new time entry takes its project's setting, unless a person chose
--     otherwise for that entry (time_logs.billable_set_by_hand).
--   * Changing a project's setting carries to its entries, except those a
--     person set by hand.
--
-- Changes nothing outside Agency OS. Safe to run more than once.

alter table public.projects
  add column if not exists bill_hours boolean not null default false;

comment on column public.projects.bill_hours is
  'True when hours logged on this project are billed to the client at the hourly rate. False for fixed-price work.';

-- One-time step, only when the column is first added.
-- Entries a person had already unticked are kept as a choice made by hand, so
-- they stay unbilled if their project is later switched on. Every other entry
-- becomes not billable, because every project starts with bill_hours off.
-- (To see what an entry was before: set by hand = it was not billable; the
-- rest were all billable.)
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'time_logs' and column_name = 'billable_set_by_hand'
  ) then
    alter table public.time_logs
      add column billable_set_by_hand boolean not null default false;
    update public.time_logs set billable_set_by_hand = true where is_billable = false;
    update public.time_logs set is_billable = false where is_billable = true;
  end if;
end $$;

comment on column public.time_logs.billable_set_by_hand is
  'True when a person chose is_billable for this entry. False when it follows projects.bill_hours.';

-- A new entry follows its project unless it was set by hand.
-- An entry with no project (an internal task) is never billable by default.
create or replace function public.time_log_default_billable()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.billable_set_by_hand is not true then
    new.billable_set_by_hand := false;
    new.is_billable := coalesce(
      (select p.bill_hours from public.projects p where p.id = new.project_id),
      false
    );
  end if;
  return new;
end $$;

drop trigger if exists time_log_default_billable on public.time_logs;
create trigger time_log_default_billable
  before insert on public.time_logs
  for each row execute function public.time_log_default_billable();

-- Changing a project's setting carries to its entries that follow the project.
create or replace function public.project_bill_hours_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.bill_hours is distinct from old.bill_hours then
    update public.time_logs
       set is_billable = new.bill_hours
     where project_id = new.id
       and billable_set_by_hand = false
       and is_billable is distinct from new.bill_hours;
  end if;
  return new;
end $$;

drop trigger if exists project_bill_hours_changed on public.projects;
create trigger project_bill_hours_changed
  after update of bill_hours on public.projects
  for each row execute function public.project_bill_hours_changed();
