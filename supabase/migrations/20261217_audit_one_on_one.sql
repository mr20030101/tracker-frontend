-- ============================================================================================
-- Every audit is followed by a one-on-one with the person audited, to go over it. Each audit now
-- has that 1:1's status: pending until the lead marks it done, with optional notes on what was
-- discussed. Who marked it done and when are stamped by the server. Existing audits start pending.
-- Run after 20261216_lead_daily_updates.sql.
-- ============================================================================================

begin;

alter table public.task_audits add column if not exists one_on_one_status text not null default 'pending';
alter table public.task_audits add column if not exists one_on_one_notes text;
alter table public.task_audits add column if not exists one_on_one_at timestamptz;
alter table public.task_audits add column if not exists one_on_one_by uuid references public.profiles(id) on delete set null;

alter table public.task_audits drop constraint if exists task_audits_one_on_one_status;
alter table public.task_audits add constraint task_audits_one_on_one_status check (one_on_one_status in ('pending', 'done'));
alter table public.task_audits drop constraint if exists task_audits_one_on_one_notes_length;
alter table public.task_audits add constraint task_audits_one_on_one_notes_length check (char_length(one_on_one_notes) <= 2000);

create index if not exists task_audits_one_on_one_idx on public.task_audits(one_on_one_status);

-- Marking the 1:1 done stamps who and when (the server's clock and the caller); setting it back to
-- pending clears them. Saving an audit without changing the status keeps the stamps. Runs after
-- task_audits_fill (triggers go by name).
create or replace function public.task_audits_one_on_one()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  new.one_on_one_notes := nullif(trim(coalesce(new.one_on_one_notes, '')), '');
  if new.one_on_one_status = 'done' then
    if tg_op = 'INSERT' or old.one_on_one_status is distinct from 'done' then
      new.one_on_one_at := now();
      new.one_on_one_by := auth.uid();
    else
      new.one_on_one_at := old.one_on_one_at;
      new.one_on_one_by := old.one_on_one_by;
    end if;
  else
    new.one_on_one_at := null;
    new.one_on_one_by := null;
  end if;
  return new;
end;
$$;

revoke execute on function public.task_audits_one_on_one() from public, anon, authenticated;

drop trigger if exists task_audits_one_on_one on public.task_audits;
create trigger task_audits_one_on_one before insert or update on public.task_audits
  for each row execute function public.task_audits_one_on_one();

commit;

notify pgrst, 'reload schema';
