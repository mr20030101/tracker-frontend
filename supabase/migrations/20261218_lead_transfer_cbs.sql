-- ============================================================================================
-- A lead can move one of their contributors (CBs) to another lead in the same program: a Bootcamp
-- lead to another Bootcamp lead, an RST lead to another RST lead. A lead still never sees the other
-- program's leads. Until now a lead's Lead picker held only themselves, because a lead can't read
-- other leads' profiles; same_program_leads() lists the ones they may pick (names only).
--
-- The rule is enforced on the profiles row itself, so writing lead_id directly can't move a CB to
-- the other program, to a disabled lead, or off every team either. Admins and team managers are
-- unchanged. The move is recorded in the Activity Log by audit_profile_changes(), as before.
-- Run after 20261217_audit_one_on_one.sql.
-- ============================================================================================

begin;

-- The active leads whose team is in the calling lead's program, themselves included. Empty for
-- anyone who isn't a lead: admins and team managers already read every lead they may pick.
create or replace function public.same_program_leads()
returns table (id uuid, name text)
language sql stable security definer set search_path = public
as $$
  select p.id, p.name
  from public.profiles p
  where public.is_manager()
    and exists (select 1 from public.profiles me where me.id = auth.uid() and me.role = 'lead')
    and p.role = 'lead' and p.is_active
    and public.team_program_of(p.id) = public.team_program_of(auth.uid())
  order by p.name
$$;

revoke execute on function public.same_program_leads() from public, anon;
grant execute on function public.same_program_leads() to authenticated;

-- From 20261123_team_managers.sql, with one addition: someone who is neither an admin nor a team
-- manager (that is, a lead) may change lead_id only to move their own contributor to another
-- active lead in their program.
create or replace function public.prevent_non_admin_role_change()
returns trigger language plpgsql security definer set search_path = public
as $$
declare
  v_program text;
begin
  if auth.role() not in ('anon', 'authenticated') or public.is_admin() then
    return new;
  end if;

  if new.program is distinct from old.program then
    raise exception 'Only admins can change a team manager''s program.';
  end if;

  if not public.is_team_manager() then
    if new.role is distinct from old.role then
      raise exception 'Only admins can change a user''s role.';
    end if;
    if new.lead_id is distinct from old.lead_id then
      if old.role is distinct from 'contributor' or old.lead_id is distinct from auth.uid() then
        raise exception 'You can only move your own contributors.';
      end if;
      if new.lead_id is null then
        raise exception 'Pick the lead to move them to.';
      end if;
      if not exists (select 1 from public.profiles where id = new.lead_id and role = 'lead' and is_active)
        or public.team_program_of(new.lead_id) is distinct from public.team_program_of(auth.uid()) then
        raise exception 'Pick a lead in your program.';
      end if;
    end if;
    return new;
  end if;

  if new.role is distinct from old.role
    and (old.role not in ('contributor', 'lead') or new.role not in ('contributor', 'lead')) then
    raise exception 'A team manager can only switch people between contributor and lead.';
  end if;

  if new.role = 'contributor'
    and (new.lead_id is distinct from old.lead_id or new.role is distinct from old.role)
    and (new.lead_id is null or not public.manages_team(new.lead_id)) then
    raise exception 'Pick a lead from your program.';
  end if;

  if new.role = 'lead' and old.role is distinct from 'lead' then
    select program into v_program from public.profiles where id = auth.uid();
    new.lead_id := null;
    insert into public.team_features (lead_id, program, updated_by)
    values (new.id, v_program, auth.uid())
    on conflict (lead_id) do update set program = excluded.program, updated_by = excluded.updated_by, updated_at = now();
  end if;

  return new;
end;
$$;

-- A lead moves one of their contributors to another lead in their program. Once moved, the CB is
-- no longer theirs to read, so this goes through a function rather than a plain update (whose
-- row checks would also look at the CB after the move). The trigger above checks the new lead.
create or replace function public.move_contributor(p_user_id uuid, p_lead_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_manager()
    or not exists (select 1 from public.profiles where id = p_user_id and role = 'contributor' and lead_id = auth.uid()) then
    raise exception 'You can only move your own contributors.';
  end if;
  if p_lead_id = auth.uid() then
    return;
  end if;
  update public.profiles set lead_id = p_lead_id where id = p_user_id;
end;
$$;

revoke execute on function public.move_contributor(uuid, uuid) from public, anon;
grant execute on function public.move_contributor(uuid, uuid) to authenticated;

commit;

notify pgrst, 'reload schema';
