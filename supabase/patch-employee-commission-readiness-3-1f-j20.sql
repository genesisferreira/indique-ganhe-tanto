-- 3.1F-J20: prontidão operacional da comissão fixa de Vendedor Externo.
-- Aditiva e reaplicável. Sem backfill financeiro, sem reward/wallet, sem pagamento.
-- 1) auditoria de desativação de regra ativa; 2) uma regra ativa por papel/vigência;
-- 3) dedupe de direito sem rule_id; 4) lock único cron x reconciliação manual;
-- 5) snapshot completo da regra; 6) falhas do worker auditadas sem PII/valores;
-- 7) estado operacional consultado no banco; 8) desativação única da regra duplicada.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 0. fail-closed: nenhum direito duplicado pela chave nova.
do $j20$
begin
  if exists (
    select 1 from public.employee_commission_entitlements e
     where e.reversal_of is null
     group by e.opportunity_id, e.employee_id, e.attribution_role, e.trigger_kind
    having count(*) > 1
  ) then
    raise exception 'j20_entitlement_duplicates_exist' using errcode = 'P0001';
  end if;
end
$j20$;

-- 1. auditoria: nova ação (superconjunto da lista anterior).
alter table public.finance_audit_events drop constraint if exists finance_audit_events_action_chk;
alter table public.finance_audit_events add constraint finance_audit_events_action_chk check (action = any (array[
  'attribution_created', 'commission_rule_draft_created', 'commission_rule_draft_versioned', 'compensation_draft_configured', 'worked_day_recorded', 'worked_day_changed', 'payroll_competence_draft_opened', 'payroll_adjustment_added', 'approve', 'adjust', 'reverse', 'reopen', 'pay', 'commission_rule_draft_archived', 'compensation_draft_versioned', 'compensation_draft_archived', 'segregation_override', 'payroll_competence_calculated', 'payroll_competence_reviewed', 'payroll_competence_closed', 'commission_rule_approved', 'commission_rule_activated', 'commission_reconcile_started', 'commission_reconcile_finished', 'entitlement_accrued', 'entitlement_approved', 'entitlement_included', 'commission_rule_deactivated'
]));
alter table public.finance_audit_events drop constraint if exists finance_audit_events_reason_required_chk;
alter table public.finance_audit_events add constraint finance_audit_events_reason_required_chk check (
  (action <> all (array['approve', 'adjust', 'reverse', 'reopen', 'pay', 'payroll_adjustment_added', 'segregation_override', 'payroll_competence_closed', 'commission_rule_approved', 'commission_rule_activated', 'entitlement_approved', 'entitlement_included', 'commission_rule_deactivated']))
  or (char_length(btrim(coalesce(reason, ''))) >= 3)
);

-- 2. falhas do worker: somente código e oportunidade; sem valores, sem PII, append-only.
create table if not exists public.employee_commission_accrual_failures (
  id uuid primary key default gen_random_uuid(),
  opportunity_id uuid,
  source text not null,
  code text not null,
  created_at timestamptz not null default timezone('utc', now()),
  constraint employee_commission_accrual_failures_source_chk check (source in ('cron', 'admin_reconcile')),
  constraint employee_commission_accrual_failures_code_chk check (code in (
    'rpc_error', 'rpc_rejected', 'invalid_referral', 'not_found', 'unexpected_response'
  ))
);
create index if not exists employee_commission_accrual_failures_created_idx
  on public.employee_commission_accrual_failures (created_at desc);
alter table public.employee_commission_accrual_failures enable row level security;
revoke all on table public.employee_commission_accrual_failures from public, anon, authenticated, service_role;
drop trigger if exists trg_employee_commission_accrual_failures_append_only on public.employee_commission_accrual_failures;
create trigger trg_employee_commission_accrual_failures_append_only
  before update or delete on public.employee_commission_accrual_failures
  for each row execute function public.trg_finance_append_only();

create or replace function public.cron_record_fixed_commission_failure(p_referral_id uuid, p_code text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_code text := case when p_code in ('rpc_error', 'rpc_rejected', 'invalid_referral', 'not_found', 'unexpected_response')
                      then p_code else 'unexpected_response' end;
begin
  insert into public.employee_commission_accrual_failures (opportunity_id, source, code)
  values (p_referral_id, 'cron', v_code);
end;
$$;
revoke all on function public.cron_record_fixed_commission_failure(uuid, text) from public, anon, authenticated;
grant execute on function public.cron_record_fixed_commission_failure(uuid, text) to service_role;

-- 3. lock único por oportunidade (cron e reconciliação manual).
create or replace function public.commission_j20_lock_opportunity(p_opportunity uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('igt.commission.opportunity:' || p_opportunity::text, 0));
end;
$$;
revoke all on function public.commission_j20_lock_opportunity(uuid) from public, anon, authenticated, service_role;

-- 4. snapshot completo da regra aplicada.
create or replace function public.commission_j20_rule_snapshot(p_rule public.employee_commission_rules)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'ruleId', p_rule.id,
    'ruleVersion', p_rule.version,
    'method', p_rule.method,
    'trigger', p_rule.trigger_kind,
    'fixedAmount', trim(to_char(p_rule.fixed_amount, 'FM99999990.00')),
    'attributionRole', p_rule.attribution_role,
    'currency', p_rule.currency,
    'effectiveFrom', to_char(p_rule.effective_from, 'YYYY-MM-DD')
  );
