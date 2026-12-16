-- ============================================================================================
-- Billing: an admin can recalculate a month. The month's Supabase bill is split equally again
-- across every lead already on that month, paid or not, the same way starting a month splits it
-- (rounded to the cent). Until now, changing the bill left each share as it was, to be changed one
-- by one. Paid status, payment reports and notes are kept. Who is on the month doesn't change:
-- adding or removing a lead is still its own action. Recorded in the Activity Log.
-- Run after 20261218_lead_transfer_cbs.sql.
-- ============================================================================================

begin;

-- Returns how many leads the bill was split across.
create or replace function public.recalculate_billing_month(p_month date)
returns integer language plpgsql security definer set search_path = public
as $$
declare
  v_month date := date_trunc('month', p_month)::date;
  v_amount numeric;
  v_currency text;
  v_leads integer;
  v_share numeric(10, 2);
begin
  if not public.is_admin() then
    raise exception 'Only an admin can manage billing.';
  end if;
  select supabase_amount, currency into v_amount, v_currency from public.billing_months where month = v_month;
  if v_currency is null then
    raise exception 'Start that month first.';
  end if;

  select count(*) into v_leads from public.lead_bills where month = v_month;
  if v_leads = 0 then
    raise exception 'No leads are billed for that month. Add one first.';
  end if;

  v_share := round(v_amount / v_leads, 2);
  update public.lead_bills set amount = v_share where month = v_month;

  perform public.write_audit('billing_month_recalculated', null,
    'Recalculated ' || public.billing_month_label(v_month) || ': ' || v_currency || ' ' || v_amount
      || ' split across ' || v_leads || ' lead' || case when v_leads = 1 then '' else 's' end
      || ', ' || v_currency || ' ' || v_share || ' each',
    jsonb_build_object('month', v_month, 'supabase_amount', v_amount, 'currency', v_currency, 'leads', v_leads, 'share', v_share));
  return v_leads;
end;
$$;

revoke execute on function public.recalculate_billing_month(date) from public, anon;
grant execute on function public.recalculate_billing_month(date) to authenticated;

commit;
