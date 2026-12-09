-- 3.1F-J21D: snapshot da regra no cadastro e correção exclusiva de uma indicação.
-- Preparado para aplicação posterior. Esta entrega não executa a função.
-- Não cria reward, carteira ou entitlement. Não altera outras indicações.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.referrals
  add column if not exists reward_rule_version text;

alter table public.referrals
  drop constraint if exists referrals_reward_rule_version_check;
alter table public.referrals
  add constraint referrals_reward_rule_version_check
  check (reward_rule_version is null or reward_rule_version ~ '^plan:[0-9a-f-]{36}$');

create or replace function public.trg_referrals_snapshot_reward_rule()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_amount numeric(10,2);
  v_group text;
  v_kind text;
begin
  if TG_OP <> 'INSERT' then
    return NEW;
  end if;

  -- Canal definido pela função canônica. Não lê acquisition_kind gravado por outro trigger.
  select c.origin_group, c.acquisition_kind
    into v_group, v_kind
  from public.referral_channel_classification(
    NEW.origin_kind,
    NEW.source,
    NEW.erp_lead_source,
    NEW.indicator_profile_id,
    NEW.partner_referral_idempotency_key,
    NEW.employee_opportunity_idempotency_key,
    NEW.utm_campaign,
    null
  ) c;

  if v_group is distinct from 'referral'
     or v_kind is distinct from 'indicator'
     or NEW.reward_eligible is not true
     or NEW.indicator_profile_id is null
     or NEW.plan_id is null
     or coalesce(NEW.source, '') in (
       'public_pre_registration',
       'neutral_network_pre_registration',
       'employee_sales_opportunity',
       'partner_merchant_referral'
     )
     or coalesce(NEW.erp_lead_source, '') in (
       'Pré-cadastro Web',
       'Pré-cadastro Rede Neutra',
       'Comércio Parceiro'
     ) then
    NEW.reward_amount := null;
    NEW.reward_rule_version := null;
    return NEW;
  end if;

  -- O valor enviado no insert não é a regra. Sem regra válida, o valor fica nulo.
  select p.reward_amount into v_amount
  from public.plans p
  where p.id = NEW.plan_id
    and p.reward_amount > 0;
  if v_amount is null then
    NEW.reward_amount := null;
    NEW.reward_rule_version := null;
    return NEW;
  end if;
  NEW.reward_amount := v_amount;
  NEW.reward_rule_version := 'plan:' || NEW.plan_id::text;
  return NEW;
end;
$$;

revoke all on function public.trg_referrals_snapshot_reward_rule() from public, anon, authenticated;

drop trigger if exists referrals_snapshot_reward_rule on public.referrals;
create trigger referrals_snapshot_reward_rule
  before insert on public.referrals
  for each row
  execute function public.trg_referrals_snapshot_reward_rule();

create table if not exists public.referral_reward_amount_snapshots (
  id uuid primary key default gen_random_uuid(),
  referral_id uuid not null references public.referrals(id),
  plan_id uuid not null,
  reward_amount numeric(10,2) not null,
  reward_rule_version text not null,
  actor_user_id uuid not null,
  result text not null,
  created_at timestamptz not null default now(),
  constraint referral_reward_amount_snapshots_result_check check (result in ('applied'))
);

create unique index if not exists referral_reward_amount_snapshots_one_applied_idx
  on public.referral_reward_amount_snapshots (referral_id)
  where result = 'applied';

alter table public.referral_reward_amount_snapshots enable row level security;
revoke all on table public.referral_reward_amount_snapshots from public, anon, authenticated;

