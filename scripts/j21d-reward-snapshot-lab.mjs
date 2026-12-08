/**
 * Laboratório PostgreSQL local e transacional da J21D.
 * Escuta só em 127.0.0.1. Não usa o banco de produção.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repo = fileURLToPath(new URL("..", import.meta.url))
const pgRoot = join(process.env.LOCALAPPDATA || "", "igt-pg-collections-lab")
const dataDir = join(process.env.LOCALAPPDATA || "", "igt-pg-j21d-lab", "data")
const HOST = "127.0.0.1"
const PORT = 55436
const USER = "postgres"
const PASSWORD = "igt_local_only_not_prod"
const DATABASE = "igt_j21d_snapshot"
const PLAN = "2256aa0b-02c5-4ce2-bb31-e0ed55864975"
const REF = "ec9e4161-0e4e-473a-abac-daca35f0bf4a"
const ADMIN = "11111111-1111-4111-8111-111111111111"
const INDICATOR = "22222222-2222-4222-8222-222222222222"
const CONFIRM = "GRAVAR SNAPSHOT 119.90"

const results = []
const record = (name, pass, detail = "") => {
  results.push({ name, pass, detail })
  process.stdout.write(`${pass ? "PASS" : "FAIL"} ${name}${detail ? " " + detail : ""}\n`)
}

rmSync(dataDir, { recursive: true, force: true })
mkdirSync(dataDir, { recursive: true })

const EmbeddedPostgres = (await import(pathToFileURL(join(pgRoot, "node_modules/embedded-postgres/dist/index.js")).href)).default
const pgMod = await import(pathToFileURL(join(pgRoot, "node_modules/pg/lib/index.js")).href)
const Client = pgMod.default?.Client ?? pgMod.Client

const cluster = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: USER,
  password: PASSWORD,
  port: PORT,
  persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
  onLog: () => undefined,
  onError: (message) => process.stderr.write(`[pg:err] ${String(message)}\n`),
})

await cluster.initialise()
await cluster.start()
const admin = cluster.getPgClient("postgres", HOST)
await admin.connect()
const listen = await admin.query("show listen_addresses")
if (!String(listen.rows[0].listen_addresses).includes("127.0.0.1") && listen.rows[0].listen_addresses !== "localhost") {
  throw new Error("Postgres do laboratório não está restrito ao localhost")
}
await cluster.createDatabase(DATABASE)
await admin.end()

const client = new Client({ host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE })
await client.connect()
const shutdown = async () => {
  await client.end().catch(() => undefined)
  await Promise.race([cluster.stop(), new Promise((resolve) => setTimeout(resolve, 8000))])
}
process.on("uncaughtException", (error) => {
  process.stderr.write(`${error.stack ?? error.message}\n`)
  shutdown().finally(() => process.exit(1))
})
await client.query("set client_encoding to 'UTF8'")
const server = await client.query("select inet_server_addr()::text as addr")
if (!String(server.rows[0].addr).startsWith("127.0.0.1")) throw new Error("destino não local")

const channelFile = readFileSync(join(repo, "supabase/patch-channel-separation-3-1f-j19.sql"), "utf8")
const channelStart = channelFile.indexOf("create or replace function public.referral_channel_classification")
const channelEnd = channelFile.indexOf("revoke all on function public.referral_channel_classification")
if (channelStart < 0 || channelEnd < channelStart) throw new Error("função canônica de classificação não encontrada")

await client.query("create extension if not exists pgcrypto")
await client.query("do $$ begin create role anon nologin; exception when duplicate_object then null; end $$")
await client.query("do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$")
await client.query(`
  create schema if not exists auth;
  create or replace function auth.uid() returns uuid
  language sql stable as $fn$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $fn$;
  create type public.user_role as enum ('admin_master', 'indicador');
  create table public.profiles (
    id uuid primary key,
    role public.user_role not null,
    is_active boolean not null default true
  );
  create table public.plans (
    id uuid primary key,
    reward_amount numeric(10,2) not null
  );
  create table public.referrals (
    id uuid primary key default gen_random_uuid(),
    origin_kind text,
    source text,
    erp_lead_source text,
    indicator_profile_id uuid,
    partner_referral_idempotency_key text,
    employee_opportunity_idempotency_key text,
    utm_campaign text,
    reward_eligible boolean,
    plan_id uuid,
    reward_amount numeric(10,2),
    reward_type text,
    origin_group text,
    acquisition_kind text,
    brbyte_id_interessado text,
    brbyte_client_pk text,
    brbyte_contract_pk text
  );
  create table public.rewards (
    id uuid primary key default gen_random_uuid(),
    referral_id uuid
  );
  create table public.wallet_transactions (
    id uuid primary key default gen_random_uuid(),
    reward_id uuid
  );
  create table public.employee_commission_entitlements (
    id uuid primary key default gen_random_uuid(),
    opportunity_id uuid
  );
  create table public.partner_commission_entitlements (
    id uuid primary key default gen_random_uuid(),
    opportunity_id uuid
  );
`)
await client.query(channelFile.slice(channelStart, channelEnd))
await client.query(readFileSync(join(repo, "supabase/patch-reward-amount-snapshot-3-1f-j21d.sql"), "utf8"))
await client.query(`
  create or replace function public.trg_referrals_channel_guard()
  returns trigger language plpgsql security definer set search_path = public as $fn$
  declare
    v_group text;
    v_kind text;
  begin
    if TG_OP = 'INSERT' then
      select c.origin_group, c.acquisition_kind into v_group, v_kind
      from public.referral_channel_classification(
        NEW.origin_kind, NEW.source, NEW.erp_lead_source, NEW.indicator_profile_id,
        NEW.partner_referral_idempotency_key, NEW.employee_opportunity_idempotency_key,
        NEW.utm_campaign, null
      ) c;
      NEW.origin_group := v_group;
      NEW.acquisition_kind := v_kind;
      if NEW.origin_group = 'direct' then
        NEW.reward_eligible := false;
      end if;
    end if;
    return NEW;
  end;
  $fn$;
  create trigger trg_referrals_channel_guard
    before insert or update on public.referrals
    for each row execute function public.trg_referrals_channel_guard();
`)

await client.query(`insert into public.profiles(id, role, is_active) values ($1, 'admin_master', true), ($2, 'indicador', true)`, [ADMIN, INDICATOR])
await client.query(`insert into public.plans(id, reward_amount) values ($1, 119.90), ('33333333-3333-4333-8333-333333333333', 0)`, [PLAN])

const triggers = await client.query(`
  select tgname
  from pg_trigger
  where tgrelid = 'public.referrals'::regclass
    and not tgisinternal
    and (tgtype & 4) = 4
    and (tgtype & 2) = 2
  order by tgname
`)
const names = triggers.rows.map((row) => row.tgname)
process.stdout.write(`TRIGGER_ORDER ${names.join(" -> ")}\n`)
record("trigger_order_snapshot_before_channel_guard", names[0] === "referrals_snapshot_reward_rule" && names[1] === "trg_referrals_channel_guard", names.join(","))

async function rolled(fn) {
  await client.query("begin")
  try {
    const value = await fn()
    await client.query("rollback")
    return value
  } catch (error) {
    await client.query("rollback")
    throw error
  }
}

async function insertReferral(fields) {
  const columns = Object.keys(fields)
  const values = Object.values(fields)
  const params = values.map((_, index) => `$${index + 1}`).join(", ")
  const inserted = await client.query(
    `insert into public.referrals (${columns.join(", ")}) values (${params}) returning reward_amount, reward_rule_version, origin_group, acquisition_kind`,
    values
  )
  return inserted.rows[0]
}

const baseIndicator = {
  origin_kind: "legacy",
  erp_lead_source: "Indique e Ganhe",
  indicator_profile_id: INDICATOR,
  reward_eligible: true,
  plan_id: PLAN,
  reward_amount: 100,
  reward_type: "desconto_fatura",
}

const legacy = await rolled(() => insertReferral(baseIndicator))
record("legacy_indicator_channel_snapshots_plan_not_invoice", Number(legacy.reward_amount) === 119.9 && legacy.reward_rule_version === `plan:${PLAN}` && legacy.origin_group === "referral" && legacy.acquisition_kind === "indicator", String(legacy.reward_amount))

const withoutGuard = await rolled(async () => {
  await client.query("alter table public.referrals disable trigger trg_referrals_channel_guard")
  return insertReferral(baseIndicator)
})
record("snapshot_ignores_trigger_order", Number(withoutGuard.reward_amount) === 119.9 && withoutGuard.acquisition_kind == null)

const assisted = await rolled(() => insertReferral({
  origin_kind: "assisted_indicator",
  source: "commercial_assisted_referral",
  erp_lead_source: "Indique e Ganhe",
  indicator_profile_id: INDICATOR,
  reward_eligible: true,
  plan_id: PLAN,
  reward_amount: null,
  reward_type: "desconto_fatura",
}))
record("assisted_indicator_channel_snapshots_plan", Number(assisted.reward_amount) === 119.9 && assisted.acquisition_kind === "indicator")

const direct = await rolled(() => insertReferral({
  origin_kind: "web_preregistration",
  source: "public_pre_registration",
  erp_lead_source: "Pré-cadastro Web",
  reward_eligible: true,
  plan_id: PLAN,
  reward_amount: 100,
  reward_type: "desconto_fatura",
}))
record("direct_channel_stays_without_reward", direct.reward_amount == null && direct.acquisition_kind === "direct_preregistration")

const employee = await rolled(() => insertReferral({
  origin_kind: "employee",
  employee_opportunity_idempotency_key: "employee-key",
  reward_eligible: true,
  plan_id: PLAN,
  reward_amount: 100,
  reward_type: "desconto_fatura",
}))
record("employee_channel_stays_without_reward", employee.reward_amount == null && employee.acquisition_kind !== "indicator")

const partner = await rolled(() => insertReferral({
  origin_kind: "partner_merchant",
  partner_referral_idempotency_key: "partner-key",
  reward_eligible: true,
  plan_id: PLAN,
  reward_amount: 100,
  reward_type: "desconto_fatura",
}))
record("partner_channel_stays_without_reward", partner.reward_amount == null && partner.acquisition_kind === "partner_merchant")

const missingRule = await rolled(() => insertReferral({
  ...baseIndicator,
  plan_id: "33333333-3333-4333-8333-333333333333",
  reward_amount: 100,
}))
record("indicator_without_valid_rule_stays_null", missingRule.reward_amount == null && missingRule.acquisition_kind === "indicator")

async function asAdmin(referralId, confirmation) {
  const result = await client.query(
    `with auth as (select set_config('request.jwt.claim.sub', $1, true))
     select public.repair_referral_reward_amount_snapshot($2::uuid, $3) r from auth`,
    [ADMIN, referralId, confirmation]
  )
  return result.rows[0].r
}

const repairRow = {
  id: REF,
  origin_kind: "indicator",
  erp_lead_source: "Indique e Ganhe",
  indicator_profile_id: INDICATOR,
  reward_eligible: true,
  plan_id: PLAN,
  reward_amount: null,
  reward_type: "desconto_fatura",
  origin_group: "referral",
  acquisition_kind: "indicator",
  brbyte_id_interessado: "202",
  brbyte_client_pk: "9350",
  brbyte_contract_pk: "9543",
}

const appliedDespiteOriginKind = await rolled(async () => {
  await client.query("alter table public.referrals disable trigger user")
  await insertReferral(repairRow)
  await client.query("alter table public.referrals enable trigger user")
  return asAdmin(REF, CONFIRM)
})
record("repair_uses_acquisition_kind_not_origin_kind", appliedDespiteOriginKind.ok === true && appliedDespiteOriginKind.applied === true && appliedDespiteOriginKind.code === "applied")

const rejectedChannel = await rolled(async () => {
  await client.query("alter table public.referrals disable trigger user")
  await insertReferral({ ...repairRow, acquisition_kind: "employee_external_sales", origin_kind: "legacy" })
  await client.query("alter table public.referrals enable trigger user")
  return asAdmin(REF, CONFIRM)
})
record("repair_rejects_other_channel", rejectedChannel.ok === false && rejectedChannel.code === "scope_rejected")

const occupied = await rolled(async () => {
  await client.query("alter table public.referrals disable trigger user")
  await insertReferral({ ...repairRow, origin_kind: "legacy", reward_amount: 50 })
  await client.query("alter table public.referrals enable trigger user")
  const response = await asAdmin(REF, CONFIRM)
  const amount = await client.query("select reward_amount from public.referrals where id = $1", [REF])
  return { response, amount: amount.rows[0].reward_amount }
})
record("repair_does_not_overwrite", occupied.response.code === "amount_already_set" && Number(occupied.amount) === 50)

const legacyRepair = await rolled(async () => {
  await client.query("alter table public.referrals disable trigger user")
  await insertReferral({ ...repairRow, origin_kind: "legacy" })
  await client.query("alter table public.referrals enable trigger user")
  const first = await asAdmin(REF, CONFIRM)
  const second = await asAdmin(REF, CONFIRM)
  const audits = await client.query("select count(*)::int n from public.referral_reward_amount_snapshots")
  const rewards = await client.query("select count(*)::int n from public.rewards")
  return { first, second, audits: audits.rows[0].n, rewards: rewards.rows[0].n }
})
record("repair_legacy_row_is_idempotent_without_financial_records", legacyRepair.first.code === "applied" && legacyRepair.second.code === "already_applied" && legacyRepair.audits === 1 && legacyRepair.rewards === 0)

record("repair_rejects_wrong_confirmation", (await asAdmin(REF, "NAO")).code === "confirmation_required")
record("repair_rejects_other_referral", (await asAdmin("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", CONFIRM)).code === "scope_rejected")

await client.query("alter table public.referrals disable trigger user")
await insertReferral({ ...repairRow, origin_kind: "legacy" })
await client.query("alter table public.referrals enable trigger user")
const sessionA = new Client({ host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE })
const sessionB = new Client({ host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE })
await sessionA.connect()
await sessionB.connect()
await sessionA.query("begin")
await sessionA.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ADMIN])
const firstConcurrent = (await sessionA.query(`select public.repair_referral_reward_amount_snapshot($1::uuid, $2) r`, [REF, CONFIRM])).rows[0].r
await sessionB.query("begin")
await sessionB.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ADMIN])
const secondConcurrentPromise = sessionB.query(`select public.repair_referral_reward_amount_snapshot($1::uuid, $2) r`, [REF, CONFIRM])
let waiting = false
for (let attempt = 0; attempt < 50; attempt += 1) {
  const locks = await client.query(`
    select count(*)::int n
    from pg_stat_activity
    where datname = current_database()
      and wait_event_type = 'Lock'
      and query ilike '%repair_referral_reward_amount_snapshot%'
  `)
  if (locks.rows[0].n > 0) {
    waiting = true
    break
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
}
await sessionA.query("commit")
const secondConcurrent = (await secondConcurrentPromise).rows[0].r
await sessionB.query("commit")
const auditCount = await client.query("select count(*)::int n from public.referral_reward_amount_snapshots where referral_id = $1", [REF])
const rewardCount = await client.query("select count(*)::int n from public.rewards")
record("concurrent_repair_waits_and_does_not_duplicate", waiting && firstConcurrent.code === "applied" && secondConcurrent.code === "already_applied" && auditCount.rows[0].n === 1 && rewardCount.rows[0].n === 0, `waiting=${waiting}`)
await sessionA.end()
await sessionB.end()

await client.query("delete from public.referral_reward_amount_snapshots")
await client.query("delete from public.referrals")
const leftover = await client.query("select (select count(*) from public.referrals) referrals, (select count(*) from public.rewards) rewards, (select count(*) from public.wallet_transactions) wallet")
record("lab_ends_without_rows", Number(leftover.rows[0].referrals) === 0 && Number(leftover.rows[0].rewards) === 0 && Number(leftover.rows[0].wallet) === 0)

await client.end()
await Promise.race([cluster.stop(), new Promise((resolve) => setTimeout(resolve, 8000))])
const failed = results.filter((item) => !item.pass)
process.stdout.write(`POSTGRES_LAB ${results.length - failed.length}/${results.length}\n`)
process.exit(failed.length === 0 ? 0 : 1)
