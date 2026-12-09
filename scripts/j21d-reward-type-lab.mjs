/**
 * Laboratório local da correção de tipo para PIX.
 * Escuta só em 127.0.0.1. Não usa o banco de produção e não executa a função real.
 */
import { mkdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repo = fileURLToPath(new URL("..", import.meta.url))
const pgRoot = join(process.env.LOCALAPPDATA || "", "igt-pg-collections-lab")
const dataDir = join(process.env.LOCALAPPDATA || "", "igt-pg-j21d-type-lab", "data")
const HOST = "127.0.0.1"
const PORT = 55438
const USER = "postgres"
const PASSWORD = "igt_local_only_not_prod"
const DATABASE = "igt_j21d_reward_type"
const PLAN = "2256aa0b-02c5-4ce2-bb31-e0ed55864975"
const REF = "ec9e4161-0e4e-473a-abac-daca35f0bf4a"
const ADMIN = "11111111-1111-4111-8111-111111111111"
const OTHER = "33333333-3333-4333-8333-333333333333"
const INACTIVE = "44444444-4444-4444-8444-444444444444"
const INDICATOR = "22222222-2222-4222-8222-222222222222"
const CONFIRM = "CORRIGIR TIPO PIX"
const RULE = `plan:${PLAN}`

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
  create type public.reward_type as enum ('pix', 'desconto_fatura');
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
    id uuid primary key,
    origin_kind text,
    erp_lead_source text,
    indicator_profile_id uuid,
    reward_eligible boolean,
    plan_id uuid,
    reward_amount numeric(10,2),
    reward_rule_version text,
    reward_type public.reward_type,
    origin_group text,
    acquisition_kind text,
    brbyte_id_interessado text,
    brbyte_client_pk text,
    brbyte_contract_pk text
  );
  create table public.rewards (id uuid primary key default gen_random_uuid(), referral_id uuid);
  create table public.wallet_transactions (id uuid primary key default gen_random_uuid(), reward_id uuid);
  create table public.payments (id uuid primary key default gen_random_uuid(), referral_id uuid);
  create table public.employee_commission_entitlements (id uuid primary key default gen_random_uuid(), opportunity_id uuid);
  create table public.partner_commission_entitlements (id uuid primary key default gen_random_uuid(), opportunity_id uuid);
