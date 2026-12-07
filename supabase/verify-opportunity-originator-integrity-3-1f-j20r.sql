-- 3.1F-J20R verify (somente leitura).
select check_name, ok from (
  select 'trigger_deferred_constraint' check_name, exists(select 1 from pg_trigger t where t.tgname = 'trg_referrals_require_originator'
      and t.tgrelid = 'public.referrals'::regclass and not t.tgisinternal and t.tgdeferrable and t.tginitdeferred and t.tgconstraint <> 0) ok
  union all select 'fn_definer', exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'trg_referrals_require_originator' and p.prosecdef and 'search_path=public, pg_temp' = any(p.proconfig))
  union all select 'fn_not_client_callable', not has_function_privilege('authenticated', 'public.trg_referrals_require_originator()', 'execute')
      and not has_function_privilege('anon', 'public.trg_referrals_require_originator()', 'execute')
  union all select 'employee_without_originator_zero', not exists (select 1 from public.referrals r where r.origin_kind = 'employee'
      and not exists (select 1 from public.sales_opportunity_attributions a where a.opportunity_id = r.id and a.attribution_role in ('technician_originator','external_sales_originator')))
  union all select 'partner_without_originator_zero', not exists (select 1 from public.referrals r where r.origin_kind = 'partner_merchant'
      and not exists (select 1 from public.partner_merchant_attributions a where a.opportunity_id = r.id))
  union all select 'origins_rpc_admin_and_own_commercial', exists(select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'list_employee_opportunity_origins' and p.prosecdef)
      and has_function_privilege('authenticated', 'public.list_employee_opportunity_origins(uuid[])', 'execute')
      and not has_function_privilege('anon', 'public.list_employee_opportunity_origins(uuid[])', 'execute')
) v;
