-- 3.1F-J20 verify (somente leitura).
with fn as (
  select p.proname, p.prosecdef, p.proconfig, pg_get_functiondef(p.oid) d, p.oid
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
)
select check_name, ok from (
  select 'fn_admin_deactivate_definer' check_name, exists(select 1 from fn where proname='admin_deactivate_commission_rule' and prosecdef and 'search_path=public, pg_temp' = any(proconfig)) ok
  union all select 'fn_state_definer', exists(select 1 from fn where proname='admin_commission_operational_state' and prosecdef and 'search_path=public, pg_temp' = any(proconfig))
  union all select 'fn_failure_definer', exists(select 1 from fn where proname='cron_record_fixed_commission_failure' and prosecdef)
  union all select 'grant_deactivate_authenticated', has_function_privilege('authenticated','public.admin_deactivate_commission_rule(jsonb)','execute')
  union all select 'grant_deactivate_not_anon', not has_function_privilege('anon','public.admin_deactivate_commission_rule(jsonb)','execute')
  union all select 'grant_state_authenticated', has_function_privilege('authenticated','public.admin_commission_operational_state()','execute')
  union all select 'grant_state_not_anon', not has_function_privilege('anon','public.admin_commission_operational_state()','execute')
  union all select 'grant_failure_service_only', has_function_privilege('service_role','public.cron_record_fixed_commission_failure(uuid,text)','execute')
      and not has_function_privilege('authenticated','public.cron_record_fixed_commission_failure(uuid,text)','execute')
      and not has_function_privilege('anon','public.cron_record_fixed_commission_failure(uuid,text)','execute')
  union all select 'grant_cron_accrue_service_only', has_function_privilege('service_role','public.cron_accrue_fixed_commission(uuid)','execute')
      and not has_function_privilege('authenticated','public.cron_accrue_fixed_commission(uuid)','execute')
      and not has_function_privilege('anon','public.cron_accrue_fixed_commission(uuid)','execute')
  union all select 'helpers_not_public', not has_function_privilege('authenticated','public.commission_j20_lock_opportunity(uuid)','execute')
      and not has_function_privilege('anon','public.commission_j20_lock_opportunity(uuid)','execute')
      and not has_function_privilege('authenticated','public.commission_j20_deactivate_rule(uuid,text,text,uuid,text)','execute')
      and not has_function_privilege('anon','public.commission_j20_deactivate_rule(uuid,text,text,uuid,text)','execute')
      and not has_function_privilege('service_role','public.commission_j20_deactivate_rule(uuid,text,text,uuid,text)','execute')
  union all select 'cron_unified_lock', exists(select 1 from fn where proname='cron_accrue_fixed_commission' and d like '%commission_j20_lock_opportunity%' and d not like '%igt.fixed.%' and d like '%commission_j7_employee_invoice_evidence%' and d like '%commission_j20_rule_snapshot%')
  union all select 'reconcile_unified_lock', exists(select 1 from fn where proname='admin_reconcile_employee_commissions' and d like '%commission_j20_lock_opportunity%' and d not like '%igt.entitlement.accrue:%' and d like '%commission_j20_rule_snapshot%')
  union all select 'activate_overlap_guard', exists(select 1 from fn where proname='admin_activate_commission_rule' and d like '%active_rule_overlap%')
  union all select 'dedupe_index_without_rule', exists(select 1 from pg_indexes where schemaname='public' and indexname='employee_commission_entitlements_one_per_trigger_uidx' and indexdef like 'CREATE UNIQUE INDEX%' and indexdef like '%(opportunity_id, employee_id, attribution_role, trigger_kind)%' and indexdef not like '%rule_id%')
  union all select 'overlap_trigger', exists(select 1 from pg_trigger where tgname='trg_employee_commission_rules_active_no_overlap' and tgrelid='public.employee_commission_rules'::regclass and not tgisinternal)
  union all select 'overlap_zero', public.commission_j20_active_overlap_count() = 0
  union all select 'failures_rls', (select relrowsecurity from pg_class where oid='public.employee_commission_accrual_failures'::regclass)
  union all select 'failures_no_client_grants', not has_table_privilege('anon','public.employee_commission_accrual_failures','select') and not has_table_privilege('authenticated','public.employee_commission_accrual_failures','select')
  union all select 'audit_action_added', exists(select 1 from pg_constraint where conname='finance_audit_events_action_chk' and pg_get_constraintdef(oid) like '%commission_rule_deactivated%')
  union all select 'percentage_blocked', public.commission_j6_method_activatable('percentage') = false
  union all select 'first_invoice_blocked', public.commission_j6_method_activatable('first_invoice_value') = false
  union all select 'fixed_activatable', public.commission_j6_method_activatable('fixed_amount') = true
) v;
