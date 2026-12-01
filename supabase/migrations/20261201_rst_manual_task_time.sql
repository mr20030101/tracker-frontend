-- ============================================================================================
-- RST contributors enter a task's time by hand: the task form has a Time spent field for an RST
-- team's tasks, and the timer's Edit time lets them set any time on their own tasks, not only
-- lower it. Bootcamp contributors can still only lower their own; leads and admins are unchanged.
-- set_task_timer_seconds is its definition from 20261123_team_managers.sql with that one change.
-- Run after 20261128_rst_hubstaff_hours.sql.
-- ============================================================================================

create or replace function public.set_task_timer_seconds(p_submission_id bigint, p_seconds int)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_row public.task_submissions;
  v_current int;
  v_manages boolean;
begin
  if p_seconds is null or p_seconds < 0 or p_seconds > 86400 then
    raise exception 'Time must be between 0 and 24 hours.';
  end if;

  select * into v_row from public.task_submissions where id = p_submission_id for update;
  if not found then
    raise exception 'Task not found.';
  end if;

  v_current := v_row.timer_elapsed_seconds
    + coalesce(greatest(0, extract(epoch from now() - v_row.timer_started_at)::int), 0);
  v_manages := public.is_admin()
    or (public.is_manager() and public.is_own_or_attached(v_row.user_id));

  if not v_manages then
    if v_row.user_id is distinct from auth.uid() or not public.is_active_user() then
      raise exception 'You can''t change the time on this task.';
    end if;
    if p_seconds > v_current and public.team_program_of(auth.uid()) is distinct from 'rst' then
      raise exception 'You can only lower your own time. Ask your lead to add time.';
    end if;
  end if;

  if v_row.timer_started_at is not null then
    -- Pause (the timer trigger banks the run), then restart from the new time.
    update public.task_submissions set timer_started_at = null where id = p_submission_id;
    update public.task_submissions set timer_elapsed_seconds = p_seconds, timer_started_at = now() where id = p_submission_id;
  else
    update public.task_submissions set timer_elapsed_seconds = p_seconds where id = p_submission_id;
  end if;
end;
$$;

revoke execute on function public.set_task_timer_seconds(bigint, int) from public, anon;
grant execute on function public.set_task_timer_seconds(bigint, int) to authenticated;

notify pgrst, 'reload schema';
