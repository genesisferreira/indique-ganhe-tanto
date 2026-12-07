-- 3.1F-J20 preflight (somente leitura). Sem PII, sem valores além de contagens.
select metric, value from (
  select 'dup_entitlements_new_key' metric, (select count(*) from (select 1 from public.employee_commission_entitlements e where e.reversal_of is null group by e.opportunity_id, e.employee_id, e.attribution_role, e.trigger_kind having count(*) > 1) d)::text value
  union all select 'active_overlap_pairs', (select count(*) from public.employee_commission_rules a join public.employee_commission_rules b on a.id < b.id
      where a.status='active' and a.active and b.status='active' and b.active and a.attribution_role is not distinct from b.attribution_role
        and (a.attribution_role is not null or a.sector_id is not distinct from b.sector_id)
        and daterange(a.effective_from,a.effective_until,'[]') && daterange(b.effective_from,b.effective_until,'[]'))::text
  union all select 'active_rules', (select count(*) from public.employee_commission_rules where status='active' and active)::text
  union all select 'target_rule_matches', (select count(*) from public.employee_commission_rules r where r.rule_name='vendas externas bruna' and r.attribution_role='external_sales_originator' and r.method='fixed_amount' and r.fixed_amount=50.00 and r.effective_from=date '2026-11-23' and r.version=1)::text
  union all select 'target_rule_active', (select count(*) from public.employee_commission_rules r where r.rule_name='vendas externas bruna' and r.attribution_role='external_sales_originator' and r.status='active' and r.active)::text
  union all select 'keep_rule_active', (select count(*) from public.employee_commission_rules r where r.rule_name='Comissão fixa — Vendedor Externo' and r.attribution_role='external_sales_originator' and r.fixed_amount=50.00 and r.effective_from=date '2026-11-13' and r.status='active' and r.active)::text
  union all select 'technician_rule_active', (select count(*) from public.employee_commission_rules r where r.attribution_role='technician_originator' and r.status='active' and r.active)::text
  union all select 'entitlements', (select count(*) from public.employee_commission_entitlements)::text
  union all select 'rewards', (select count(*) from public.rewards)::text
  union all select 'wallet_transactions', (select count(*) from public.wallet_transactions)::text
  union all select 'prereq_functions', (select (count(*) = 5)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('cron_accrue_fixed_commission','admin_reconcile_employee_commissions','admin_activate_commission_rule','admin_list_commission_rules','commission_j7_employee_invoice_evidence'))
  union all select 'prereq_append_only_fn', (select (count(*) = 1)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='trg_finance_append_only')
  union all select 'j20_objects_present', (select count(*)::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'commission_j20_%')
) m;
