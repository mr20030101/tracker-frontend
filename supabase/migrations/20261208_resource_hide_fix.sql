-- ============================================================================================
-- Fixes hiding a resource from a team (20261208_resource_hide_for_team.sql), which every lead was
-- refused with "new row violates row-level security policy". The insert policy checked the team's
-- lead with `select 1 from profiles where id = lead_id`, and inside that subquery lead_id meant
-- profiles.lead_id (a contributor's lead), not the hidden row's. The columns are now qualified.
-- Run after 20261208_resource_hide_for_team.sql.
-- ============================================================================================

begin;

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

commit;

notify pgrst, 'reload schema';