$$;
revoke all on function public.commission_j20_rule_snapshot(public.employee_commission_rules) from public, anon, authenticated, service_role;

-- 5. uma regra ativa por papel (ou setor sem papel) com vigência sobreposta.
create or replace function public.commission_j20_lock_active_scope(p_role text, p_sector uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(
    'igt.commission_rule.active_scope:' || coalesce(p_role, 'sector:' || coalesce(p_sector::text, 'none')), 0));
end;
$$;
revoke all on function public.commission_j20_lock_active_scope(text, uuid) from public, anon, authenticated, service_role;

create or replace function public.commission_j20_active_overlap_exists(
  p_id uuid, p_skip_family uuid, p_role text, p_sector uuid, p_from date, p_until date
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.employee_commission_rules r
     where r.id <> p_id
       and (p_skip_family is null or r.rule_family_id <> p_skip_family)
       and r.status = 'active' and r.active
       and r.attribution_role is not distinct from p_role
       and (p_role is not null or r.sector_id is not distinct from p_sector)
       and daterange(r.effective_from, r.effective_until, '[]') && daterange(p_from, p_until, '[]')
  );
$$;
revoke all on function public.commission_j20_active_overlap_exists(uuid, uuid, text, uuid, date, date) from public, anon, authenticated, service_role;

create or replace function public.commission_j20_active_overlap_count()
returns integer
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select count(*)::int from public.employee_commission_rules a
    join public.employee_commission_rules b on a.id < b.id
   where a.status = 'active' and a.active and b.status = 'active' and b.active
     and a.attribution_role is not distinct from b.attribution_role
     and (a.attribution_role is not null or a.sector_id is not distinct from b.sector_id)
     and daterange(a.effective_from, a.effective_until, '[]') && daterange(b.effective_from, b.effective_until, '[]');
$$;
revoke all on function public.commission_j20_active_overlap_count() from public, anon, authenticated, service_role;

create or replace function public.trg_employee_commission_rules_active_no_overlap()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if NEW.status = 'active' and NEW.active
     and (TG_OP = 'INSERT' or OLD.status is distinct from 'active' or OLD.active is distinct from true) then
    perform public.commission_j20_lock_active_scope(NEW.attribution_role, NEW.sector_id);
    if public.commission_j20_active_overlap_exists(NEW.id, null, NEW.attribution_role, NEW.sector_id, NEW.effective_from, NEW.effective_until) then
      raise exception 'employee_commission_rule_active_overlap' using errcode = 'P0001';
    end if;
  end if;
  return NEW;
end;
$$;
revoke all on function public.trg_employee_commission_rules_active_no_overlap() from public, anon, authenticated, service_role;

-- 6. dedupe sem rule_id (o índice antigo permanece; este é mais estrito).
create unique index if not exists employee_commission_entitlements_one_per_trigger_uidx
  on public.employee_commission_entitlements (opportunity_id, employee_id, attribution_role, trigger_kind)
  where reversal_of is null;

