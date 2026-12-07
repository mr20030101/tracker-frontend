-- ============================================================================================
-- Audits belong to a team. Until now an RST lead saw every audit on the projects they lead, so
-- when two leads shared a project, each saw the other team's audits. Now an audit is its
-- auditor's team's: a lead sees the audits they filed, and (older audits made from a logged task)
-- the ones of their own CBs. A team manager sees those of every lead in their program and their
-- own; admins see all of them.
--
-- Editing an audit no longer signs it over to the editor: it keeps its auditor, so a team manager
-- fixing a lead's audit doesn't take it away from that lead's team.
-- Run after 20261207_attendance_photo_fingerprint.sql.
-- ============================================================================================

begin;

-- An RST lead's audits: filed by them or (team manager) by a lead in their program, or (older
-- ones) of a CB they run. Being on the audit's project is no longer enough.
create or replace function public.can_see_task_audit(p_cb_user_id uuid, p_project_id bigint, p_audited_by uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select public.is_admin()
    or (
      public.is_rst_lead() and (
        (p_audited_by is not null and public.manages_team(p_audited_by))
        or (p_cb_user_id is not null and public.can_audit_task(p_cb_user_id))
      )
    )
$$;

revoke execute on function public.can_see_task_audit(uuid, bigint, uuid) from public, anon;
grant execute on function public.can_see_task_audit(uuid, bigint, uuid) to authenticated;

-- Saving keeps the audit with its team: the auditor stays (see the trigger below), and the
-- caller must still be able to see it afterwards.
drop policy if exists "managers edit task audits" on public.task_audits;
create policy "managers edit task audits" on public.task_audits for update
  using (public.can_see_task_audit(cb_user_id, project_id, audited_by))
  with check (public.can_file_task_audit(project_id) and public.can_see_task_audit(cb_user_id, project_id, audited_by));

-- As in 20261123_free_audits.sql, and: a new audit is signed by the caller; a saved one keeps its
-- auditor (or, if that account is gone, takes the caller's).
create or replace function public.task_audits_fill()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.task_submission_id := null;
    new.cb_user_id := null;
    new.audited_by := coalesce(auth.uid(), new.audited_by);
  else
    new.task_submission_id := null;
    new.cb_user_id := old.cb_user_id;
    new.audited_by := coalesce(old.audited_by, auth.uid(), new.audited_by);
  end if;

  new.cb_name := trim(coalesce(new.cb_name, ''));
  new.task_id := trim(coalesce(new.task_id, ''));
  if new.cb_name = '' then
    raise exception 'Enter the name of the person audited.';
  end if;
  if new.task_id = '' then
    raise exception 'Enter the task ID.';
  end if;
  if new.project_id is null then
    raise exception 'Pick a project.';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

commit;

notify pgrst, 'reload schema';
