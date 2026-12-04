-- ============================================================================================
-- RST contributors file their own extensions and reclaims on the RST Task Extension Form, the
-- same way Octet Mind contributors file theirs on TASK ISSUES (20261110_self_filed_task_issues.sql):
-- the form is open, so the lead isn't needed. The request is recorded already approved, so leads
-- see it in Requests but aren't asked to act on it, and it isn't held to the lead's shift.
-- Unclaim stays Octet Mind only. file_own_task_request is its definition from
-- 20261111_unclaim_request.sql with the new gate.
-- Run after 20261201_rst_manual_task_time.sql.
-- ============================================================================================

-- Whether a project's own form is the RST one. Matches projectTimeRequestForm() in
-- src/lib/taskRequests.ts: the code, or without one the name.
create or replace function public.project_on_rst_form(p_project_id bigint)
returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((
    select case
      when nullif(trim(p.code), '') is not null
        then regexp_replace(lower(p.code), '[\s_-]+', '', 'g') = 'alohaotstasking'
      else p.name ~* '(tasking|\(rst\))'
    end
    from public.projects p where p.id = p_project_id
  ), false)
$$;

revoke execute on function public.project_on_rst_form(bigint) from public, anon;
grant execute on function public.project_on_rst_form(bigint) to authenticated;

-- The form the caller files their own task's extension or reclaim on, without their lead:
-- 'task_issues' for Octet Mind, 'rst' for an RST team's tasks (any other project) and for Aloha OTS
-- Tasking (RST); null when it goes to their lead for the Scale form. Matches selfFiledRequestForm()
-- in src/lib/taskRequests.ts. The browser extension asks it too.
create or replace function public.self_filed_request_form(p_submission_id bigint)
returns text language sql stable security definer set search_path = public
as $$
  select case
    when public.project_self_files_requests(s.project_id) then 'task_issues'
    when public.team_program_of(s.user_id) = 'rst' or public.project_on_rst_form(s.project_id) then 'rst'
  end
  from public.task_submissions s
  where s.id = p_submission_id and s.user_id = auth.uid()
$$;

revoke execute on function public.self_filed_request_form(bigint) from public, anon;
grant execute on function public.self_filed_request_form(bigint) to authenticated;

create or replace function public.file_own_task_request(p_submission_id bigint, p_type text, p_reason text)
returns bigint language plpgsql security definer set search_path = public
as $$
declare
  v_reason text := trim(coalesce(p_reason, ''));
  v_form text;
  v_remotasks_id text;
  v_id bigint;
begin
  if not public.is_active_user() then
    raise exception 'Sign in to file a request.';
  end if;
  if p_type not in ('extension', 'reclaim', 'unclaim') then
    raise exception 'Choose an extension, a reclaim or an unclaim.';
  end if;
  if v_reason = '' then
    raise exception 'Give a reason.';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Keep the reason under 500 characters.';
  end if;

  -- Null for a task that isn't the caller's, too.
  v_form := public.self_filed_request_form(p_submission_id);
  if v_form is null then
    raise exception 'You can only file your own Octet Mind or RST tasks this way.';
  end if;
  if p_type = 'unclaim' and v_form <> 'task_issues' then
    raise exception 'Unclaim is only for Octet Mind tasks.';
  end if;

  select remotasks_id into v_remotasks_id from public.profiles where id = auth.uid();

  select id into v_id from public.task_requests
  where task_submission_id = p_submission_id and type = p_type and requested_by = auth.uid() and status in ('pending', 'denied')
  order by id desc limit 1;

  -- Tells the lead-shift check this one is exempt (see task_requests_within_lead_shift).
  perform set_config('app.self_filed_request', 'on', true);

  if v_id is not null then
    update public.task_requests
    set status = 'approved', reason = v_reason, remotasks_id = v_remotasks_id, reviewed_by = auth.uid(), reviewed_at = now()
    where id = v_id;
  else
    insert into public.task_requests (type, task_submission_id, requested_by, reason, remotasks_id, status, reviewed_by, reviewed_at)
    values (p_type, p_submission_id, auth.uid(), v_reason, v_remotasks_id, 'approved', auth.uid(), now())
    returning id into v_id;
  end if;

  perform set_config('app.self_filed_request', 'off', true);
  return v_id;
end;
$$;

revoke execute on function public.file_own_task_request(bigint, text, text) from public, anon;
grant execute on function public.file_own_task_request(bigint, text, text) to authenticated;

notify pgrst, 'reload schema';