`)
await client.query(readFileSync(join(repo, "supabase/patch-reward-type-pix-3-1f-j21d.sql"), "utf8"))
await client.query(
  `insert into public.profiles(id, role, is_active) values ($1, 'admin_master', true), ($2, 'indicador', true), ($3, 'indicador', true), ($4, 'admin_master', false)`,
  [ADMIN, INDICATOR, OTHER, INACTIVE]
)
await client.query(`insert into public.plans(id, reward_amount) values ($1, 119.90)`, [PLAN])

const base = {
  id: REF,
  origin_kind: "legacy",
  origin_group: "referral",
  acquisition_kind: "indicator",
  erp_lead_source: "Indique e Ganhe",
  indicator_profile_id: INDICATOR,
  reward_eligible: true,
  plan_id: PLAN,
  reward_amount: 119.9,
  reward_rule_version: RULE,
  reward_type: "desconto_fatura",
  brbyte_id_interessado: "202",
  brbyte_client_pk: "9350",
  brbyte_contract_pk: "9543",
}

async function asUser(userId, referralId, confirmation) {
  const result = await client.query(
    `with auth as (select set_config('request.jwt.claim.sub', $1, true))
     select public.repair_referral_reward_type_pix($2::uuid, $3) r from auth`,
    [userId ?? "", referralId, confirmation]
  )
  return result.rows[0].r
}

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

async function insertReferral(overrides = {}) {
  const fields = { ...base, ...overrides }
  const columns = Object.keys(fields)
  const values = Object.values(fields)
  const params = values.map((_, index) => `$${index + 1}`).join(", ")
  await client.query(`insert into public.referrals (${columns.join(", ")}) values (${params})`, values)
}

const applied = await rolled(async () => {
  await insertReferral()
  const first = await asUser(ADMIN, REF, CONFIRM)
  const row = await client.query("select reward_type::text as reward_type, reward_amount, reward_rule_version from public.referrals where id = $1", [REF])
  const audits = await client.query("select count(*)::int n from public.referral_reward_type_corrections")
  const rewards = await client.query("select count(*)::int n from public.rewards")
  return { first, row: row.rows[0], audits: audits.rows[0].n, rewards: rewards.rows[0].n }
})
record(
  "apply_changes_only_reward_type",
  applied.first.code === "applied" &&
    applied.row.reward_type === "pix" &&
    Number(applied.row.reward_amount) === 119.9 &&
    applied.row.reward_rule_version === RULE &&
    applied.audits === 1 &&
    applied.rewards === 0
)

const repeated = await rolled(async () => {
  await insertReferral()
  const first = await asUser(ADMIN, REF, CONFIRM)
  const second = await asUser(ADMIN, REF, CONFIRM)
  const audits = await client.query("select count(*)::int n, max(to_reward_type) as to_type from public.referral_reward_type_corrections")
  return { first, second, audits: audits.rows[0] }
})
record(
  "repeat_is_idempotent_without_second_audit",
  repeated.first.code === "applied" &&
    repeated.second.code === "already_applied" &&
    repeated.second.applied === false &&
    repeated.audits.n === 1 &&
    repeated.audits.to_type === "pix"
)

record("rejects_wrong_confirmation", (await asUser(ADMIN, REF, "NAO")).code === "confirmation_required")
record("rejects_other_referral", (await asUser(ADMIN, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", CONFIRM)).code === "scope_rejected")
record("rejects_user_without_permission", (await asUser(OTHER, REF, CONFIRM)).code === "forbidden")
record("rejects_inactive_admin", (await asUser(INACTIVE, REF, CONFIRM)).code === "forbidden")
record("rejects_missing_user", (await asUser(null, REF, CONFIRM)).code === "forbidden")

const wrongClient = await rolled(async () => {
  await insertReferral({ brbyte_client_pk: "1" })
  return asUser(ADMIN, REF, CONFIRM)
})
record("rejects_wrong_scope", wrongClient.code === "scope_rejected")

const occupied = await rolled(async () => {
  await insertReferral()
  await client.query("insert into public.rewards(referral_id) values ($1)", [REF])
  const response = await asUser(ADMIN, REF, CONFIRM)
  const row = await client.query("select reward_type::text as reward_type from public.referrals where id = $1", [REF])
  return { response, rewardType: row.rows[0].reward_type }
})
record("rejects_existing_reward", occupied.response.code === "financial_already_present" && occupied.rewardType === "desconto_fatura")

const payment = await rolled(async () => {
  await insertReferral()
  await client.query("insert into public.payments(referral_id) values ($1)", [REF])
  return asUser(ADMIN, REF, CONFIRM)
})
record("rejects_existing_payment", payment.code === "financial_already_present")

const entitlement = await rolled(async () => {
  await insertReferral()
  await client.query("insert into public.employee_commission_entitlements(opportunity_id) values ($1)", [REF])
  return asUser(ADMIN, REF, CONFIRM)
})
record("rejects_existing_entitlement", entitlement.code === "financial_already_present")

await insertReferral()
const sessionA = new Client({ host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE })
const sessionB = new Client({ host: HOST, port: PORT, user: USER, password: PASSWORD, database: DATABASE })
await sessionA.connect()
await sessionB.connect()
await sessionA.query("begin")
await sessionA.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ADMIN])
const firstConcurrent = (await sessionA.query(`select public.repair_referral_reward_type_pix($1::uuid, $2) r`, [REF, CONFIRM])).rows[0].r
await sessionB.query("begin")
await sessionB.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ADMIN])
const secondConcurrentPromise = sessionB.query(`select public.repair_referral_reward_type_pix($1::uuid, $2) r`, [REF, CONFIRM])
let waiting = false
for (let attempt = 0; attempt < 50; attempt += 1) {
  const locks = await client.query(`
    select count(*)::int n
    from pg_stat_activity
    where datname = current_database()
      and wait_event_type = 'Lock'
      and query ilike '%repair_referral_reward_type_pix%'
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
const auditCount = await client.query("select count(*)::int n from public.referral_reward_type_corrections where referral_id = $1", [REF])
const rewardCount = await client.query("select count(*)::int n from public.rewards")
record(
  "concurrent_correction_waits_and_does_not_duplicate",
  waiting && firstConcurrent.code === "applied" && secondConcurrent.code === "already_applied" && auditCount.rows[0].n === 1 && rewardCount.rows[0].n === 0,
  `waiting=${waiting}`
)
await sessionA.end()
await sessionB.end()

await client.query("delete from public.referral_reward_type_corrections")
await client.query("delete from public.referrals")
await client.query("delete from public.rewards")
await client.query("delete from public.payments")
await client.query("delete from public.employee_commission_entitlements")
const leftover = await client.query(`
  select
    (select count(*) from public.referrals) referrals,
    (select count(*) from public.rewards) rewards,
    (select count(*) from public.payments) payments,
    (select count(*) from public.referral_reward_type_corrections) audits
`)
record(
  "lab_ends_without_rows",
  Number(leftover.rows[0].referrals) === 0 &&
    Number(leftover.rows[0].rewards) === 0 &&
    Number(leftover.rows[0].payments) === 0 &&
    Number(leftover.rows[0].audits) === 0
)

await shutdown()
const failed = results.filter((item) => !item.pass)
process.stdout.write(`POSTGRES_LAB ${results.length - failed.length}/${results.length}\n`)
process.exit(failed.length === 0 ? 0 : 1)
