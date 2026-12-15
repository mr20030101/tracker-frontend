-- ============================================================================================
-- Per team, whether the attendance form asks for a photo at all (attendance_photo_enabled, on until
-- turned off). Off, the team's contributors file attendance without the photo step, and the admin's
-- "Require attendance photo" doesn't apply to them. Set in Settings → Team by an admin, and recorded
-- in the Activity Log. Run after 20261208_resource_hide_fix.sql.
-- ============================================================================================

begin;

alter table public.team_features add column if not exists attendance_photo_enabled boolean not null default true;

-- Same as in 20261111_team_attendance_gform.sql, with the new setting.
drop function if exists public.team_features_for(uuid);
create function public.team_features_for(p_user_id uuid)
returns table (cts_enabled boolean, attendance_enabled boolean, attendance_public boolean, cts_trainer text, backup_form_enabled boolean, program text,
  messaging_enabled boolean, attendance_gform_enabled boolean, attendance_photo_enabled boolean)
language sql stable security definer set search_path = public
as $$
  select coalesce(f.cts_enabled, true), coalesce(f.attendance_enabled, true), coalesce(f.attendance_public, false), f.cts_trainer,
    coalesce(f.backup_form_enabled, false), coalesce(f.program, 'bootcamp'),
    coalesce(f.messaging_enabled, coalesce(p.role not in ('lead', 'contributor'), true)),
    coalesce(f.attendance_gform_enabled, true),
    coalesce(f.attendance_photo_enabled, true)
  from (select 1) one
  left join public.profiles p on p.id = p_user_id and public.is_active_user()
  left join public.team_features f
    on f.lead_id = case when p.role = 'lead' then p.id when p.role = 'contributor' then p.lead_id end
$$;

revoke execute on function public.team_features_for(uuid) from public, anon;
grant execute on function public.team_features_for(uuid) to authenticated;

-- Same as in 20261123_team_managers.sql, with the new setting.
drop function if exists public.team_features_list();
create function public.team_features_list()
returns table (lead_id uuid, cts_enabled boolean, attendance_enabled boolean, attendance_public boolean, cts_trainer text, backup_form_enabled boolean,
  program text, messaging_enabled boolean, attendance_gform_enabled boolean, attendance_photo_enabled boolean)
language sql stable security definer set search_path = public
as $$
  select f.lead_id, f.cts_enabled, f.attendance_enabled, f.attendance_public, f.cts_trainer, f.backup_form_enabled, f.program, f.messaging_enabled,
    f.attendance_gform_enabled, f.attendance_photo_enabled
  from public.team_features f
  where public.is_admin() or (public.is_manager() and public.manages_team(f.lead_id))
$$;

revoke execute on function public.team_features_list() from public, anon;
grant execute on function public.team_features_list() to authenticated;

