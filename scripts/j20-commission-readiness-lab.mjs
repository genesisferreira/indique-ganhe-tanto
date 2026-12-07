// 3.1F-J20 — prontidão da comissão fixa de Vendedor Externo. Postgres local descartável.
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
const PRE = "supabase/preflight-employee-commission-readiness-3-1f-j20.sql"
const VER = "supabase/verify-employee-commission-readiness-3-1f-j20.sql"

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
const id = (n) => `20202020-0000-4000-8000-${String(n).padStart(12, "0")}`
const P = { AM: id(1), AF: id(2), AC: id(3), BRUNA: id(4), OUTRA: id(5), TEC: id(6) }
let seq = 0
const key = () => `j20labkey${String(++seq).padStart(6, "0")}zzzz`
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

  // Perfis, setores e funcionários sintéticos (Bruna-like = funcionária de Vendas Externas).
  await c.query(`insert into public.profiles(id,email,role,is_active,full_name) values
    ($1,'am.j20@example.test','admin_master',true,'Admin Master J20'),
    ($2,'af.j20@example.test','admin_financeiro',true,'Admin Financeiro J20'),
    ($3,'ac.j20@example.test','admin_consulta',true,'Admin Consulta J20'),
    ($4,'vendedora.j20@example.test','funcionario',true,'Vendedora Sintetica J20'),
    ($5,'outra.j20@example.test','funcionario',true,'Outra Vendedora J20'),
    ($6,'tecnico.j20@example.test','funcionario',true,'Tecnico J20')
    on conflict (id) do nothing`, Object.values(P))
  await c.query(`insert into public.plans(name,speed_label,price,reward_amount,is_active,sort_order) values ('500 Mega','500 Mbps',99.90,0,true,1)`)
  PLAN = (await one(`select id from public.plans where name='500 Mega' limit 1`)).id
  const S = Object.fromEntries((await q(`select code, id from public.sectors`)).map((r) => [r.code, r.id]))
  const hire = (await one(`select (public.comp_cfg_today() - 30)::text d`)).d
  const mkEmp = async (profile, sector) => {
    const e = (await one(`insert into public.employees(profile_id,status,hired_at) values ($1,'active', (($2::date + time '12:00') at time zone 'America/Sao_Paulo')) returning id`, [profile, hire])).id
    await c.query(`insert into public.employee_sector_memberships(employee_id,sector_id,is_active) values ($1,$2,true)`, [e, sector])
    return e
  }
  const E = { BRUNA: await mkEmp(P.BRUNA, S.external_sales), OUTRA: await mkEmp(P.OUTRA, S.external_sales), TEC: await mkEmp(P.TEC, S.technician) }

  // Cenário de produção reproduzido ANTES da J20: duas regras fixas ativas de R$ 50 para Vendedor Externo + Técnico R$ 30.
  const insRule = async (name, role, amt, from) => (await one(`insert into public.employee_commission_rules
      (rule_family_id, version, attribution_role, method, trigger_kind, fixed_amount, currency, effective_from, status, active, retroactive,
       idempotency_key, created_by, approved_by, approved_at, rule_name, change_reason)
     values (gen_random_uuid(), 1, $2, 'fixed_amount', 'first_valid_invoice_generated', $3, 'BRL', $4::date, 'active', true, false,
       $5, $6, $6, now(), $1, 'Cenario sintetico pre J20')
     returning id`, [name, role, amt, from, key(), P.AM])).id
  const R = {
    TEC: await insRule("Comissão fixa — Técnico de Rua", "technician_originator", "30.00", "2026-11-13"),
    KEEP: await insRule("Comissão fixa — Vendedor Externo", "external_sales_originator", "50.00", "2026-11-13"),
    DUP: await insRule("vendas externas bruna", "external_sales_originator", "50.00", "2026-11-23"),
  }
  // Direito pré-existente ligado à regra duplicada: nunca pode ser reescrito.
  await c.query(`select set_config('igt.employee_opportunity_rpc','on',false)`)
  const oldOpp = (await one(`insert into public.referrals(indicator_profile_id,referred_name,referred_phone,plan_id,origin_kind,reward_eligible,reward_type,reward_amount,source,status,pipeline_stage)
    values (null,'Opp historica J20','11900002999',$1,'employee',false,null,null,'employee_sales_opportunity','pendente','novo') returning id`, [PLAN])).id
  await c.query(`select set_config('igt.employee_opportunity_rpc','',false)`)
  const oldMemb = (await one(`select id from public.employee_sector_memberships where employee_id=$1`, [E.OUTRA])).id
  const oldAttr = (await one(`insert into public.sales_opportunity_attributions(opportunity_id,employee_id,attribution_role,sector_id,membership_id,attributed_by,source,idempotency_key)
    values ($1,$2,'external_sales_originator',$3,$4,$5,'attribution_rpc',$6) returning id`, [oldOpp, E.OUTRA, S.external_sales, oldMemb, P.AM, key()])).id
  await setInvoice(oldOpp, "77001", "66001")
  await c.query(`insert into public.employee_commission_entitlements (opportunity_id, employee_id, attribution_id, rule_id, attribution_role, trigger_kind,
      triggering_contract_pk, triggering_invoice_pk, status, amount, currency, source, evidence_at, accrued_at, idempotency_key, rule_snapshot, evidence_snapshot)
    values ($1,$2,$3,$4::uuid,'external_sales_originator','first_valid_invoice_generated','77001','66001','accrued',50.00,'BRL','future_invoice_evaluation',now(),now(),$5,
      jsonb_build_object('ruleId',$4::text,'ruleVersion',1,'method','fixed_amount','trigger','first_valid_invoice_generated','attributionRole','external_sales_originator','currency','BRL','fixedAmount','50.00'),
      jsonb_build_object('evidenceKind','crm_persisted','fullPaymentProven',false,'invoiceDeleted',false))`, [oldOpp, E.OUTRA, oldAttr, R.DUP, key()])
  const oldEntHash = async () => (await one(`select md5(to_jsonb(e)::text) h from public.employee_commission_entitlements e where opportunity_id=$1`, [oldOpp])).h
  const oldHash0 = await oldEntHash()
  const money0 = await money()

  const pre = Object.fromEntries((await c.query(readFileSync(join(REPO_ROOT, PRE), "utf8"))).rows.map((r) => [r.metric, r.value]))
  await t("PREFLIGHT_overlap_detected", () => pre.active_overlap_pairs === "1" || pre)
  await t("PREFLIGHT_target_and_keep", () => pre.target_rule_active === "1" && pre.keep_rule_active === "1" && pre.dup_entitlements_new_key === "0" || pre)
  await t("PREFLIGHT_prereqs", () => pre.prereq_functions === "true" && pre.prereq_append_only_fn === "true" && pre.j20_objects_present === "0" || pre)

  await t("APPLY_J20", async () => { await applyFile(J20); return true })
  const audit1 = (await one(`select count(*)::int n from public.finance_audit_events where action='commission_rule_deactivated'`)).n
  await t("REAPPLY_J20_idempotent", async () => {
    await applyFile(J20)
    const n = (await one(`select count(*)::int n from public.finance_audit_events where action='commission_rule_deactivated'`)).n
    return n === audit1 || { audit1, n }
  })
  for (const r of (await c.query(readFileSync(join(REPO_ROOT, VER), "utf8"))).rows) await t(`VERIFY_${r.check_name}`, () => r.ok === true)

  await t("DUP_RULE_DEACTIVATED_HISTORY_KEPT", async () => {
    const r = await one(`select status, active, rule_name, fixed_amount::text amt from public.employee_commission_rules where id=$1`, [R.DUP])
    return r.status === "inactive" && r.active === false && r.amt === "50.00" || r
  })
  await t("KEEP_RULE_ACTIVE_TECH_UNTOUCHED", async () => {
    const k = await one(`select status, active from public.employee_commission_rules where id=$1`, [R.KEEP])
    const tc = await one(`select status, active from public.employee_commission_rules where id=$1`, [R.TEC])
    return k.status === "active" && k.active && tc.status === "active" && tc.active || { k, tc }
  })
  await t("DEACTIVATION_AUDITED", async () => {
    const a = await one(`select actor_role, before_state, after_state, char_length(reason) len from public.finance_audit_events where action='commission_rule_deactivated' and entity_id=$1`, [R.DUP])
    return audit1 === 1 && a.actor_role === "system" && a.before_state.status === "active" && a.after_state.status === "inactive" && a.after_state.previous_status === "active" && a.len >= 20 || { audit1, a }
  })
  await t("OVERLAP_ZERO_AFTER_J20", async () => (await one(`select public.commission_j20_active_overlap_count() n`)).n === 0)
  await t("EXISTING_ENTITLEMENT_NOT_REWRITTEN", async () => (await oldEntHash()) === oldHash0)
  await t("ACTIVE_VE_RULES_EXACTLY_ONE", async () => (await one(`select count(*)::int n from public.employee_commission_rules where attribution_role='external_sales_originator' and status='active' and active`)).n === 1)

  // Sobreposição impedida pela RPC e pelo trigger.
  const today = (await one(`select public.comp_cfg_today()::text d`)).d
  const dDup = await rpc(P.AF, "admin_save_commission_rule_draft", { idempotencyKey: key(), name: "Duplicada nova", attributionRole: "external_sales_originator", method: "fixed_amount", fixedAmount: "50.00", effectiveFrom: today, reason: "Tentativa de regra sobreposta no laboratorio." })
  const apDup = await rpc(P.AM, "admin_approve_commission_rule", { idempotencyKey: key(), ruleId: dDup.r?.ruleId })
  const actDup = await rpc(P.AM, "admin_activate_commission_rule", { idempotencyKey: key(), ruleId: dDup.r?.ruleId, reason: "Tentativa de ativar regra sobreposta no laboratorio." })
  await t("OVERLAP_BLOCKED_BY_RPC", () => dDup.r?.ok === true && apDup.r?.ok === true && actDup.r?.ok === false && actDup.r?.code === "active_rule_overlap" || { dDup, apDup, actDup })
  await t("OVERLAP_BLOCKED_BY_TRIGGER", async () => {
    try {
      await c.query(`update public.employee_commission_rules set status='active', active=true where id=$1`, [dDup.r.ruleId])
      return "update_passed"
    } catch (e) { return /employee_commission_rule_active_overlap/.test(e.message) || e.message }
  })
  await t("OVERLAP_CONCURRENT_ACTIVATION_ONE_WINS", async () => {
    // Dois rascunhos aprovados para Técnico concorrem com a regra ativa: nenhum pode ativar; e entre si, só um.
    await rpc(P.AM, "admin_deactivate_commission_rule", { idempotencyKey: key(), ruleId: R.TEC, reason: "Liberar papel tecnico para o teste de concorrencia." })
    const a = await rpc(P.AF, "admin_save_commission_rule_draft", { idempotencyKey: key(), name: "Tec A", attributionRole: "technician_originator", method: "fixed_amount", fixedAmount: "30.00", effectiveFrom: today, reason: "Concorrencia A do laboratorio j20." })
    if (!a.r?.ok) return { a }
    await rpc(P.AM, "admin_approve_commission_rule", { idempotencyKey: key(), ruleId: a.r.ruleId })
    const b = await rpc(P.AF, "admin_save_commission_rule_draft", { idempotencyKey: key(), name: "Tec B", attributionRole: "technician_originator", method: "fixed_amount", fixedAmount: "30.00", effectiveFrom: today, reason: "Concorrencia B do laboratorio j20." })
    if (!b.r?.ok) return { a, b }
    await rpc(P.AM, "admin_approve_commission_rule", { idempotencyKey: key(), ruleId: b.r.ruleId })
    const c2 = new Client(lab.conn), c3 = new Client(lab.conn)
    await c2.connect(); await c3.connect()
    const [x, y] = await Promise.all([
      rpc(P.AM, "admin_activate_commission_rule", { idempotencyKey: key(), ruleId: a.r.ruleId, reason: "Ativacao concorrente A no laboratorio j20." }, c2),
      rpc(P.AM, "admin_activate_commission_rule", { idempotencyKey: key(), ruleId: b.r.ruleId, reason: "Ativacao concorrente B no laboratorio j20." }, c3),
    ])
    await c2.end(); await c3.end()
    const n = (await one(`select count(*)::int n from public.employee_commission_rules where attribution_role='technician_originator' and status='active' and active`)).n
    const overlap = (await one(`select public.commission_j20_active_overlap_count() n`)).n
    return n === 1 && overlap === 0 && [x, y].filter((r) => r.r?.ok === true).length === 1 || { x, y, n, overlap }
  })

  // Desativação: somente Admin Master, motivo >= 20, idempotente, auditada.
  const deacF = await rpc(P.AF, "admin_deactivate_commission_rule", { idempotencyKey: key(), ruleId: R.KEEP, reason: "Tentativa do financeiro de desativar a regra." })
  const deacC = await rpc(P.AC, "admin_deactivate_commission_rule", { idempotencyKey: key(), ruleId: R.KEEP, reason: "Tentativa da consulta de desativar a regra." })
  const deacS = await rpc(P.AM, "admin_deactivate_commission_rule", { idempotencyKey: key(), ruleId: R.KEEP, reason: "curto" })
  const deacX = await rpc(P.AM, "admin_deactivate_commission_rule", { idempotencyKey: key(), ruleId: R.KEEP, reason: "Motivo valido", extra: 1 })
  await t("DEACTIVATE_GUARDS", () => deacF.r?.code === "forbidden" && deacC.r?.code === "forbidden" && deacS.r?.code === "reason_required" && deacX.r?.code === "unknown_field" || { deacF, deacC, deacS, deacX })
  await t("DEACTIVATE_ANON_DENIED", async () => (await pub("admin_deactivate_commission_rule", "$1::jsonb", [JSON.stringify({ idempotencyKey: key(), ruleId: R.KEEP, reason: "x".repeat(25) })])).ok === false)

  // Caminho 1: oportunidade criada pela vendedora (nova-oportunidade).
  const money1 = await money()
  const form = await call("authenticated", P.BRUNA, "public.employee_opportunity_form_context()")
  await t("BRUNA_FORM_EXTERNAL_SALES", () => form.r?.canCreate === true && form.r?.eligibleRoles?.[0] === "external_sales_originator" || form)
  const sub1Payload = lead({ phone: "11900002001", name: "Lead Vendedora Um", attributionRole: "external_sales_originator" })
  const sub1 = await rpc(P.BRUNA, "submit_employee_sales_opportunity", sub1Payload)
  const opp1 = sub1.r?.opportunityId
  await t("OPP_FORM_CREATED", () => sub1.r?.ok === true && sub1.r?.attributionRole === "external_sales_originator" || sub1)
  const attrRow = async (opp) => one(`select r.origin_kind, r.origin_group, r.acquisition_kind, r.reward_eligible, r.indicator_profile_id, a.employee_id, a.attribution_role
    from public.referrals r join public.sales_opportunity_attributions a on a.opportunity_id=r.id where r.id=$1`, [opp])
  await t("OPP_FORM_ATTRIBUTION", async () => {
    const r = await attrRow(opp1)
    return r.origin_kind === "employee" && r.origin_group === "referral" && r.acquisition_kind === "employee_external_sales" && r.employee_id === E.BRUNA
      && r.attribution_role === "external_sales_originator" && r.reward_eligible === false && r.indicator_profile_id == null || r
  })
  const sub1Replay = await rpc(P.BRUNA, "submit_employee_sales_opportunity", sub1Payload)
  await t("OPP_FORM_REPLAY_SAME", async () => sub1Replay.r?.opportunityId === opp1
    && (await one(`select count(*)::int n from public.sales_opportunity_attributions where employee_id=$1`, [E.BRUNA])).n === 1 || sub1Replay)
  const forge = await rpc(P.BRUNA, "submit_employee_sales_opportunity", lead({ phone: "11900002002", employeeId: E.OUTRA, attributionRole: "external_sales_originator" }))
  await t("OPP_FORM_NO_FOREIGN_ATTRIBUTION", () => forge.r?.ok !== true || forge)
  await t("ATTRIBUTION_IMMUTABLE", async () => {
    try { await c.query(`update public.sales_opportunity_attributions set employee_id=$2 where opportunity_id=$1`, [opp1, E.OUTRA]); return "update_passed" }
    catch (e) { return /immutable|imut|forbidden|not allowed|attribution/i.test(e.message) || e.message }
  })

  // Caminho 2: link/QR da vendedora.
  const link = await rpc(P.BRUNA, "issue_referral_share_link", { idempotencyKey: key(), mode: "issue", originKind: "employee", attributionRole: "external_sales_originator" })
  await t("LINK_ISSUED", () => link.r?.ok !== false && typeof link.r?.token === "string" && link.r?.attributionRole === "external_sales_originator" || link)
  const lk = linkLead({ phone: "11911120001" })
  const ck = clientKey()
  const sub2 = await pub("submit_referral_share", "$1,$2,$3::jsonb", [link.r?.token, ck, JSON.stringify(lk)])
  const opp2 = (await one(`select s.opportunity_id id from public.referral_share_submissions s where s.public_protocol=$1`, [sub2.r?.protocol]))?.id
  await t("LINK_SUBMIT", () => sub2.r?.ok === true && !!opp2 || sub2)
  await t("LINK_ATTRIBUTION", async () => {
    const r = await attrRow(opp2)
    return r.origin_kind === "employee" && r.origin_group === "referral" && r.acquisition_kind === "employee_external_sales" && r.employee_id === E.BRUNA
      && r.attribution_role === "external_sales_originator" && r.reward_eligible === false && r.indicator_profile_id == null || r
  })
  const sub2Replay = await pub("submit_referral_share", "$1,$2,$3::jsonb", [link.r?.token, ck, JSON.stringify(lk)])
  await t("LINK_REPLAY_NO_DUPLICATE", async () => (await one(`select count(*)::int n from public.sales_opportunity_attributions where employee_id=$1`, [E.BRUNA])).n === 2 || sub2Replay)
  const forgeLink = await pub("submit_referral_share", "$1,$2,$3::jsonb", [link.r?.token, clientKey(), JSON.stringify({ ...linkLead({ phone: "11911120002" }), employeeId: E.OUTRA })])
  await t("LINK_FOREIGN_FIELD_REJECTED", () => forgeLink.r?.ok !== true || forgeLink)

  // Conversão -> contrato -> primeira fatura gerada (sem pagamento) -> uma comissão de R$ 50 pelo worker.
  const noInv = await cron(opp1)
  await t("NO_INVOICE_NO_COMMISSION", async () => noInv.r?.accrued === 0 && (await entCount(opp1)) === 0 || noInv)
  await setInvoice(opp1, "88101", "99101")
  const acc1 = await cron(opp1)
  await t("FIRST_INVOICE_ACCRUES_50", async () => {
    const e = await one(`select amount::text amt, rule_id, employee_id, status, rule_snapshot rs, evidence_snapshot ev, triggering_invoice_pk pk from public.employee_commission_entitlements where opportunity_id=$1`, [opp1])
    const paid = (await one(`select first_invoice_paid from public.referrals where id=$1`, [opp1])).first_invoice_paid
    return acc1.r?.accrued === 1 && e.amt === "50.00" && e.rule_id === R.KEEP && e.employee_id === E.BRUNA && e.status === "accrued" && e.pk === "99101"
      && e.rs.ruleId === R.KEEP && e.rs.ruleVersion === 1 && e.rs.fixedAmount === "50.00" && e.rs.trigger === "first_valid_invoice_generated" && e.rs.effectiveFrom === "2026-11-13"
      && e.ev.fullPaymentProven === false && paid !== true || { acc1, e, paid }
  })
  await t("VALUE_NOT_FROM_INVOICE", async () => (await one(`select amount::text a from public.employee_commission_entitlements where opportunity_id=$1`, [opp1])).a === "50.00")
  await setInvoice(opp1, "88101", "99102")
  const acc2 = await cron(opp1)
  await t("SECOND_INVOICE_BLOCKED", async () => acc2.r?.accrued === 0 && (await entCount(opp1)) === 1 || acc2)
  const acc3 = await cron(opp1)
  await t("CRON_REPLAY_IDEMPOTENT", async () => acc3.r?.accrued === 0 && (await entCount(opp1)) === 1 || acc3)
  const recAfter = await rpc(P.AM, "admin_reconcile_employee_commissions", { idempotencyKey: key(), limit: 50 })
  await t("MANUAL_AFTER_CRON_NO_NEW", async () => recAfter.r?.ok === true && recAfter.r?.erpRequests === 0 && (await entCount(opp1)) === 1 && (await entCount(opp2)) === 0 || recAfter)

  await t("DEDUPE_WITHOUT_RULE_ID", async () => {
    const e = await one(`select employee_id, attribution_id from public.employee_commission_entitlements where opportunity_id=$1`, [opp1])
    try {
      await c.query(`insert into public.employee_commission_entitlements (opportunity_id, employee_id, attribution_id, rule_id, attribution_role, trigger_kind,
        triggering_contract_pk, triggering_invoice_pk, status, amount, currency, source, evidence_at, accrued_at, idempotency_key, rule_snapshot, evidence_snapshot)
        values ($1,$2,$3,$4::uuid,'external_sales_originator','first_valid_invoice_generated','88101','99102','accrued',50.00,'BRL','future_invoice_evaluation',now(),now(),$5,
        jsonb_build_object('ruleId',$4::text,'ruleVersion',1,'method','fixed_amount','trigger','first_valid_invoice_generated','attributionRole','external_sales_originator','currency','BRL'),
        jsonb_build_object('evidenceKind','crm_persisted','fullPaymentProven',false,'invoiceDeleted',false))`, [opp1, e.employee_id, e.attribution_id, R.DUP, key()])
      return "insert_passed"
    } catch (err) { return err.code === "23505" && /one_per_trigger/.test(err.message) || err.message }
  })

  // Concorrência cron x reconciliação manual: mesmo lock, um único direito por oportunidade.
  const concOpps = []
  for (let i = 0; i < 6; i++) {
    const s = await rpc(P.BRUNA, "submit_employee_sales_opportunity", lead({ phone: `1190000210${i}`, name: `Lead Concorrencia ${i}`, attributionRole: "external_sales_originator" }))
    concOpps.push(s.r.opportunityId)
    await setInvoice(s.r.opportunityId, `8820${i}`, `9920${i}`)
  }
  const clients = await Promise.all([0, 1, 2, 3].map(async () => { const x = new Client(lab.conn); await x.connect(); return x }))
  const runs = []
  for (const opp of concOpps) {
    runs.push(cron(opp, clients[0]))
    runs.push(cron(opp, clients[1]))
  }
  const concurrent = await Promise.all([
    Promise.all(runs.filter((_, i) => i % 2 === 0)),
    Promise.all(runs.filter((_, i) => i % 2 === 1)),
    rpc(P.AM, "admin_reconcile_employee_commissions", { idempotencyKey: key(), limit: 200 }, clients[2]),
    rpc(P.AF, "admin_reconcile_employee_commissions", { idempotencyKey: key(), limit: 200 }, clients[3]),
  ])
  for (const x of clients) await x.end()
  await t("CONCURRENCY_CRON_VS_MANUAL_ONE_EACH", async () => {
    const counts = await Promise.all(concOpps.map(entCount))
    return counts.every((n) => n === 1) || { counts, rec: [concurrent[2].r ?? concurrent[2].msg, concurrent[3].r ?? concurrent[3].msg] }
  })

  // Fatura cancelada/excluída não gera comissão; pré-cadastro comum não gera comissão para a vendedora.
  const sCanc = await rpc(P.BRUNA, "submit_employee_sales_opportunity", lead({ phone: "11900002201", name: "Lead Cancelada", attributionRole: "external_sales_originator" }))
  await setInvoice(sCanc.r.opportunityId, "88301", "99301", { invoice_deleted: true, invoice_msg: "cancelada" })
  const accCanc = await cron(sCanc.r.opportunityId)
  await t("DELETED_INVOICE_NO_COMMISSION", async () => accCanc.r?.accrued === 0 && (await entCount(sCanc.r.opportunityId)) === 0 || accCanc)
  const pre1 = (await one(`insert into public.referrals(indicator_profile_id,referred_name,referred_phone,plan_id,origin_kind,reward_eligible,reward_type,reward_amount,source,status,pipeline_stage)
    values (null,'Pre cadastro comum J20','11900002301',$1,'web_preregistration',false,null,null,'public_pre_registration','pendente','novo') returning id`, [PLAN])).id
  await setInvoice(pre1, "88401", "99401")
  const accPre = await cron(pre1)
  await t("PLAIN_PREREGISTRATION_NO_COMMISSION", async () => accPre.r?.accrued === 0 && accPre.r?.code === "not_fixed_origin"
    && (await one(`select count(*)::int n from public.employee_commission_entitlements where opportunity_id=$1`, [pre1])).n === 0 || accPre)

  // Regra desativada não é usada em novas oportunidades; direitos existentes intactos.
  const hashOpp1 = (await one(`select md5(to_jsonb(e)::text) h from public.employee_commission_entitlements e where opportunity_id=$1`, [opp1])).h
  const deacKey = key()
  const deac = await rpc(P.AM, "admin_deactivate_commission_rule", { idempotencyKey: deacKey, ruleId: R.KEEP, reason: "Desativacao controlada da regra no laboratorio j20." })
  const deacReplay = await rpc(P.AM, "admin_deactivate_commission_rule", { idempotencyKey: deacKey, ruleId: R.KEEP, reason: "Desativacao controlada da regra no laboratorio j20." })
  await t("DEACTIVATE_MASTER_IDEMPOTENT", () => deac.r?.ok === true && deac.r?.status === "inactive" && deacReplay.r?.idempotent === true || { deac, deacReplay })
  const sAfter = await rpc(P.BRUNA, "submit_employee_sales_opportunity", lead({ phone: "11900002401", name: "Lead Pos Desativacao", attributionRole: "external_sales_originator" }))
  await setInvoice(sAfter.r.opportunityId, "88501", "99501")
  const accAfter = await cron(sAfter.r.opportunityId)
  await t("DEACTIVATED_RULE_UNUSABLE", async () => accAfter.r?.accrued === 0 && accAfter.r?.code === "rule_inactive" && (await entCount(sAfter.r.opportunityId)) === 0 || accAfter)
  await t("ENTITLEMENTS_NOT_REWRITTEN_ON_RULE_CHANGE", async () => (await one(`select md5(to_jsonb(e)::text) h from public.employee_commission_entitlements e where opportunity_id=$1`, [opp1])).h === hashOpp1 && (await oldEntHash()) === oldHash0)

  // Falhas do worker: somente service_role grava; sem valores/PII; contadas no estado.
  const failSvc = await call("service_role", null, "public.cron_record_fixed_commission_failure($1::uuid, $2)", [opp1, "rpc_error"])
  const failAuth = await call("authenticated", P.AM, "public.cron_record_fixed_commission_failure($1::uuid, $2)", [opp1, "rpc_error"])
  const failCols = (await q(`select column_name from information_schema.columns where table_schema='public' and table_name='employee_commission_accrual_failures' order by 1`)).map((r) => r.column_name).join(",")
  await t("FAILURE_AUDIT_SERVICE_ONLY", () => failSvc.ok === true && failAuth.ok === false && failCols === "code,created_at,id,opportunity_id,source" || { failSvc, failAuth, failCols })
  const failRead = await call("authenticated", P.AM, "(select count(*) from public.employee_commission_accrual_failures)")
  await t("FAILURE_TABLE_NOT_CLIENT_READABLE", () => failRead.ok === false || failRead)

  // Estado operacional para os avisos.
  const stAM = await call("authenticated", P.AM, "public.admin_commission_operational_state()")
  const stAC = await call("authenticated", P.AC, "public.admin_commission_operational_state()")
  const stF = await call("authenticated", P.BRUNA, "public.admin_commission_operational_state()")
  await t("STATE_ADMIN_ONLY", () => stAM.ok === true && stAC.ok === false && stF.ok === false || { stAM, stAC, stF })
  await t("STATE_REFLECTS_DB", () => stAM.r?.activeOverlapCount === 0 && stAM.r?.accrualFailures7d === 1 && stAM.r?.fixedModalityEnabled === true
    && stAM.r?.approvedProfileCount === 0 && stAM.r?.activeEmployeesWithoutApprovedProfile === 3 || stAM.r)

  // Sem reward, wallet, saque ou pagamento.
  const money2 = await money()
  await t("REWARD_DELTA_0", () => money2.rewards === money0.rewards && money2.rewards === money1.rewards || { money0, money2 })
  await t("WALLET_DELTA_0", () => money2.wallet === money0.wallet || { money0, money2 })
  await t("NO_PAYMENT", () => money2.paid_entitlements === 0 || money2)
  await t("NO_PROFILE_REQUIRED", async () => (await one(`select count(*)::int n from public.employee_compensation_profiles`)).n === 0)
} catch (e) {
  ok = false
  res.push(["UNCAUGHT", "FAIL " + String(e && e.message ? e.message : e).slice(0, 400)])
} finally {
  const out = res.map(([n, s]) => `${s.startsWith("PASS") ? "PASS" : "FAIL"} ${n} ${s.startsWith("PASS") ? "" : s}`).join("\n")
  writeFileSync(join(REPO_ROOT, "scripts/j20-commission-readiness-lab.last.txt"), out)
  console.log(out)
  const pass = res.filter(([, s]) => s.startsWith("PASS")).length
  console.log(`${pass}/${res.length}`)
  console.log(ok ? "J20_LAB_OK" : "J20_LAB_FAIL")
  await lab.stop()
  if (!ok) process.exit(1)
}
