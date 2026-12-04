-- 028 · Manual INR on USD payments. Idempotent; no data is touched.
--   The Forex Calculator and the Payment Ledger are fully separate. A USD-category payment now stores the
--   USD amount and the INR amount exactly as staff typed them; no exchange rate is required, read
--   (app_settings.usd_to_inr_rate) or applied, and amount_inr is never derived from amount_usd.
--   * fn_resolve_payment_amounts: USD categories need amount_usd > 0 AND a manual amount_inr > 0; exchange_rate
--     is stored as NULL. The INR-only branch (Admission Fee) is unchanged. Signature unchanged, so
--     log_student_payment / update_student_payment / record_admission_payment need no redefinition.
--   * fn_payment_defaults: no longer fills amount_inr from the default rate on direct inserts.
--   Existing rows (and their recorded exchange_rate / amount_inr) are never rewritten.
begin;

create or replace function public.fn_resolve_payment_amounts(cat public.payment_categories,fee public.student_fees,
  p_amount_usd numeric,p_amount_inr numeric,p_rate numeric,p_paid_currency text,
  out ledger numeric,out usd numeric,out inr numeric,out rate numeric,out paid public.currency_code)
language plpgsql stable security definer set search_path='' as $$
begin
  if cat.expected_usd is null then
    if p_amount_inr is null or p_amount_inr<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter an INR amount greater than zero.'); end if;
    if coalesce(p_paid_currency,'INR')<>'INR' then perform public.fn_raise('INVALID_CURRENCY',cat.display_name||' is collected in INR.'); end if;
    usd:=null; rate:=null; inr:=round(p_amount_inr,2); paid:='INR';
  else
    if p_amount_usd is null or p_amount_usd<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter a USD amount greater than zero.'); end if;
    if p_amount_inr is null or p_amount_inr<=0 then perform public.fn_raise('INVALID_AMOUNT','Enter the INR amount greater than zero.'); end if;
    if coalesce(p_paid_currency,'USD') not in ('INR','USD') then perform public.fn_raise('INVALID_CURRENCY','Choose INR or USD.'); end if;
    -- Both amounts are independent manual entries; p_rate is accepted for signature compatibility and ignored.
    usd:=round(p_amount_usd,2); inr:=round(p_amount_inr,2); rate:=null; paid:=coalesce(p_paid_currency,'USD')::public.currency_code;
  end if;
  ledger:=case fee.currency when 'USD' then usd when 'INR' then inr end;
  if ledger is null then perform public.fn_raise('CURRENCY_MISMATCH',format('%s is billed in %s.',fee.name,fee.currency)); end if;
end $$;

create or replace function public.fn_payment_defaults() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_code text;
begin
  select code into v_code from public.student_fees where id=new.student_fee_id;
  if new.category is null then select key into new.category from public.payment_categories where fee_code=v_code; end if;
  new.paid_currency := coalesce(new.paid_currency, case when new.currency in ('INR','USD') then new.currency end);
  if new.currency='INR' then
    new.amount_inr := coalesce(new.amount_inr,new.amount);
  elsif new.currency='USD' then
    new.amount_usd := coalesce(new.amount_usd,new.amount);
  end if;
  return new;
end $$;

revoke all on function public.fn_resolve_payment_amounts(public.payment_categories,public.student_fees,numeric,numeric,numeric,text) from public, anon, authenticated;
revoke all on function public.fn_payment_defaults() from public, anon, authenticated;

commit;