-- 7. desativação auditada de regra ativa (histórico preservado; direitos existentes intactos).
create or replace function public.commission_j20_deactivate_rule(
  p_rule_id uuid, p_reason text, p_key text, p_actor uuid, p_actor_role text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rule public.employee_commission_rules;
  v_event public.finance_audit_events;
begin
  if p_key is null or p_key !~ '^[A-Za-z0-9_-]{16,128}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_idempotency_key');
  end if;
  if p_reason is null or char_length(btrim(p_reason)) < 20 or char_length(btrim(p_reason)) > 500 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('igt.commission_rule.idem:' || p_key, 0));
  select * into v_event from public.finance_audit_events a where a.idempotency_key = p_key;
  if found then
    if v_event.action = 'commission_rule_deactivated' and v_event.entity_id = p_rule_id then
      return jsonb_build_object('ok', true, 'idempotent', true, 'ruleId', p_rule_id, 'status', 'inactive');
    end if;
    return jsonb_build_object('ok', false, 'code', 'idempotency_conflict');
  end if;
  select * into v_rule from public.employee_commission_rules r where r.id = p_rule_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'rule_not_found');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('igt.commission_rule.family:' || v_rule.rule_family_id::text, 0));
  perform public.commission_j20_lock_active_scope(v_rule.attribution_role, v_rule.sector_id);
  select * into v_rule from public.employee_commission_rules r where r.id = p_rule_id for update;
  if v_rule.status <> 'active' or not v_rule.active then
    return jsonb_build_object('ok', false, 'code', 'invalid_status');
  end if;
  update public.employee_commission_rules set status = 'inactive', active = false where id = v_rule.id;
  insert into public.finance_audit_events (
    actor_id, actor_role, action, entity_type, entity_id, before_state, after_state, reason, operation_id, idempotency_key
  ) values (
    p_actor, p_actor_role, 'commission_rule_deactivated', 'employee_commission_rule', v_rule.id,
    jsonb_build_object('status', 'active', 'active', true, 'version', v_rule.version, 'method', v_rule.method,
                       'attribution_role', v_rule.attribution_role, 'trigger_kind', v_rule.trigger_kind),
    jsonb_build_object('status', 'inactive', 'previous_status', 'active', 'active', false, 'version', v_rule.version),
    btrim(p_reason), p_key, p_key
  );
  return jsonb_build_object('ok', true, 'idempotent', false, 'ruleId', v_rule.id, 'status', 'inactive');
end;
$$;
revoke all on function public.commission_j20_deactivate_rule(uuid, text, text, uuid, text) from public, anon, authenticated, service_role;

