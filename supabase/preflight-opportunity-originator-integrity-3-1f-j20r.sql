-- 3.1F-J20R preflight (somente leitura). Somente contagens.
select metric, value from (
  select 'employee_opportunities' metric, (select count(*) from public.referrals where origin_kind = 'employee')::text value
  union all select 'employee_without_originator', (select count(*) from public.referrals r where r.origin_kind = 'employee'
      and not exists (select 1 from public.sales_opportunity_attributions a where a.opportunity_id = r.id and a.attribution_role in ('technician_originator','external_sales_originator')))::text
  union all select 'partner_opportunities', (select count(*) from public.referrals where origin_kind = 'partner_merchant')::text
  union all select 'partner_without_originator', (select count(*) from public.referrals r where r.origin_kind = 'partner_merchant'
      and not exists (select 1 from public.partner_merchant_attributions a where a.opportunity_id = r.id))::text
  union all select 'trigger_present', (select count(*) from pg_trigger where tgname = 'trg_referrals_require_originator' and not tgisinternal)::text
  union all select 'entitlements', (select count(*) from public.employee_commission_entitlements)::text
  union all select 'rewards', (select count(*) from public.rewards)::text
  union all select 'wallet_transactions', (select count(*) from public.wallet_transactions)::text
) m;
