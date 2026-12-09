-- 3.1F-J21D: correção exclusiva do tipo de recompensa para PIX.
-- Preparado para aplicação posterior. Esta entrega não executa a função.
-- Altera somente reward_type desta indicação. Não cria reward, carteira ou pagamento.
-- Não lê chave PIX e não grava fora desta indicação.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.referral_reward_type_corrections (
  id uuid primary key default gen_random_uuid(),
  referral_id uuid not null references public.referrals(id),
  from_reward_type text not null,
  to_reward_type text not null,
  actor_user_id uuid not null,
  result text not null,
  created_at timestamptz not null default now(),
  constraint referral_reward_type_corrections_from_check
    check (from_reward_type = 'desconto_fatura'),
  constraint referral_reward_type_corrections_to_check
    check (to_reward_type = 'pix'),
  constraint referral_reward_type_corrections_result_check
    check (result in ('applied'))
);

create unique index if not exists referral_reward_type_corrections_one_applied_idx
  on public.referral_reward_type_corrections (referral_id)
  where result = 'applied';

alter table public.referral_reward_type_corrections enable row level security;
revoke all on table public.referral_reward_type_corrections from public, anon, authenticated;

create or replace function public.repair_referral_reward_type_pix(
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
  v_payments_before integer;
  v_employee_before integer;
  v_partner_before integer;
  v_rewards_after integer;
  v_wallet_after integer;
  v_payments_after integer;
  v_employee_after integer;
  v_partner_after integer;
  v_rule text := 'plan:2256aa0b-02c5-4ce2-bb31-e0ed55864975';
begin
  perform set_config('lock_timeout', '5s', true);
  perform set_config('statement_timeout', '30s', true);

  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  select p.role into v_role
  from public.profiles p
  where p.id = v_uid and coalesce(p.is_active, true);
  if v_role is distinct from 'admin_master' then
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  if p_confirmation is distinct from 'CORRIGIR TIPO PIX' then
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
     or v_ref.reward_amount is distinct from 119.90
     or v_ref.reward_rule_version is distinct from v_rule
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
  select count(*) into v_payments_before
  from public.payments p
  where p.referral_id = p_referral_id;
  select count(*) into v_employee_before
  from public.employee_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  select count(*) into v_partner_before
  from public.partner_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  if v_rewards_before <> 0
     or v_wallet_before <> 0
     or v_payments_before <> 0
     or v_employee_before <> 0
     or v_partner_before <> 0 then
    return jsonb_build_object('ok', false, 'code', 'financial_already_present',
      'rewards', v_rewards_before, 'wallet', v_wallet_before, 'payments', v_payments_before,
      'employeeEntitlements', v_employee_before, 'partnerEntitlements', v_partner_before);
  end if;

  if v_ref.reward_type::text = 'pix' then
    return jsonb_build_object('ok', true, 'applied', false, 'code', 'already_applied',
      'rewardType', 'pix',
      'rewards', v_rewards_before, 'wallet', v_wallet_before, 'payments', v_payments_before,
      'entitlements', v_employee_before + v_partner_before);
  end if;
  if v_ref.reward_type::text is distinct from 'desconto_fatura' then
    return jsonb_build_object('ok', false, 'code', 'scope_rejected');
  end if;

  update public.referrals
  set reward_type = 'pix'::public.reward_type
  where id = p_referral_id
    and reward_type::text = 'desconto_fatura';

  if not found then
    return jsonb_build_object('ok', false, 'code', 'concurrent_change');
  end if;

  insert into public.referral_reward_type_corrections (
    referral_id, from_reward_type, to_reward_type, actor_user_id, result
  ) values (
    p_referral_id, 'desconto_fatura', 'pix', v_uid, 'applied'
  );

  select count(*) into v_rewards_after from public.rewards r where r.referral_id = p_referral_id;
  select count(*) into v_wallet_after
  from public.wallet_transactions w
  where w.reward_id in (select r.id from public.rewards r where r.referral_id = p_referral_id);
  select count(*) into v_payments_after
  from public.payments p
  where p.referral_id = p_referral_id;
  select count(*) into v_employee_after
  from public.employee_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  select count(*) into v_partner_after
  from public.partner_commission_entitlements e
  where e.opportunity_id = p_referral_id;
  if v_rewards_after <> v_rewards_before
     or v_wallet_after <> v_wallet_before
     or v_payments_after <> v_payments_before
     or v_employee_after <> v_employee_before
     or v_partner_after <> v_partner_before then
    raise exception 'financial_count_changed' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'ok', true, 'applied', true, 'code', 'applied',
    'rewardType', 'pix',
    'rewardsBefore', v_rewards_before, 'rewardsAfter', v_rewards_after,
    'walletBefore', v_wallet_before, 'walletAfter', v_wallet_after,
    'paymentsBefore', v_payments_before, 'paymentsAfter', v_payments_after,
    'entitlementsBefore', v_employee_before + v_partner_before,
    'entitlementsAfter', v_employee_after + v_partner_after
  );
end;
$$;

revoke all on function public.repair_referral_reward_type_pix(uuid, text) from public, anon;
grant execute on function public.repair_referral_reward_type_pix(uuid, text) to authenticated;

commit;