-- Whether a contributor's (or lead's) team asks for an attendance photo. On for anyone without a team.
create or replace function public.attendance_photo_enabled_for(p_user_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((
    select f.attendance_photo_enabled
    from public.profiles p
    join public.team_features f
      on f.lead_id = case when p.role = 'lead' then p.id when p.role = 'contributor' then p.lead_id end
    where p.id = p_user_id
  ), true)
$$;

revoke execute on function public.attendance_photo_enabled_for(uuid) from public, anon;
grant execute on function public.attendance_photo_enabled_for(uuid) to authenticated;

-- Turns a team's attendance photo on or off (admins only, like the app-wide "Require attendance photo").
create or replace function public.set_team_attendance_photo(p_lead_id uuid, p_enabled boolean)
returns void language plpgsql security definer set search_path = public
as $$
declare
  v_name text;
  v_old boolean;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can turn a team''s attendance photo on or off.';
  end if;
  if p_enabled is null then
    raise exception 'Choose on or off.';
  end if;
  select name into v_name from public.profiles where id = p_lead_id and role = 'lead';
  if v_name is null then
    raise exception 'That lead was not found.';
  end if;

  select coalesce(f.attendance_photo_enabled, true) into v_old
  from (select 1) one left join public.team_features f on f.lead_id = p_lead_id;
  if v_old = p_enabled then
    return;
  end if;

  insert into public.team_features (lead_id, attendance_photo_enabled, updated_by)
  values (p_lead_id, p_enabled, auth.uid())
  on conflict (lead_id) do update
    set attendance_photo_enabled = excluded.attendance_photo_enabled,
        updated_by = excluded.updated_by,
        updated_at = now();

  perform public.write_audit('setting_changed', p_lead_id,
    case when p_enabled then 'Turned on' else 'Turned off' end || ' the attendance photo for ' || v_name || '''s team',
    jsonb_build_object('setting', 'team_attendance_photo', 'lead_id', p_lead_id, 'attendance_photo_enabled', p_enabled));
end;
$$;

revoke execute on function public.set_team_attendance_photo(uuid, boolean) from public, anon;
grant execute on function public.set_team_attendance_photo(uuid, boolean) to authenticated;

-- file_attendance: same as in 20261127_attendance_screenshot_optional.sql, except a team with the
-- photo off isn't held to "Require attendance photo".
create or replace function public.file_attendance(
  p_user_id uuid,
  p_date date,
  p_hours text,
  p_tasking_status text,
  p_task_id text,
  p_screenshot_url text,
  p_photo_ref text default null
)
returns bigint language plpgsql security definer set search_path = public
as $$
declare
  sg_now timestamp := now() at time zone 'Asia/Singapore';
  sg_minutes int := extract(hour from sg_now)::int * 60 + extract(minute from sg_now)::int;
  is_support boolean;
  v_closes int;
  v_status text := trim(coalesce(p_tasking_status, ''));
  v_task_id text := nullif(trim(coalesce(p_task_id, '')), '');
  v_screenshot text := nullif(trim(coalesce(p_screenshot_url, '')), '');
  v_photo text := nullif(trim(coalesce(p_photo_ref, '')), '');
  v_id bigint;
begin
  if not public.is_active_user() then
    raise exception 'Sign in to file attendance.';
  end if;

  is_support := p_user_id <> auth.uid();

  if is_support then
    if not (public.is_admin() or (public.is_manager() and public.is_own_or_attached(p_user_id))) then
      raise exception 'You can only file attendance for your own team.';
    end if;
    if p_date > sg_now::date then
      raise exception 'Attendance can''t be filed for a future day.';
    end if;
    -- A support entry keeps whatever photo the person took themselves.
    v_photo := null;
  else
    if p_date <> sg_now::date then
      raise exception 'You can only file attendance for today.';
    end if;
    -- 6:00 AM until the team's closing time, Singapore time, except on the days in
    -- OPEN_ALL_DAY_DATES (src/lib/attendanceWindow.ts), which stay open all day.
    v_closes := public.attendance_closes_min_for(p_user_id);
    if sg_now::date not in (date '2026-10-17') and (sg_minutes < 6 * 60 or sg_minutes >= v_closes) then
      raise exception 'Attendance is only taken from 6:00 AM to %.', public.attendance_time_label(v_closes);
    end if;
    if p_hours in ('absent', 'discontinued', 'disabled') then
      raise exception 'Only your lead can file that.';
    end if;
    -- A new photo must be one you just took (so an old one can't be reused). Without one, today's
    -- entry must already have a photo, but only while an admin has the photo set as required and
    -- the team hasn't had its photo turned off.
    if v_photo is not null then
      if not exists (
        select 1 from public.attendance_photo_uploads u
        where u.drive_file_id = v_photo and u.user_id = auth.uid() and u.created_at > now() - interval '30 minutes'
      ) then
        raise exception 'Take your attendance photo again.';
      end if;
    elsif public.attendance_photo_required() and public.attendance_photo_enabled_for(p_user_id) and not exists (
      select 1 from public.attendance a where a.user_id = p_user_id and a.date = p_date and a.photo_ref is not null
    ) then
      raise exception 'Take a photo with your camera to file attendance.';
    end if;
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'That person was not found.';
  end if;

  if v_status = '' then
    raise exception 'Pick a tasking status.';
  end if;

  if v_status = 'Tasking' then
    if v_task_id is null then
      raise exception 'Add the Task ID (or N/A).';
    end if;
  else
    v_task_id := null;
    v_screenshot := null;
  end if;

  insert into public.attendance (user_id, date, hours, tasking_status, task_id, screenshot_url, photo_ref, filed_by)
  values (p_user_id, p_date, p_hours, v_status, v_task_id, v_screenshot, v_photo, auth.uid())
  on conflict (user_id, date) do update
    set hours = excluded.hours,
        tasking_status = excluded.tasking_status,
        task_id = excluded.task_id,
        screenshot_url = excluded.screenshot_url,
        photo_ref = coalesce(excluded.photo_ref, attendance.photo_ref),
        filed_by = excluded.filed_by,
        updated_at = now()
  returning id into v_id;

  return v_id;
end;
$$;

revoke execute on function public.file_attendance(uuid, date, text, text, text, text, text) from public, anon;
grant execute on function public.file_attendance(uuid, date, text, text, text, text, text) to authenticated;

commit;

-- So the API sees the new function and columns straight away.
notify pgrst, 'reload schema';
