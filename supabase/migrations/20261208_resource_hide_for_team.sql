-- ============================================================================================
-- A lead can hide a resource they didn't add from their own team. Until now everything shared
-- with a project (or a general resource) reached every contributor of every lead on it. Now a
-- lead can take one of those off their contributors' Resources page and global search, and show
-- it again later. Other teams still see it, and so does the lead, marked hidden from their team.
--
-- Only resources shared beyond one team can be hidden: one limited to the lead's own team is
-- theirs to edit or delete. A team manager can do the same for any team in their program, an
-- admin for any team. resources.created_by now records who added a resource, so the page can offer
-- Hide only on resources the lead didn't add (older ones have none).
--
-- Uploaded files keep their storage rules: a hidden resource's file isn't listed anywhere the
-- contributor can see, but its path isn't checked against this.
-- Run after 20261208_audits_team_scope.sql.
-- ============================================================================================

begin;

-- -------------------------------------------------------------------------------------------
-- Who added a resource: set by the server, never by the client.
-- -------------------------------------------------------------------------------------------

alter table public.resources
  add column if not exists created_by uuid references public.profiles(id) on delete set null;

create or replace function public.resources_set_created_by()
returns trigger language plpgsql set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
  else
    new.created_by := old.created_by;
  end if;
  return new;
end;
$$;

drop trigger if exists resources_set_created_by on public.resources;
create trigger resources_set_created_by before insert or update on public.resources
  for each row execute function public.resources_set_created_by();

-- -------------------------------------------------------------------------------------------
-- The resources each team doesn't see.
-- -------------------------------------------------------------------------------------------

create table if not exists public.resource_hidden_for_team (
  resource_id bigint not null references public.resources(id) on delete cascade,
  lead_id uuid not null references public.profiles(id) on delete cascade,
  hidden_by uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (resource_id, lead_id)
);

create index if not exists resource_hidden_for_team_lead_idx on public.resource_hidden_for_team(lead_id);

alter table public.resource_hidden_for_team enable row level security;

drop policy if exists "team leads read hidden resources" on public.resource_hidden_for_team;
create policy "team leads read hidden resources" on public.resource_hidden_for_team for select to authenticated
  using (public.is_admin() or (public.is_manager() and public.manages_team(lead_id)));

-- Hiding: from a team the caller runs, a resource they can see that isn't limited to one team.
-- The subquery runs with the caller's own access to resources.
drop policy if exists "team leads hide resources" on public.resource_hidden_for_team;
create policy "team leads hide resources" on public.resource_hidden_for_team for insert to authenticated
  with check (
    (public.is_admin() or (public.is_manager() and public.manages_team(resource_hidden_for_team.lead_id)))
    and exists (
      select 1 from public.profiles p
      where p.id = resource_hidden_for_team.lead_id and p.role = 'lead'
    )
    and exists (
      select 1 from public.resources r
      where r.id = resource_hidden_for_team.resource_id and r.lead_id is null
    )
  );

drop policy if exists "team leads show resources" on public.resource_hidden_for_team;
create policy "team leads show resources" on public.resource_hidden_for_team for delete to authenticated
  using (public.is_admin() or (public.is_manager() and public.manages_team(lead_id)));

-- Whether the caller's lead hid this resource from their team. Security definer: contributors
-- can't read resource_hidden_for_team themselves.
create or replace function public.resource_hidden_from_me(p_resource_id bigint)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    join public.resource_hidden_for_team h on h.lead_id = p.lead_id
    where p.id = auth.uid() and p.role = 'contributor' and h.resource_id = p_resource_id
  )
$$;

revoke execute on function public.resource_hidden_from_me(bigint) from public, anon;
grant execute on function public.resource_hidden_from_me(bigint) to authenticated;

-- As in 20261128_resource_team_scope.sql, and a contributor doesn't see what their lead hid.
drop policy if exists "users read permitted resources" on public.resources;
create policy "users read permitted resources" on public.resources for select to authenticated
  using (
    public.is_admin()
    or (
      not public.resource_hidden_from_me(id)
      and (
        (project_id is null and lead_id is null and public.is_active_user())
        or (lead_id is null and (
          public.is_project_lead(project_id)
          or exists (
            select 1 from public.profiles p
            join public.project_leads pl on pl.lead_id = p.lead_id
            where p.id = auth.uid() and pl.project_id = resources.project_id
          )
        ))
        or (lead_id is not null and (
          public.manages_team(lead_id)
          or exists (
            select 1 from public.profiles p
            join public.project_leads pl on pl.lead_id = p.lead_id
            where p.id = auth.uid() and p.lead_id = resources.lead_id and pl.project_id = resources.project_id
          )
        ))
      )
    )
  );

commit;

notify pgrst, 'reload schema';
