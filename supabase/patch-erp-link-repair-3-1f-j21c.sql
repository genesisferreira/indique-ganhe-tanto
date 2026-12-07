-- 3.1F-J21C: corrige somente o vínculo ERP já comprovado desta indicação.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.referral_erp_link_repairs (
  id uuid primary key default gen_random_uuid(),
  referral_id uuid not null references public.referrals(id),
  interest_pk text not null,
  old_client_pk text not null,
  new_client_pk text not null,
  old_contract_pk text not null,
  new_contract_pk text not null,
  old_contract_number text not null,
  new_contract_number text not null,
  reason text not null,
  actor_user_id uuid not null,
  document_hash_prefix text not null,
  result text not null,
  created_at timestamptz not null default now(),
  constraint referral_erp_link_repairs_result_check check (result in ('applied'))
);

create unique index if not exists referral_erp_link_repairs_one_applied_idx
  on public.referral_erp_link_repairs (referral_id)
  where result = 'applied';

alter table public.referral_erp_link_repairs enable row level security;
revoke all on table public.referral_erp_link_repairs from public, anon, authenticated;

create or replace function public.repair_referral_erp_link(
  p_referral_id uuid,
  p_old_client_pk text,
  p_old_contract_pk text,
  p_new_client_pk text,
  p_new_contract_pk text,
  p_old_contract_number text,
  p_new_contract_number text,
  p_reason text,
  p_confirmation text,
  p_holder_hash_prefix text,
  p_other_hash_prefix text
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
  v_digits text;
  v_prefix text;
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
  if p_confirmation is distinct from 'CORRIGIR VINCULO ERP' then
    return jsonb_build_object('ok', false, 'code', 'confirmation_required');
  end if;
  if p_referral_id is distinct from 'ec9e4161-0e4e-473a-abac-daca35f0bf4a'::uuid
     or p_old_client_pk is distinct from '9332'
     or p_old_contract_pk is distinct from '9525'
     or p_new_client_pk is distinct from '9350'
     or p_new_contract_pk is distinct from '9543'
     or p_old_contract_number is distinct from '16425'
     or p_new_contract_number is distinct from '16443'
     or length(trim(coalesce(p_reason, ''))) < 20
     or p_holder_hash_prefix !~ '^[0-9a-f]{8}$'
     or p_other_hash_prefix !~ '^[0-9a-f]{8}$'
     or p_holder_hash_prefix = p_other_hash_prefix then
    return jsonb_build_object('ok', false, 'code', 'scope_rejected');
  end if;

  select * into v_ref from public.referrals where id = p_referral_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'referral_not_found');
  end if;
  if v_ref.brbyte_id_interessado is distinct from '202' then
    return jsonb_build_object('ok', false, 'code', 'interest_mismatch');
  end if;

  v_digits := regexp_replace(coalesce(v_ref.referred_document, ''), '\D', '', 'g');
  if length(v_digits) not in (11, 14) then
    return jsonb_build_object('ok', false, 'code', 'identity_unproven');
  end if;
  v_prefix := substring(encode(extensions.digest(convert_to(v_digits, 'UTF8'), 'sha256'), 'hex') from 1 for 8);
  if v_prefix is distinct from p_holder_hash_prefix or v_prefix = p_other_hash_prefix then
    return jsonb_build_object('ok', false, 'code', 'identity_rejected');
  end if;

  if exists (
    select 1 from public.referrals other
    where other.id <> p_referral_id
      and (
        other.brbyte_client_pk = p_new_client_pk
        or other.brbyte_contract_pk = p_new_contract_pk
        or other.brbyte_id_contrato = p_new_contract_pk
      )
  ) then
    return jsonb_build_object('ok', false, 'code', 'identifier_reused');
  end if;

  if v_ref.brbyte_client_pk = p_new_client_pk and v_ref.brbyte_contract_pk = p_new_contract_pk then
    return jsonb_build_object('ok', true, 'applied', false, 'code', 'already_applied');
  end if;
  if v_ref.brbyte_client_pk is distinct from p_old_client_pk
     or v_ref.brbyte_contract_pk is distinct from p_old_contract_pk then
    return jsonb_build_object('ok', false, 'code', 'unexpected_link');
  end if;

  update public.referrals
  set brbyte_client_pk = p_new_client_pk,
      brbyte_id_cliente = p_new_client_pk,
      brbyte_contract_pk = p_new_contract_pk,
      brbyte_id_contrato = p_new_contract_pk
  where id = p_referral_id;

  insert into public.referral_erp_link_repairs (
    referral_id, interest_pk, old_client_pk, new_client_pk,
    old_contract_pk, new_contract_pk, old_contract_number, new_contract_number,
    reason, actor_user_id, document_hash_prefix, result
  ) values (
    p_referral_id, '202', p_old_client_pk, p_new_client_pk,
    p_old_contract_pk, p_new_contract_pk, p_old_contract_number, p_new_contract_number,
    left(trim(p_reason), 240), v_uid, v_prefix, 'applied'
  );

  return jsonb_build_object('ok', true, 'applied', true, 'code', 'applied');
end;
$$;

revoke all on function public.repair_referral_erp_link(uuid, text, text, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.repair_referral_erp_link(uuid, text, text, text, text, text, text, text, text, text, text) to authenticated;

commit;