create or replace function public.admin_deactivate_commission_rule(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role text := public.finance_admin_actor_role();
begin
  if v_role is distinct from 'admin_master' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or not public.finance_jsonb_keys_allowed(p_payload, array['idempotencyKey', 'ruleId', 'reason']) then
    return jsonb_build_object('ok', false, 'code', 'unknown_field');
  end if;
  if jsonb_typeof(p_payload -> 'idempotencyKey') is distinct from 'string' then
    return jsonb_build_object('ok', false, 'code', 'invalid_idempotency_key');
  end if;
  if not public.finance_json_is_uuid(p_payload -> 'ruleId') then
    return jsonb_build_object('ok', false, 'code', 'rule_not_found');
  end if;
  if jsonb_typeof(p_payload -> 'reason') is distinct from 'string' then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  return public.commission_j20_deactivate_rule(
    (p_payload ->> 'ruleId')::uuid, p_payload ->> 'reason', p_payload ->> 'idempotencyKey', auth.uid(), v_role
  );
end;
$$;
revoke all on function public.admin_deactivate_commission_rule(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.admin_deactivate_commission_rule(jsonb) to authenticated;

-- 8. funções existentes recriadas com lock único, dedupe por gatilho e snapshot completo.
CREATE OR REPLACE FUNCTION public.cron_accrue_fixed_commission(p_referral_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_origin text;
  v_contract text;
  v_invoice text;
  v_employee uuid;
  v_role text;
  v_attr_id uuid;
  v_partner uuid;
  v_rule public.employee_commission_rules;
  v_partner_rule public.partner_merchant_rules;
  v_amt numeric(10,2);
  v_ent uuid;
  v_key text;
begin
  if p_referral_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_referral');
  end if;
  perform public.commission_j20_lock_opportunity(p_referral_id);
  select rf.origin_kind,
         coalesce(rf.brbyte_contract_pk, rf.brbyte_id_contrato),
         rf.brbyte_first_invoice_pk
    into v_origin, v_contract, v_invoice
    from public.referrals rf
   where rf.id = p_referral_id
   for update;
  if v_origin is null then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if v_origin not in ('employee', 'partner_merchant') then
    return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'not_fixed_origin');
  end if;
  if v_contract is null or v_contract !~ '^[0-9]{1,18}$' or v_invoice is null or v_invoice !~ '^[0-9]{1,18}$' then
    return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'invoice_not_ready');
  end if;

  if v_origin = 'employee' then
    v_contract := null;
    v_invoice := null;
    select ev.contract_pk, ev.invoice_pk into v_contract, v_invoice
      from public.commission_j7_employee_invoice_evidence(p_referral_id) ev;
    if v_contract is null or v_invoice is null then
      return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'invoice_not_ready');
    end if;
    select a.id, a.employee_id, a.attribution_role
      into v_attr_id, v_employee, v_role
      from public.sales_opportunity_attributions a
     where a.opportunity_id = p_referral_id
       and a.attribution_role in ('technician_originator', 'external_sales_originator')
     order by a.created_at
     limit 1;
    if v_attr_id is null then
      return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'attribution_missing');
    end if;
    if exists (
      select 1 from public.employee_commission_entitlements e
       where e.opportunity_id = p_referral_id
         and e.employee_id = v_employee
         and e.attribution_role = v_role
         and e.trigger_kind = 'first_valid_invoice_generated'
         and e.reversal_of is null
    ) then
      return jsonb_build_object('ok', true, 'accrued', 0, 'idempotent', true);
    end if;
    select * into v_rule
      from public.employee_commission_rules ru
     where ru.active and ru.status = 'active'
       and ru.method = 'fixed_amount'
       and ru.trigger_kind = 'first_valid_invoice_generated'
       and ru.attribution_role = v_role
       and ru.effective_from <= public.comp_cfg_today()
       and (ru.effective_until is null or ru.effective_until >= public.comp_cfg_today())
     order by ru.effective_from desc, ru.version desc
     limit 1;
    if v_rule.id is null then
      return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'rule_inactive');
    end if;
    v_amt := public.commission_j6_calculate('fixed_amount', v_rule.fixed_amount, null, null);
    if v_amt is null or v_amt <= 0 then
      return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'invalid_rule_amount');
    end if;
    v_key := left('j15b' || replace(p_referral_id::text, '-', '') || replace(v_employee::text, '-', '') || replace(v_rule.id::text, '-', ''), 128);
    begin
      insert into public.employee_commission_entitlements (
        opportunity_id, employee_id, attribution_id, rule_id, attribution_role, trigger_kind,
        triggering_contract_pk, triggering_invoice_pk, status, amount, currency, source,
        evidence_at, accrued_at, idempotency_key, rule_snapshot, evidence_snapshot
      ) values (
        p_referral_id, v_employee, v_attr_id, v_rule.id,
        v_role, 'first_valid_invoice_generated',
        v_contract, v_invoice, 'accrued', v_amt, 'BRL', 'future_invoice_evaluation',
        timezone('utc', now()), timezone('utc', now()), v_key,
        public.commission_j20_rule_snapshot(v_rule),
        jsonb_build_object('evidenceKind', 'crm_persisted', 'fullPaymentProven', false, 'invoiceDeleted', false)
      ) returning id into v_ent;
    exception when unique_violation then
      return jsonb_build_object('ok', true, 'accrued', 0, 'idempotent', true);
    end;
    perform public.payroll_j5_audit(
      'entitlement_accrued', 'employee_commission_entitlement', v_ent,
      '{}'::jsonb, jsonb_build_object('status', 'accrued', 'method', 'fixed_amount'), null, v_key
    );
    return jsonb_build_object('ok', true, 'accrued', 1, 'entitlementId', v_ent);
  end if;

  select a.partner_merchant_id into v_partner
    from public.partner_merchant_attributions a
   where a.opportunity_id = p_referral_id
   limit 1;
  if v_partner is null then
    return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'attribution_missing');
  end if;
  if exists (
    select 1 from public.partner_commission_entitlements e
     where e.partner_merchant_id = v_partner
       and e.opportunity_id = p_referral_id
       and e.trigger_kind = 'invoice_generated'
  ) then
    return jsonb_build_object('ok', true, 'accrued', 0, 'idempotent', true);
  end if;
  select * into v_partner_rule
    from public.partner_merchant_rules r
   where r.partner_merchant_id = v_partner
   order by r.version desc
   limit 1;
  if v_partner_rule.id is null or v_partner_rule.kind is distinct from 'fixed_amount' or v_partner_rule.status is distinct from 'configured' then
    return jsonb_build_object('ok', true, 'accrued', 0, 'code', 'rule_inactive');
  end if;
  perform set_config('igt.partner_entitlement_reconcile', 'on', true);
  insert into public.partner_commission_entitlements (
    partner_merchant_id, opportunity_id, rule_id, trigger_kind, evidence_invoice_pk
  ) values (
    v_partner, p_referral_id, v_partner_rule.id, 'invoice_generated', v_invoice
  );
  perform set_config('igt.partner_entitlement_reconcile', 'off', true);
  perform public.partner_audit(
    'partner_entitlement_accrued', v_partner, p_referral_id, null,
    jsonb_build_object('kind', 'fixed_amount', 'trigger', 'invoice_generated', 'status', 'accrued')
  );
  return jsonb_build_object('ok', true, 'accrued', 1);
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_reconcile_employee_commissions(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_role text := public.finance_admin_actor_role();
  v_key text;
  v_limit int := 50;
  v_run uuid;
  v_existing public.employee_commission_reconcile_runs;
  v_cursor uuid;
  v_attr record;
  v_rule public.employee_commission_rules;
  v_contract_pk text;
  v_invoice_pk text;
  v_n int := 0;
  v_skip_unproven int := 0;
  v_skip_rule int := 0;
  v_skip_exist int := 0;
  v_accrued int := 0;
  v_done boolean := true;
  v_today date := public.comp_cfg_today();
  v_amt numeric(10,2);
  v_ent_id uuid;
  v_ent_key text;
  v_snap jsonb;
  v_evidence jsonb;
begin
  if v_role is null then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or not public.finance_jsonb_keys_allowed(p_payload, array['idempotencyKey', 'limit', 'runId']) then
    return jsonb_build_object('ok', false, 'code', 'unknown_field');
  end if;
  v_key := p_payload ->> 'idempotencyKey';
  if v_key is null or v_key !~ '^[A-Za-z0-9_-]{16,128}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_idempotency_key');
  end if;
  if p_payload ? 'limit' then
    if jsonb_typeof(p_payload -> 'limit') <> 'number' then return jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
    v_limit := (p_payload ->> 'limit')::int;
    if v_limit < 1 or v_limit > 200 then return jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('igt.commission.reconcile', 0));
  select * into v_existing from public.employee_commission_reconcile_runs rr where rr.idempotency_key = v_key;
  if v_existing.id is not null and v_existing.status = 'completed' then
    return jsonb_build_object('ok', true, 'idempotent', true, 'runId', v_existing.id, 'status', 'completed',
      'scanned', v_existing.scanned, 'accrued', v_existing.accrued,
      'skippedUnproven', v_existing.skipped_unproven, 'skippedNoRule', v_existing.skipped_no_rule,
      'skippedExisting', v_existing.skipped_existing, 'erpRequests', 0, 'done', true);
  end if;
  if p_payload ? 'runId' then
    if not public.finance_json_is_uuid(p_payload -> 'runId') then return jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
    select * into v_existing from public.employee_commission_reconcile_runs rr where rr.id = (p_payload ->> 'runId')::uuid;
    if v_existing.id is null then return jsonb_build_object('ok', false, 'code', 'invalid_payload'); end if;
    if v_existing.status = 'running' and v_existing.idempotency_key is distinct from v_key then
      return jsonb_build_object('ok', false, 'code', 'reconcile_in_progress');
    end if;
  elsif exists (select 1 from public.employee_commission_reconcile_runs rr where rr.status = 'running' and rr.idempotency_key is distinct from v_key) then
    return jsonb_build_object('ok', false, 'code', 'reconcile_in_progress');
  end if;
  if v_existing.id is null then
    insert into public.employee_commission_reconcile_runs (status, limit_rows, actor_id, idempotency_key)
    values ('running', v_limit, auth.uid(), v_key)
    returning * into v_existing;
    perform public.payroll_j5_audit('commission_reconcile_started', 'employee_commission_reconcile_run', v_existing.id,
      '{}'::jsonb, jsonb_build_object('status', 'running'), null, v_key);
  end if;
  v_run := v_existing.id;
  v_cursor := v_existing.cursor_opportunity_id;
  v_skip_unproven := v_existing.skipped_unproven;
  v_skip_rule := v_existing.skipped_no_rule;
  v_skip_exist := v_existing.skipped_existing;
  v_accrued := v_existing.accrued;

  for v_attr in
    select a.id as attribution_id, a.opportunity_id, a.employee_id, a.attribution_role
      from public.sales_opportunity_attributions a
      join public.referrals rf on rf.id = a.opportunity_id
     where rf.origin_kind = 'employee'
       and a.attribution_role in ('technician_originator', 'external_sales_originator')
       and (v_cursor is null or a.opportunity_id > v_cursor)
     order by a.opportunity_id, a.id
     limit v_limit
  loop
    v_n := v_n + 1;
    v_cursor := v_attr.opportunity_id;
    perform public.commission_j20_lock_opportunity(v_attr.opportunity_id);
    if exists (
      select 1 from public.employee_commission_entitlements e
       where e.opportunity_id = v_attr.opportunity_id and e.employee_id = v_attr.employee_id
         and e.attribution_role = v_attr.attribution_role
         and e.trigger_kind = 'first_valid_invoice_generated' and e.reversal_of is null
    ) then
      v_skip_exist := v_skip_exist + 1;
      continue;
    end if;

    v_rule := null;
    select * into v_rule
      from public.employee_commission_rules ru
     where ru.active and ru.status = 'active'
       and ru.method = 'fixed_amount'
       and ru.trigger_kind = 'first_valid_invoice_generated'
       and ru.attribution_role = v_attr.attribution_role
       and ru.effective_from <= v_today
       and (ru.effective_until is null or ru.effective_until >= v_today)
     order by ru.effective_from desc, ru.version desc
     limit 1;
    if v_rule.id is null then
      v_skip_rule := v_skip_rule + 1;
      continue;
    end if;

    v_contract_pk := null;
    v_invoice_pk := null;
    select ev.contract_pk, ev.invoice_pk into v_contract_pk, v_invoice_pk
      from public.commission_j7_employee_invoice_evidence(v_attr.opportunity_id) ev;
    if v_invoice_pk is null or v_contract_pk is null then
      v_skip_unproven := v_skip_unproven + 1;
      continue;
    end if;

    v_amt := public.commission_j6_calculate('fixed_amount', v_rule.fixed_amount, null, null);
    if v_amt is null or v_amt <= 0 then
      v_skip_unproven := v_skip_unproven + 1;
      continue;
    end if;

    v_ent_key := left(
      'j7fix' || replace(v_attr.opportunity_id::text, '-', '')
              || replace(v_attr.employee_id::text, '-', '')
              || replace(v_rule.id::text, '-', ''),
      128
    );
    v_snap := public.commission_j20_rule_snapshot(v_rule);
    v_evidence := jsonb_build_object(
      'evidenceKind', 'crm_persisted',
      'evidenceSource', 'crm_persisted',
      'contractIdentityPresent', true,
      'invoiceIdentityPresent', true,
      'fullPaymentProven', false,
      'firstInvoiceOrderProven', false,
      'invoiceDeleted', false,
      'evidenceVersion', 1,
      'triggerKind', 'first_valid_invoice_generated'
    );

    begin
      insert into public.employee_commission_entitlements (
        opportunity_id, employee_id, attribution_id, rule_id, attribution_role, trigger_kind,
        triggering_contract_pk, triggering_invoice_pk, status, amount, currency, source,
        evidence_at, accrued_at, idempotency_key, rule_snapshot, evidence_snapshot
      ) values (
        v_attr.opportunity_id, v_attr.employee_id, v_attr.attribution_id, v_rule.id,
        v_attr.attribution_role, 'first_valid_invoice_generated',
        v_contract_pk, v_invoice_pk, 'accrued', v_amt, 'BRL', 'future_invoice_evaluation',
        timezone('utc', now()), timezone('utc', now()), v_ent_key, v_snap, v_evidence
      ) returning id into v_ent_id;
      perform public.payroll_j5_audit(
        'entitlement_accrued', 'employee_commission_entitlement', v_ent_id,
        '{}'::jsonb,
        jsonb_build_object('status', 'accrued', 'amount', trim(to_char(v_amt, 'FM99999990.00')), 'method', 'fixed_amount'),
        null, v_ent_key
      );
      v_accrued := v_accrued + 1;
    exception
      when unique_violation then
        v_skip_exist := v_skip_exist + 1;
    end;
  end loop;

  v_done := v_n < v_limit;
  update public.employee_commission_reconcile_runs set
    scanned = scanned + v_n,
    accrued = v_accrued,
    skipped_unproven = v_skip_unproven,
    skipped_no_rule = v_skip_rule,
    skipped_existing = v_skip_exist,
    cursor_opportunity_id = v_cursor,
    status = case when v_done then 'completed' else 'paused' end,
    finished_at = case when v_done then timezone('utc', now()) else null end,
    erp_requests = 0
  where id = v_run;
  if v_done then
    perform public.payroll_j5_audit('commission_reconcile_finished', 'employee_commission_reconcile_run', v_run,
      jsonb_build_object('status', 'running'), jsonb_build_object('status', 'completed'), null, left(v_key || '_fin', 128));
  end if;
  return jsonb_build_object(
    'ok', true, 'idempotent', false, 'runId', v_run,
    'status', case when v_done then 'completed' else 'paused' end,
    'scanned', v_existing.scanned + v_n, 'accrued', v_accrued,
    'skippedUnproven', v_skip_unproven, 'skippedNoRule', v_skip_rule,
    'skippedExisting', v_skip_exist, 'erpRequests', 0, 'done', v_done
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_activate_commission_rule(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_role text := public.finance_admin_actor_role();
  v_key text;
  v_id uuid;
  v_reason text;
  v_rule public.employee_commission_rules;
  v_today date := public.comp_cfg_today();
  v_existing uuid;
begin
  if v_role is null then return jsonb_build_object('ok', false, 'code', 'forbidden'); end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or not public.finance_jsonb_keys_allowed(p_payload, array['idempotencyKey', 'ruleId', 'reason']) then
    return jsonb_build_object('ok', false, 'code', 'unknown_field');
  end if;
  v_key := p_payload ->> 'idempotencyKey';
  if v_key is null or v_key !~ '^[A-Za-z0-9_-]{16,128}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_idempotency_key');
  end if;
  v_reason := nullif(btrim(coalesce(p_payload ->> 'reason', '')), '');
  if v_reason is null or char_length(v_reason) < 20 then
    return jsonb_build_object('ok', false, 'code', 'reason_required');
  end if;
  if not public.finance_json_is_uuid(p_payload -> 'ruleId') then
    return jsonb_build_object('ok', false, 'code', 'rule_not_found');
  end if;
  v_id := (p_payload ->> 'ruleId')::uuid;
  select a.entity_id into v_existing from public.finance_audit_events a
   where a.idempotency_key = v_key and a.action = 'commission_rule_activated' limit 1;
  if v_existing is not null then
    return jsonb_build_object('ok', true, 'idempotent', true, 'ruleId', v_existing, 'status', 'active');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('igt.commission_rule.activate:' || v_id::text, 0));
  select * into v_rule from public.employee_commission_rules r where r.id = v_id;
  if v_rule.id is null then return jsonb_build_object('ok', false, 'code', 'rule_not_found'); end if;
  if v_rule.status = 'active' then
    return jsonb_build_object('ok', true, 'idempotent', true, 'ruleId', v_id, 'status', 'active');
  end if;
  if v_rule.status <> 'approved' then return jsonb_build_object('ok', false, 'code', 'invalid_status'); end if;
  if v_rule.effective_from < v_today then return jsonb_build_object('ok', false, 'code', 'retroactive_forbidden'); end if;
  if v_rule.attribution_role = 'internal_sales_responsible' then
    return jsonb_build_object('ok', false, 'code', 'role_disabled');
  end if;
  if not public.commission_j6_method_activatable(v_rule.method) then
    return jsonb_build_object('ok', false, 'code', public.commission_j6_method_block_reason(v_rule.method));
  end if;
  perform public.commission_j20_lock_active_scope(v_rule.attribution_role, v_rule.sector_id);
  if public.commission_j20_active_overlap_exists(v_id, v_rule.rule_family_id, v_rule.attribution_role, v_rule.sector_id, v_rule.effective_from, v_rule.effective_until) then
    return jsonb_build_object('ok', false, 'code', 'active_rule_overlap');
  end if;
  update public.employee_commission_rules
     set status = 'inactive', active = false
   where rule_family_id = v_rule.rule_family_id and status = 'active' and id <> v_id;
  update public.employee_commission_rules
     set status = 'active', active = true
   where id = v_id;
  perform public.payroll_j5_audit('commission_rule_activated', 'employee_commission_rule', v_id,
    jsonb_build_object('status', 'approved', 'active', false, 'method', v_rule.method),
    jsonb_build_object('status', 'active', 'active', true, 'method', v_rule.method),
    v_reason, v_key);
  return jsonb_build_object('ok', true, 'idempotent', false, 'ruleId', v_id, 'status', 'active');
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_list_commission_rules()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_items jsonb;
begin
  if public.finance_admin_actor_role() is null then
    raise exception 'compensation_config_forbidden' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id,
      'familyId', r.rule_family_id,
      'version', r.version,
      'previousVersionId', r.previous_version_id,
      'name', r.rule_name,
      'attributionRole', r.attribution_role,
      'method', r.method,
      'triggerKind', r.trigger_kind,
      'fixedAmount', r.fixed_amount::text,
      'percentageRate', r.percentage_rate::text,
      'percentageBase', r.percentage_base,
      'effectiveFrom', r.effective_from,
      'effectiveUntil', r.effective_until,
      'description', r.description,
      'status', public.comp_cfg_status_label(r.status, false),
      'active', r.active,
      'retroactive', r.retroactive,
      'incomplete', r.method = 'percentage' and r.percentage_base is null,
      'activatable', false,
      'reason', r.change_reason,
      'createdBy', coalesce(nullif(btrim(pc.full_name), ''), 'Administrador'),
      'createdAt', r.created_at,
      'archivedBy', case when arch.created_at is not null then coalesce(nullif(btrim(pa.full_name), ''), 'Administrador') end,
      'archivedAt', arch.created_at,
      'archiveReason', arch.reason
    ) order by r.attribution_role, r.rule_family_id, r.version desc), '[]'::jsonb)
    into v_items
  from (select * from public.employee_commission_rules order by created_at desc limit 500) r
  left join public.profiles pc on pc.id = r.created_by
  left join lateral (
    select a.actor_id, a.created_at, a.reason from public.finance_audit_events a
    where a.entity_type = 'employee_commission_rule' and a.entity_id = r.id
      and a.action in ('commission_rule_draft_archived', 'commission_rule_deactivated')
    order by a.created_at desc limit 1
  ) arch on true
  left join public.profiles pa on pa.id = arch.actor_id;

  return jsonb_build_object(
    'rules', v_items,
    'activeRuleCount', (select count(*) from public.employee_commission_rules where active or status = 'active'),
    'activeOverlapCount', public.commission_j20_active_overlap_count()
  );