create or replace function public.repair_referral_reward_amount_snapshot(
  p_referral_id uuid,
  p_confirmation text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_role public.user_role;
  v_ref public.referrals%rowtype;
  v_plan_amount numeric(10,2);
  v_indicator_active boolean;
  v_rewards_before integer;
  v_wallet_before integer;
  v_employee_before integer;
  v_partner_before integer;
  v_rewards_after integer;
  v_wallet_after integer;
  v_employee_after integer;
  v_partner_after integer;
  v_rule text := 'plan:2256aa0b-02c5-4ce2-bb31-e0ed55864975';
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  select p.role into v_role
  from public.profiles p
  where p.id = v_uid and coalesce(p.is_active, true);
  if v_role is distinct from 'admin_master' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_confirmation is distinct from 'GRAVAR SNAPSHOT 119.90' then
    return jsonb_build_object('ok', false, 'code', 'confirmation_required');
  end if;
  if p_referral_id is distinct from 'ec9e4161-0e4e-473a-abac-daca35f0bf4a'::uuid then
    return jsonb_build_object('ok', false, 'code', 'scope_rejected');
  end if;

  select * into v_ref from public.referrals where id = p_referral_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'referral_not_found');
  end if;
  if v_ref.origin_kind is distinct from 'legacy'
     or v_ref.origin_group is distinct from 'referral'
     or v_ref.acquisition_kind is distinct from 'indicator'
     or v_ref.erp_lead_source is distinct from 'Indique e Ganhe'
     or v_ref.reward_eligible is distinct from true
     or v_ref.indicator_profile_id is null
     or v_ref.plan_id is distinct from '2256aa0b-02c5-4ce2-bb31-e0ed55864975'::uuid
     or v_ref.reward_type::text is distinct from 'desconto_fatura'
     or v_ref.brbyte_id_interessado is distinct from '202'
     or v_ref.brbyte_client_pk is distinct from '9350'
     or v_ref.brbyte_contract_pk is distinct from '9543' then
    return jsonb_build_object('ok', false, 'code', 'scope_rejected');
  end if;

  select p.is_active into v_indicator_active
  from public.profiles p
  where p.id = v_ref.indicator_profile_id;
  if v_indicator_active is distinct from true then
    return jsonb_build_object('ok', false, 'code', 'indicator_rejected');
  end if;

  select pl.reward_amount into v_plan_amount
  from public.plans pl
  where pl.id = v_ref.plan_id;
  if v_plan_amount is distinct from 119.90 then
    return jsonb_build_object('ok', false, 'code', 'rule_rejected');
  end if;

  select count(*) into v_rewards_before from public.rewards r where r.referral_id = p_referral_id;
  select count(*) into v_wallet_before
  from public.wallet_transactions w
  where w.reward_id in (select r.id from public.rewards r where r.referral_id = p_referral_id);
  select count(*) into v_employee_before
  from public.employee_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  select count(*) into v_partner_before
  from public.partner_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  if v_rewards_before <> 0 or v_wallet_before <> 0 or v_employee_before <> 0 or v_partner_before <> 0 then
    return jsonb_build_object('ok', false, 'code', 'financial_already_present',
      'rewards', v_rewards_before, 'wallet', v_wallet_before,
      'employeeEntitlements', v_employee_before, 'partnerEntitlements', v_partner_before);
  end if;

  if v_ref.reward_amount = 119.90 and v_ref.reward_rule_version = v_rule then
    return jsonb_build_object('ok', true, 'applied', false, 'code', 'already_applied',
      'rewards', v_rewards_before, 'wallet', v_wallet_before,
      'employeeEntitlements', v_employee_before, 'partnerEntitlements', v_partner_before);
  end if;
  if v_ref.reward_amount is not null then
    return jsonb_build_object('ok', false, 'code', 'amount_already_set');
  end if;

  update public.referrals
  set reward_amount = 119.90,
      reward_rule_version = v_rule
  where id = p_referral_id
    and reward_amount is null;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'concurrent_change');
  end if;

  insert into public.referral_reward_amount_snapshots (
    referral_id, plan_id, reward_amount, reward_rule_version, actor_user_id, result
  ) values (
    p_referral_id, v_ref.plan_id, 119.90, v_rule, v_uid, 'applied'
  );

  select count(*) into v_rewards_after from public.rewards r where r.referral_id = p_referral_id;
  select count(*) into v_wallet_after
  from public.wallet_transactions w
  where w.reward_id in (select r.id from public.rewards r where r.referral_id = p_referral_id);
  select count(*) into v_employee_after
  from public.employee_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  select count(*) into v_partner_after
  from public.partner_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  if v_rewards_after <> v_rewards_before
     or v_wallet_after <> v_wallet_before
     or v_employee_after <> v_employee_before
     or v_partner_after <> v_partner_before then
    raise exception 'financial_count_changed' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'ok', true, 'applied', true, 'code', 'applied',
    'amount', 119.90, 'ruleVersion', v_rule,
    'rewardsBefore', v_rewards_before, 'rewardsAfter', v_rewards_after,
    'walletBefore', v_wallet_before, 'walletAfter', v_wallet_after,
    'entitlementsBefore', v_employee_before + v_partner_before,
    'entitlementsAfter', v_employee_after + v_partner_after
  );
end;
$$;

revoke all on function public.repair_referral_reward_amount_snapshot(uuid, text) from public, anon;
grant execute on function public.repair_referral_reward_amount_snapshot(uuid, text) to authenticated;

commit;
