-- 3.1F-J20R — integridade do originador de oportunidades de funcionário e de parceiro.
-- Aditivo e prospectivo: um constraint trigger DIFERIDO (checado no COMMIT) exige que toda
-- oportunidade inserida (ou reclassificada) como origin_kind 'employee' tenha atribuição de
-- originador (técnico/vendedor externo) e toda 'partner_merchant' tenha atribuição de parceiro.
-- Não altera nem valida linhas existentes (preflight: 0 sem atribuição). Sem UPDATE/DELETE de dados.
-- As RPCs atuais já gravam oportunidade + atribuição na mesma transação; o trigger só fecha o banco
-- contra qualquer caminho futuro que grave "sem originador".
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function public.trg_referrals_require_originator()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_kind text;
begin
  -- Estado no COMMIT: a linha pode ter sido removida ou reclassificada na mesma transação.
  select r.origin_kind into v_kind from public.referrals r where r.id = new.id;
  if not found then
    return null;
  end if;
  if v_kind = 'employee' then
    if not exists (
      select 1
        from public.sales_opportunity_attributions a
        join public.employees e on e.id = a.employee_id
       where a.opportunity_id = new.id
         and a.attribution_role in ('technician_originator', 'external_sales_originator')
    ) then
      raise exception 'employee_opportunity_without_originator' using errcode = '23514';
    end if;
  elsif v_kind = 'partner_merchant' then
    if not exists (
      select 1 from public.partner_merchant_attributions a where a.opportunity_id = new.id
    ) then
      raise exception 'partner_opportunity_without_originator' using errcode = '23514';
    end if;
  end if;
  return null;
end;
$$;

revoke all on function public.trg_referrals_require_originator() from public, anon, authenticated, service_role;

drop trigger if exists trg_referrals_require_originator on public.referrals;
create constraint trigger trg_referrals_require_originator
  after insert or update of origin_kind on public.referrals
  deferrable initially deferred
  for each row
  when (new.origin_kind in ('employee', 'partner_merchant'))
  execute function public.trg_referrals_require_originator();

commit;