end;
$function$;


-- 9. estado operacional consultado no banco (somente leitura; Admin Master / Admin Financeiro).
create or replace function public.admin_commission_operational_state()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_today date := public.comp_cfg_today();
  v_last timestamptz;
begin
  if public.finance_admin_actor_role() is null then
    raise exception 'compensation_config_forbidden' using errcode = '42501';
  end if;
  select max(r.started_at) into v_last
    from public.brbyte_sync_runs r
   where r.status in ('ok', 'partial')
     and r.meta ->> 'triggered_by' = 'cron_automatic'
     and r.meta ->> 'phase' = 'lifecycle_sync'
     and r.meta ->> 'auto_first_invoice' = 'true';
  return jsonb_build_object(
    'activeFixedByRole', coalesce((
      select jsonb_object_agg(x.attribution_role, x.n) from (
        select ru.attribution_role, count(*)::int n
          from public.employee_commission_rules ru
         where ru.active and ru.status = 'active' and ru.method = 'fixed_amount'
           and ru.trigger_kind = 'first_valid_invoice_generated' and ru.attribution_role is not null
           and ru.effective_from <= v_today and (ru.effective_until is null or ru.effective_until >= v_today)
         group by ru.attribution_role) x), '{}'::jsonb),
    'activeRuleCount', (select count(*)::int from public.employee_commission_rules where active and status = 'active'),
    'draftRuleCount', (select count(*)::int from public.employee_commission_rules where status = 'draft'),
    'approvedRuleCount', (select count(*)::int from public.employee_commission_rules where status = 'approved'),
    'activeOverlapCount', public.commission_j20_active_overlap_count(),
    'fixedModalityEnabled', public.commission_j6_method_activatable('fixed_amount'),
    'approvedProfileCount', (select count(*)::int from public.employee_compensation_profiles where status = 'approved'),
    'activeEmployeesWithoutApprovedProfile', (
      select count(*)::int from public.employees e
       where e.status::text = 'active'
         and not exists (select 1 from public.employee_compensation_profiles p where p.employee_id = e.id and p.status = 'approved')),
    'workerLastRunAt', v_last,
    'workerRecentRun', coalesce(v_last >= timezone('utc', now()) - interval '36 hours', false),
    'accrualFailures7d', (select count(*)::int from public.employee_commission_accrual_failures f
                           where f.created_at >= timezone('utc', now()) - interval '7 days')
  );
