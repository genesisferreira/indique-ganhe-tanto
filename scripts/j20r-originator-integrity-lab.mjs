// 3.1F-J20R — integridade do originador (funcionário/parceiro). Postgres local descartável.
// Somente dados sintéticos. Sem produção, ERP, Sync, pagamento, PIX ou split.
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import net from "node:net"

const BLOCKED = new Set([55434, 55484, 55490])
function freePort(start) {
  return new Promise((resolve, reject) => {
    if (start > 56000) reject(new Error("no_free_port"))
    if (BLOCKED.has(start)) return resolve(freePort(start + 1))
    const server = net.createServer()
    server.once("error", () => resolve(freePort(start + 1)))
    server.listen(start, "127.0.0.1", () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

const port = await freePort(Number(process.env.IGT_PG_LAB_PORT || 55560))
process.env.IGT_PG_LAB_PORT = String(port)
if (!process.env.IGT_PG_LAB_ROOT) process.env.IGT_PG_LAB_ROOT = join(process.env.LOCALAPPDATA, "igt-pg-j20-lab")
mkdirSync(process.env.IGT_PG_LAB_ROOT, { recursive: true })
const bundledModules = process.env.IGT_PG_J2_MODULES || join(process.env.LOCALAPPDATA, "igt-pg-j2-lab", "node_modules")
const localModules = join(process.env.IGT_PG_LAB_ROOT, "node_modules")
if (!existsSync(localModules)) symlinkSync(bundledModules, localModules, "junction")

const { startJ2Lab } = await import("./j2-lab-chain.mjs")
const CHAIN = [
  "supabase/patch-employee-sales-opportunity-3-1f-j3.sql",
  "supabase/patch-employee-compensation-configuration-3-1f-j4.sql",
  "supabase/patch-employee-payroll-competence-3-1f-j5.sql",
  "supabase/patch-employee-commission-activation-3-1f-j6.sql",
  "supabase/patch-employee-fixed-commission-activation-3-1f-j7.sql",
  "supabase/patch-partner-merchant-referral-3-1f-j9.sql",
  "supabase/patch-partner-fixed-commission-reconcile-3-1f-j10.sql",
  "supabase/patch-referral-share-links-3-1f-j11.sql",
  "supabase/patch-referral-share-revoke-admin-3-1f-j11s.sql",
  "supabase/patch-public-pre-registration-commercial-offer.sql",
  "supabase/patch-referral-share-form-3-1f-j12.sql",
  "supabase/patch-brbyte-referral-sync-status.sql",
  "supabase/patch-referral-interest-dispatch-3-1f-j13b.sql",
  "supabase/patch-controllr-automation-3-1f-j15b.sql",
  "supabase/patch-controllr-automation-3-1f-j15d.sql",
  "supabase/patch-controllr-automation-3-1f-j15e.sql",
  "supabase/patch-public-pre-registration-birth-and-due-day.sql",
  "supabase/patch-referral-share-form-3-1f-j16.sql",
  "supabase/patch-controlled-deletion-3-1f-j17.sql",
  "supabase/patch-admin-master-cleanup-3-1f-j18.sql",
  "supabase/patch-period-dashboard-3-1f-j18b.sql",
  "supabase/patch-channel-separation-3-1f-j19.sql",
  "supabase/patch-deletion-channel-parity-3-1f-j19r.sql",
]
const J20 = "supabase/patch-employee-commission-readiness-3-1f-j20.sql"
const J20R = "supabase/patch-opportunity-originator-integrity-3-1f-j20r.sql"
const PRE = "supabase/preflight-opportunity-originator-integrity-3-1f-j20r.sql"
const VER = "supabase/verify-opportunity-originator-integrity-3-1f-j20r.sql"

const res = []
let ok = true
const lab = await startJ2Lab({ applyJ2: true })
const { c, conn, Client, REPO_ROOT, applyFile } = lab
const q = async (sql, p = []) => (await c.query(sql, p)).rows
const one = async (sql, p = []) => (await q(sql, p))[0]
const redact = (v) => JSON.stringify(v).replace(/[A-Za-z0-9_-]{43}/g, "[token]").slice(0, 600)
const t = async (name, fn) => {
  try {
    const v = await fn()
    res.push([name, v === true ? "PASS" : "FAIL " + redact(v)])
    if (v !== true) ok = false
  } catch (e) {
    await c.query("rollback").catch(() => {})
    res.push([name, "FAIL " + String(e.message).slice(0, 300)])
    ok = false
  }
}
const call = async (role, uid, sql, p = [], client = c) => {
  await client.query("begin")
  try {
    await client.query(`set local role ${role}`)
    if (uid) {
      await client.query(`select set_config('request.jwt.claim.sub',$1,true)`, [uid])
      await client.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({ sub: uid })])
    }
    const r = await client.query(`select ${sql} as r`, p)
    await client.query("commit")
    return { ok: true, r: r.rows[0].r }
  } catch (e) {
    await client.query("rollback").catch(() => {})
    return { ok: false, msg: e.message, code: e.code }
  }
}
const rpc = (uid, fn, payload, client = c) => call("authenticated", uid, `public.${fn}($1::jsonb)`, [JSON.stringify(payload)], client)
const pub = (fn, params, values) => call("anon", null, `public.${fn}(${params})`, values)
const cron = (opp, client = c) => call("service_role", null, "public.cron_accrue_fixed_commission($1::uuid)", [opp], client)
const id = (n) => `20212021-0000-4000-8000-${String(n).padStart(12, "0")}`
const P = { AM: id(1), AF: id(2), AC: id(3), BRUNA: id(4), OUTRA: id(5), TEC: id(6), COM: id(7), COM2: id(8), SEMV: id(9) }
let seq = 0
const key = () => `j20rlabkey${String(++seq).padStart(6, "0")}zzzz`
const clientKey = () => createHash("sha256").update(`j20-${seq}-${Math.random()}`).digest("hex")
const cpfFrom = (seed) => {
  let n = seed
  for (;;) {
    const base = String(n).padStart(9, "0").slice(-9)
    const calc = (digits, len) => { let s = 0; for (let i = 0; i < len; i++) s += Number(digits[i]) * (len + 1 - i); const r = (s * 10) % 11; return r === 10 ? 0 : r }
    const d1 = calc(base, 9)
    const value = `${base}${d1}${calc(base + d1, 10)}`
    if (!/^(\d)\1{10}$/.test(value)) return value
    n += 1
  }
}
let PLAN = null
const lead = (over = {}) => ({
  idempotencyKey: key(), planId: PLAN, name: "Lead Sintetico J20", phone: "11900002001", document: "",
  zipcode: "12345678", street: "Rua Teste", number: "100", complement: "Lab", neighborhood: "Bairro Teste",
  city: "Cidade Teste", observation: "Homologacao sintetica", consent: true, confirmRecentDuplicate: false, ...over,
})
const linkLead = (over = {}) => {
  const phone = over.phone ?? "11911120001"
  return {
    idempotencyKey: key(), planCode: "mega_500", name: "Lead Link J20", phone, document: cpfFrom(Number(phone.slice(-6))),
    zipcode: "12345678", street: "Rua Teste", number: "10", complement: "", neighborhood: "Bairro", city: "Cidade",
    observation: "", consent: true, confirmRecentDuplicate: false, birthDate: "1990-01-15", preferredInvoiceDueDay: 10, ...over, phone,
  }
}
const setInvoice = (opp, contract, invoice, payload = { invoice_deleted: false, invoice_msg: "open" }) =>
  c.query(`update public.referrals set brbyte_id_contrato=$2, brbyte_contract_pk=$2, brbyte_first_invoice_pk=$3, brbyte_first_invoice_payload=$4::jsonb where id=$1`, [opp, contract, invoice, JSON.stringify(payload)])
const entCount = async (opp) => (await one(`select count(*)::int n from public.employee_commission_entitlements where opportunity_id=$1 and reversal_of is null`, [opp])).n
const money = () => one(`select (select count(*)::int from public.rewards) rewards, (select count(*)::int from public.wallet_transactions) wallet,
  (select count(*)::int from public.employee_commission_entitlements where status='paid') paid_entitlements`)

try {
  await t("LAB_LOCAL_ONLY", () => conn.host === "127.0.0.1" && conn.port === port && !BLOCKED.has(port))
  // J15E contém uma asserção de contagem do backlog real de produção (32/14). No lab vazio ela é neutralizada
  // somente em memória; o arquivo versionado não é alterado.
  for (const file of CHAIN) {
    if (file.endsWith("j15e.sql")) {
      const sql = readFileSync(join(REPO_ROOT, file), "utf8")
      const lab15e = sql.replace("if v_legacy <> 32 or v_permanent <> 14 then", "if false then")
      if (lab15e === sql) throw new Error("j15e_assertion_not_found")
      await c.query(lab15e)
    } else await applyFile(file)
  }

  await c.query(`insert into public.profiles(id,email,role,is_active,full_name) values
    ($1,'am.j20r@example.test','admin_master',true,'Admin Master J20R'),
    ($2,'af.j20r@example.test','admin_financeiro',true,'Admin Financeiro J20R'),
    ($3,'ac.j20r@example.test','admin_consulta',true,'Admin Consulta J20R'),
    ($4,'vendedora.j20r@example.test','funcionario',true,'Vendedora Sintetica J20R'),
    ($5,'outra.j20r@example.test','funcionario',true,'Outra Vendedora J20R'),
    ($6,'tecnico.j20r@example.test','funcionario',true,'Tecnico J20R'),
    ($7,'comercial.j20r@example.test','comercial',true,'Comercial Interno J20R'),
    ($8,'comercial2.j20r@example.test','comercial',true,'Outro Comercial J20R'),
    ($9,'semvinculo.j20r@example.test','funcionario',true,'Sem Vinculo J20R')
    on conflict (id) do nothing`, Object.values(P))
  await c.query(`insert into public.plans(name,speed_label,price,reward_amount,is_active,sort_order) values ('500 Mega','500 Mbps',99.90,0,true,1)`)
  PLAN = (await one(`select id from public.plans where name='500 Mega' limit 1`)).id
  const S = Object.fromEntries((await q(`select code, id from public.sectors`)).map((r) => [r.code, r.id]))
  const hire = (await one(`select (public.comp_cfg_today() - 30)::text d`)).d
  const mkEmp = async (profile, sector) => {
    const e = (await one(`insert into public.employees(profile_id,status,hired_at) values ($1,'active', (($2::date + time '12:00') at time zone 'America/Sao_Paulo')) returning id`, [profile, hire])).id
    if (sector) await c.query(`insert into public.employee_sector_memberships(employee_id,sector_id,is_active) values ($1,$2,true)`, [e, sector])
    return e
  }
  const E = { BRUNA: await mkEmp(P.BRUNA, S.external_sales), OUTRA: await mkEmp(P.OUTRA, S.external_sales), TEC: await mkEmp(P.TEC, S.technician), SEMV: await mkEmp(P.SEMV, null) }
  const insRule = async (name, role, amt) => (await one(`insert into public.employee_commission_rules
      (rule_family_id, version, attribution_role, method, trigger_kind, fixed_amount, currency, effective_from, status, active, retroactive,
       idempotency_key, created_by, approved_by, approved_at, rule_name, change_reason)
     values (gen_random_uuid(), 1, $2, 'fixed_amount', 'first_valid_invoice_generated', $3, 'BRL', date '2026-11-13', 'active', true, false,
       $4, $5, $5, now(), $1, 'Cenario sintetico J20R')
     returning id`, [name, role, amt, key(), P.AM])).id
  const R = { TEC: await insRule("Comissão fixa — Técnico de Rua", "technician_originator", "30.00"), VE: await insRule("Comissão fixa — Vendedor Externo", "external_sales_originator", "50.00") }

  // Linha legada sintética (antes da J20R): origem employee sem atribuição. Deve permanecer intocada.
  await c.query(`select set_config('igt.employee_opportunity_rpc','on',false)`)
  const legacy = (await one(`insert into public.referrals(indicator_profile_id,referred_name,referred_phone,plan_id,origin_kind,reward_eligible,reward_type,reward_amount,source,status,pipeline_stage)
    values (null,'Legado J20R','11900003999',$1,'employee',false,null,null,'employee_sales_opportunity','pendente','novo') returning id`, [PLAN])).id
  await c.query(`select set_config('igt.employee_opportunity_rpc','',false)`)
  const legacyHash = async () => (await one(`select md5((to_jsonb(r) - 'updated_at' - 'notes')::text) h from public.referrals r where id=$1`, [legacy])).h
  const legacyHash0 = await legacyHash()

  await t("APPLY_J20", async () => { await applyFile(J20); return true })
  const pre = Object.fromEntries((await c.query(readFileSync(join(REPO_ROOT, PRE), "utf8"))).rows.map((r) => [r.metric, r.value]))
  await t("PREFLIGHT_counts", () => pre.employee_without_originator === "1" && pre.partner_without_originator === "0" && pre.trigger_present === "0" || pre)
  await t("APPLY_J20R", async () => { await applyFile(J20R); return true })
  await t("REAPPLY_J20R", async () => { await applyFile(J20R); return true })
  for (const r of (await c.query(readFileSync(join(REPO_ROOT, VER), "utf8"))).rows) {
    // Prospectivo: a linha legada sintética continua sem atribuição (não é validada nem alterada).
    if (r.check_name === "employee_without_originator_zero") await t("VERIFY_legacy_row_untouched_forward_only", () => r.ok === false)
    else await t(`VERIFY_${r.check_name}`, () => r.ok === true)
  }
  await t("LEGACY_ROW_UNCHANGED", async () => (await legacyHash()) === legacyHash0)
  await t("LEGACY_ROW_OTHER_UPDATE_ALLOWED", async () => { await c.query(`update public.referrals set notes='nota interna' where id=$1`, [legacy]); return (await legacyHash()) === legacyHash0 })
  const money0 = await money()
  const refCount = async () => (await one(`select count(*)::int n from public.referrals`)).n

  // 1. Conta da vendedora → originador obrigatório, resolvido pela sessão.
  const sub1Payload = lead({ phone: "11900003001", name: "Lead Vendedora", attributionRole: "external_sales_originator" })
  const sub1 = await rpc(P.BRUNA, "submit_employee_sales_opportunity", sub1Payload)
  const opp1 = sub1.r?.opportunityId
  const attr = async (opp) => one(`select r.origin_kind, r.origin_group, r.acquisition_kind, r.reward_eligible, r.indicator_profile_id, r.created_by_profile_id, a.employee_id, a.attribution_role, a.attributed_by
    from public.referrals r left join public.sales_opportunity_attributions a on a.opportunity_id=r.id where r.id=$1`, [opp])
  await t("BRUNA_ORIGINATOR_PERSISTED_ATOMIC", async () => {
    const r = await attr(opp1)
    return sub1.r?.ok === true && r.origin_kind === "employee" && r.origin_group === "referral" && r.acquisition_kind === "employee_external_sales"
      && r.employee_id === E.BRUNA && r.attribution_role === "external_sales_originator" && r.attributed_by === P.BRUNA
      && r.created_by_profile_id === P.BRUNA && r.reward_eligible === false && r.indicator_profile_id == null || { sub1, r }
  })
  const origins = (uid, ids) => call("authenticated", uid, `coalesce((select jsonb_agg(to_jsonb(x)) from public.list_employee_opportunity_origins($1::uuid[]) x), '[]'::jsonb)`, [ids])
  const oAM = await origins(P.AM, [opp1])
  await t("ADMIN_SEES_ORIGINATOR_NAME", () => oAM.r?.[0]?.originator_name === "Vendedora Sintetica J20R" && oAM.r?.[0]?.attribution_role === "external_sales_originator" || oAM)

  // 2. Comercial interno diferente não substitui a originadora.
  await c.query(`update public.referrals set commercial_profile_id=$2 where id=$1`, [opp1, P.COM])
  const oCOM = await origins(P.COM, [opp1])
  const oCOM2 = await origins(P.COM2, [opp1])
  await t("COMMERCIAL_OWN_SEES_ORIGINATOR", () => oCOM.r?.[0]?.originator_name === "Vendedora Sintetica J20R" || oCOM)
  await t("OTHER_COMMERCIAL_SEES_NOTHING", () => Array.isArray(oCOM2.r) && oCOM2.r.length === 0 || oCOM2)
  await t("COMMERCIAL_DOES_NOT_REPLACE_ORIGINATOR", async () => (await attr(opp1)).employee_id === E.BRUNA)

  // 3. Outra funcionária e técnico recebem a própria atribuição.
  const sub2 = await rpc(P.OUTRA, "submit_employee_sales_opportunity", lead({ phone: "11900003002", name: "Lead Outra", attributionRole: "external_sales_originator" }))
  await t("OTHER_EMPLOYEE_OWN_ATTRIBUTION", async () => sub2.r?.ok === true && (await attr(sub2.r.opportunityId)).employee_id === E.OUTRA || sub2)
  const sub3 = await rpc(P.TEC, "submit_employee_sales_opportunity", lead({ phone: "11900003003", name: "Lead Tecnico" }))
  await t("TECHNICIAN_OWN_ATTRIBUTION", async () => {
    const r = sub3.r?.ok ? await attr(sub3.r.opportunityId) : null
    return r?.employee_id === E.TEC && r?.attribution_role === "technician_originator" && r?.acquisition_kind === "employee_technician" || { sub3, r }
  })

  // 4. Sessão sem vínculo elegível ou papel errado → rejeita sem gravar.
  const before = await refCount()
  const semv = await rpc(P.SEMV, "submit_employee_sales_opportunity", lead({ phone: "11900003004" }))
  const com = await rpc(P.COM, "submit_employee_sales_opportunity", lead({ phone: "11900003005" }))
  const anon = await pub("submit_employee_sales_opportunity", "$1::jsonb", [JSON.stringify(lead({ phone: "11900003006" }))])
  await t("NO_ELIGIBLE_SESSION_REJECTED", async () => semv.r?.ok !== true && com.r?.ok !== true && anon.r?.ok !== true && (await refCount()) === before || { semv, com, anon })

  // 5. Cliente não escolhe funcionário/perfil.
  const forged = await rpc(P.BRUNA, "submit_employee_sales_opportunity", lead({ phone: "11900003007", employeeId: E.OUTRA }))
  const forged2 = await rpc(P.BRUNA, "submit_employee_sales_opportunity", lead({ phone: "11900003008", profileId: P.OUTRA }))
  const forged3 = await rpc(P.BRUNA, "submit_employee_sales_opportunity", lead({ phone: "11900003009", attributionRole: "technician_originator" }))
  await t("CLIENT_CANNOT_CHOOSE_EMPLOYEE", async () => forged.r?.ok !== true && forged2.r?.ok !== true && forged3.r?.ok !== true && (await refCount()) === before || { forged, forged2, forged3 })

  // 6. Link/QR preserva a originadora.
  const link = await rpc(P.BRUNA, "issue_referral_share_link", { idempotencyKey: key(), mode: "issue", originKind: "employee", attributionRole: "external_sales_originator" })
  const lk = linkLead({ phone: "11911130001" })
  const ck = clientKey()
  const subL = await pub("submit_referral_share", "$1,$2,$3::jsonb", [link.r?.token, ck, JSON.stringify(lk)])
  const oppL = (await one(`select s.opportunity_id id from public.referral_share_submissions s where s.public_protocol=$1`, [subL.r?.protocol]))?.id
  await t("LINK_PRESERVES_ORIGINATOR", async () => {
    const r = oppL ? await attr(oppL) : null
    return subL.r?.ok === true && r?.employee_id === E.BRUNA && r?.acquisition_kind === "employee_external_sales" && r?.reward_eligible === false || { subL, r }
  })
  const subLReplay = await pub("submit_referral_share", "$1,$2,$3::jsonb", [link.r?.token, ck, JSON.stringify(lk)])
  await t("LINK_REPLAY_ONE", async () => (await one(`select count(*)::int n from public.referral_share_submissions where link_id is not null`)).n === 1 || subLReplay)

  // 7. Replay e concorrência → uma oportunidade.
  const concPayload = lead({ phone: "11900003010", name: "Lead Concorrente", attributionRole: "external_sales_originator" })
  const cl = await Promise.all([0, 1, 2].map(async () => { const x = new Client(lab.conn); await x.connect(); return x }))
  const conc = await Promise.all(cl.map((x) => rpc(P.BRUNA, "submit_employee_sales_opportunity", concPayload, x)))
  for (const x of cl) await x.end()
  await t("REPLAY_CONCURRENCY_ONE_OPPORTUNITY", async () => {
    const ids = new Set(conc.filter((r) => r.r?.ok).map((r) => r.r.opportunityId))
    const n = (await one(`select count(*)::int n from public.referrals where employee_opportunity_idempotency_key is not null and referred_phone like '%3010%'`)).n
    return ids.size === 1 && n === 1 || { conc, n }
  })

  // 8. Primeira fatura → uma comissão para a originadora; segunda → nenhuma.
  await setInvoice(opp1, "88701", "99701")
  const a1 = await cron(opp1)
  await t("FIRST_INVOICE_ONE_COMMISSION_TO_ORIGINATOR", async () => {
    const e = await one(`select count(*)::int n, min(employee_id::text) emp, min(amount::text) amt from public.employee_commission_entitlements where opportunity_id=$1`, [opp1])
    return a1.r?.accrued === 1 && e.n === 1 && e.emp === E.BRUNA && e.amt === "50.00" || { a1, e }
  })
  await t("COMMERCIAL_GETS_NO_ORIGINATOR_COMMISSION", async () => (await one(`select count(*)::int n from public.employee_commission_entitlements ce join public.employees e on e.id=ce.employee_id where e.profile_id in ($1,$2)`, [P.COM, P.COM2])).n === 0)
  await setInvoice(opp1, "88701", "99702")
  const a2 = await cron(opp1)
  const rec = await rpc(P.AM, "admin_reconcile_employee_commissions", { idempotencyKey: key(), limit: 50 })
  await t("SECOND_INVOICE_NONE", async () => a2.r?.accrued === 0 && (await entCount(opp1)) === 1 && rec.r?.ok === true || { a2, rec })

  // 9. Banco recusa oportunidade de funcionário/parceiro sem originador (constraint trigger diferido).
  const txInsert = async (sqls) => {
    const x = new Client(lab.conn); await x.connect()
    try {
      await x.query("begin")
      await x.query(`select set_config('igt.employee_opportunity_rpc','on',true)`)
      for (const [sql, p] of sqls) await x.query(sql, p)
      await x.query("commit")
      return "committed"
    } catch (e) { await x.query("rollback").catch(() => {}); return e.message } finally { await x.end() }
  }
  const insEmp = `insert into public.referrals(id,indicator_profile_id,referred_name,referred_phone,plan_id,origin_kind,reward_eligible,reward_type,reward_amount,source,status,pipeline_stage)
    values ($1,null,'Sem originador J20R','11900003101',$2,'employee',false,null,null,'employee_sales_opportunity','pendente','novo')`
  const idA = "20212021-0000-4000-8000-0000000000a1"
  const rA = await txInsert([[insEmp, [idA, PLAN]]])
  await t("DB_REJECTS_EMPLOYEE_WITHOUT_ORIGINATOR", async () => /employee_opportunity_without_originator/.test(rA) && !(await one(`select 1 x from public.referrals where id=$1`, [idA])) || rA)
  const idB = "20212021-0000-4000-8000-0000000000b1"
  const memb = (await one(`select id from public.employee_sector_memberships where employee_id=$1`, [E.BRUNA])).id
  const rB = await txInsert([[insEmp, [idB, PLAN]], [`insert into public.sales_opportunity_attributions(opportunity_id,employee_id,attribution_role,sector_id,membership_id,attributed_by,source,idempotency_key)
    values ($1,$2,'external_sales_originator',$3,$4,$5,'attribution_rpc',$6)`, [idB, E.BRUNA, S.external_sales, memb, P.BRUNA, key()]]])
  await t("DB_ACCEPTS_EMPLOYEE_WITH_ORIGINATOR_SAME_TX", () => rB === "committed" || rB)
  const idC = "20212021-0000-4000-8000-0000000000c1"
  const rC = await txInsert([[`insert into public.referrals(id,indicator_profile_id,referred_name,referred_phone,plan_id,origin_kind,reward_eligible,reward_type,reward_amount,source,status,pipeline_stage)
    values ($1,null,'Parceiro sem atribuicao','11900003102',$2,'partner_merchant',false,null,null,'partner_merchant_referral','pendente','novo')`, [idC, PLAN]]])
  await t("DB_REJECTS_PARTNER_WITHOUT_ORIGINATOR", () => /partner_opportunity_without_originator|partner/.test(rC) && rC !== "committed" || rC)
  const direct = (await one(`insert into public.referrals(indicator_profile_id,referred_name,referred_phone,plan_id,origin_kind,reward_eligible,reward_type,reward_amount,source,status,pipeline_stage)
    values (null,'Direto J20R','11900003103',$1,'web_preregistration',false,null,null,'public_pre_registration','pendente','novo') returning id`, [PLAN])).id
  const rD = await txInsert([[`update public.referrals set origin_kind='employee' where id=$1`, [direct]]])
  await t("DB_REJECTS_RECLASSIFY_WITHOUT_ORIGINATOR", async () => rD !== "committed" && (await one(`select origin_kind from public.referrals where id=$1`, [direct])).origin_kind === "web_preregistration" || rD)

  // 10. Comércio Parceiro: fluxo público grava parceiro na mesma transação.
  const cnpj = (await one(`select c from (values ('11222333000181'),('19131243000197'),('04252011000110'),('00000000000191')) v(c) where public.partner_cnpj_is_valid(c) limit 1`))?.c
  const pm = await rpc(P.AM, "admin_save_partner_merchant", { idempotencyKey: key(), legalName: "Padaria J20R Ltda", tradeName: "Padaria J20R", cnpj, responsibleName: "Responsavel", phone: "1133334444", email: "padaria.j20r@example.com", address: "Rua A, 10", publicDisplayName: "Padaria J20R", publishCnpj: false })
  const pmAct = await rpc(P.AM, "admin_set_partner_merchant_status", { idempotencyKey: key(), id: pm.r?.id, status: "active" })
  const pmLink = await rpc(P.AM, "admin_issue_partner_link", { idempotencyKey: key(), partnerId: pm.r?.id, mode: "issue" })
  const partnerPayload = { idempotencyKey: key(), planId: PLAN, name: "Cliente Parceiro J20R", phone: "11977773001", document: "", zipcode: "01310100", street: "Avenida Paulista", number: "1000", complement: "", neighborhood: "Bela Vista", city: "Sao Paulo", observation: "", consent: true, confirmRecentDuplicate: false }
  const pSub = await pub("submit_partner_merchant_referral", "$1,$2,$3::jsonb", [pmLink.r?.token, clientKey(), JSON.stringify(partnerPayload)])
  await t("PARTNER_FLOW_ORIGINATOR_PRESERVED", async () => {
    const row = pSub.r?.protocol ? await one(`select r.origin_kind, (select count(*)::int from public.partner_merchant_attributions a where a.opportunity_id=r.id) n from public.referrals r where r.partner_public_protocol=$1`, [pSub.r.protocol]) : null
    return pm.r?.ok === true && pmAct.r?.ok === true && pSub.r?.ok === true && row?.origin_kind === "partner_merchant" && row?.n === 1 || { pm: pm.r ?? pm, pmAct: pmAct.r ?? pmAct, link: pmLink.r?.ok, pSub, row }
  })

  // 11. Preservação controlada (J17: anonimização) continua compatível. A exclusão física de oportunidade de
  // funcionário já era bloqueada pela imutabilidade da atribuição (I1), antes e depois da J20R.
  await t("CONTROLLED_REDACTION_COMPATIBLE", async () => {
    await c.query(`select public.admin_redact_referral($1)`, [idB])
    const r = await one(`select origin_kind, personal_data_redacted_at is not null red from public.referrals where id=$1`, [idB])
    return r.origin_kind === "employee" && r.red === true || r
  })
  await t("HARD_DELETE_STILL_BLOCKED_BY_I1", async () => {
    try { await c.query(`select public.admin_delete_referral_owned($1)`, [idB]); return "deleted" }
    catch (e) { await c.query("rollback").catch(() => {}); return /sales_opportunity_attribution_no_delete/.test(e.message) || e.message }
  })

  // 12. Sem reward, wallet ou pagamento.
  const money1 = await money()
  await t("REWARD_WALLET_DELTA_0", () => money1.rewards === money0.rewards && money1.wallet === money0.wallet && money1.paid_entitlements === 0 || { money0, money1 })
} catch (e) {
  ok = false
  res.push(["UNCAUGHT", "FAIL " + String(e && e.message ? e.message : e).slice(0, 400)])
} finally {
  const out = res.map(([n, s]) => `${s.startsWith("PASS") ? "PASS" : "FAIL"} ${n} ${s.startsWith("PASS") ? "" : s}`).join("\n")
  writeFileSync(join(REPO_ROOT, "scripts/j20r-originator-integrity-lab.last.txt"), out)
  console.log(out)
  const pass = res.filter(([, s]) => s.startsWith("PASS")).length
  console.log(`${pass}/${res.length}`)
  console.log(ok ? "J20R_LAB_OK" : "J20R_LAB_FAIL")
  await lab.stop()
  if (!ok) process.exit(1)
}