end;
$$;
revoke all on function public.admin_commission_operational_state() from public, anon, authenticated, service_role;
grant execute on function public.admin_commission_operational_state() to authenticated;

-- 10. desativação única da regra duplicada (decisão DECISOES_J20). Sem efeito se ausente ou já inativa.
do $j20$
declare
  v_n int;
  v_keep int;
  v_target public.employee_commission_rules;
  v_res jsonb;
begin
  select count(*) into v_n from public.employee_commission_rules r
   where r.rule_name = 'vendas externas bruna' and r.attribution_role = 'external_sales_originator'
     and r.method = 'fixed_amount' and r.fixed_amount = 50.00 and r.effective_from = date '2026-11-23' and r.version = 1;
  if v_n = 0 then
    return;
  end if;
  if v_n > 1 then
    raise exception 'j20_target_ambiguous' using errcode = 'P0001';
  end if;
  select * into v_target from public.employee_commission_rules r
   where r.rule_name = 'vendas externas bruna' and r.attribution_role = 'external_sales_originator'
     and r.method = 'fixed_amount' and r.fixed_amount = 50.00 and r.effective_from = date '2026-11-23' and r.version = 1;
  select count(*) into v_keep from public.employee_commission_rules r
   where r.rule_name = 'Comissão fixa — Vendedor Externo' and r.attribution_role = 'external_sales_originator'
     and r.method = 'fixed_amount' and r.fixed_amount = 50.00 and r.effective_from = date '2026-11-13'
     and r.trigger_kind = 'first_valid_invoice_generated' and r.status = 'active' and r.active;
  if v_keep <> 1 then
    raise exception 'j20_keep_rule_missing' using errcode = 'P0001';
  end if;
  if v_target.status = 'active' then
    v_res := public.commission_j20_deactivate_rule(
      v_target.id,
      '3.1F-J20: regra duplicada do papel Vendedor Externo desativada por decisão do Admin Master (DECISOES_J20); permanece a regra Comissão fixa — Vendedor Externo.',
      'j20deactivatevendasexternasbruna01', null, 'system');
    if coalesce(v_res ->> 'ok', 'false') <> 'true' then
      raise exception 'j20_deactivation_failed' using errcode = 'P0001';
    end if;
  end if;
end
$j20$;

-- 11. trigger anti-sobreposição só depois da limpeza; falha se ainda houver sobreposição.
drop trigger if exists trg_employee_commission_rules_active_no_overlap on public.employee_commission_rules;
create trigger trg_employee_commission_rules_active_no_overlap
  before insert or update on public.employee_commission_rules
  for each row execute function public.trg_employee_commission_rules_active_no_overlap();

do $j20$
begin
  if public.commission_j20_active_overlap_count() <> 0 then
    raise exception 'j20_active_overlap_remains' using errcode = 'P0001';
  end if;
end
$j20$;

commit;
