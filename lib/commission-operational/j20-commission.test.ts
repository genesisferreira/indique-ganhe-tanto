import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import {
  commissionBanners,
  deriveOperationalStatus,
  toCommissionOperationalState,
  ruleActivateReason,
  type CommissionOperationalState,
} from "@/lib/commission-operational/contract"
import { classifyFixedCommissionAccrual } from "@/lib/brbyte/controllr-automation-rules"

const root = process.cwd()
const read = (rel: string) => readFileSync(join(root, rel), "utf8")
const SQL = read("supabase/patch-employee-commission-readiness-3-1f-j20.sql")
const CODE = SQL.replace(/--[^\n]*/g, "")

const ENV_ON = { cronConfigured: true, autoFirstInvoice: true }
const RAW_PROD = {
  activeFixedByRole: { technician_originator: 1, external_sales_originator: 1 },
  activeRuleCount: 2,
  draftRuleCount: 0,
  approvedRuleCount: 0,
  activeOverlapCount: 0,
  fixedModalityEnabled: true,
  approvedProfileCount: 0,
  activeEmployeesWithoutApprovedProfile: 2,
  workerLastRunAt: "2026-11-23T12:27:00Z",
  workerRecentRun: true,
  accrualFailures7d: 0,
}
const FORBIDDEN = [
  "Comissão bloqueada",
  "Nenhuma regra financeira está ativa",
  "Aguardando validação da integração financeira",
  "Nenhuma comissão será calculada",
]
const texts = (s: CommissionOperationalState | null, o?: { employeeWithoutProfile?: boolean }) => commissionBanners(s, o).map((b) => b.text)

describe("J20 avisos dirigidos pelo banco", () => {
  const prod = toCommissionOperationalState(RAW_PROD, ENV_ON)
  it("estado de produção esperado após J20", () => {
    assert.ok(prod)
    assert.equal(deriveOperationalStatus(prod), "operational")
    const t = texts(prod)
    assert.ok(t.includes("1 regra ativa para Vendedor Externo"))
    assert.ok(t.includes("Comissão fixa operacional"))
    assert.ok(t.includes("Gatilho: primeira fatura válida gerada"))
    for (const f of FORBIDDEN) assert.ok(!t.some((x) => x.includes(f)), f)
  })
  it("perfil ausente é informativo e nunca bloqueia", () => {
    const t = texts(prod, { employeeWithoutProfile: true })
    assert.ok(t.some((x) => x.startsWith("Perfil individual de remuneração não configurado")))
    assert.ok(t.includes("Comissão fixa operacional"))
    assert.ok(!t.some((x) => /bloquead/i.test(x)))
    const t2 = texts(prod, { employeeWithoutProfile: false })
    assert.ok(!t2.some((x) => x.startsWith("Perfil individual")))
  })
  it("worker desligado, sem evidência e sem regra ativa", () => {
    const off = toCommissionOperationalState(RAW_PROD, { cronConfigured: false, autoFirstInvoice: true })!
    assert.equal(deriveOperationalStatus(off), "worker_disabled")
    assert.ok(!texts(off).includes("Comissão fixa operacional"))
    const stale = toCommissionOperationalState({ ...RAW_PROD, workerRecentRun: false }, ENV_ON)!
    assert.equal(deriveOperationalStatus(stale), "no_evidence")
    const none = toCommissionOperationalState({ ...RAW_PROD, activeFixedByRole: {}, activeRuleCount: 0 }, ENV_ON)!
    assert.equal(deriveOperationalStatus(none), "no_active_rule")
    const tn = texts(none)
    assert.ok(tn.includes("Nenhuma regra de comissão ativa"))
    assert.ok(!tn.includes("Comissão fixa operacional"))
    assert.ok(!tn.some((x) => x.includes("Comissão bloqueada")))
  })
  it("sobreposição e falhas aparecem; estado ilegível vira aviso neutro", () => {
    const s = toCommissionOperationalState({ ...RAW_PROD, activeOverlapCount: 1, accrualFailures7d: 2 }, ENV_ON)!
    const t = texts(s)
    assert.ok(t.includes("Sobreposição de regras ativas detectada"))
    assert.ok(t.some((x) => x.startsWith("2 falhas do worker")))
    assert.deepEqual(texts(null), ["Não foi possível consultar o estado da comissão agora."])
  })
  it("parser rejeita entradas inválidas", () => {
    assert.equal(toCommissionOperationalState(null, ENV_ON), null)
    assert.equal(toCommissionOperationalState([], ENV_ON), null)
    assert.equal(toCommissionOperationalState({ ...RAW_PROD, activeRuleCount: -1 }, ENV_ON), null)
    assert.equal(toCommissionOperationalState({ ...RAW_PROD, activeFixedByRole: { hacker: 1 } }, ENV_ON), null)
    assert.equal(toCommissionOperationalState({ ...RAW_PROD, workerRecentRun: "yes" }, ENV_ON), null)
  })
  it("motivo do Ativar reflete o status real", () => {
    assert.equal(ruleActivateReason("active"), "Regra ativa")
    assert.equal(ruleActivateReason("draft"), "Aprove a regra antes de ativar")
    assert.equal(ruleActivateReason("archived"), "Regra inativa: histórico preservado")
  })
})

describe("J20 classificação de falhas do worker (sem valores/PII)", () => {
  it("classifica", () => {
    assert.equal(classifyFixedCommissionAccrual({ ok: true, accrued: 1 }, null), null)
    assert.equal(classifyFixedCommissionAccrual({ ok: true, accrued: 0, code: "not_fixed_origin" }, null), null)
    assert.equal(classifyFixedCommissionAccrual(null, { message: "x" }), "rpc_error")
    assert.equal(classifyFixedCommissionAccrual({ ok: false, code: "not_found" }, null), "not_found")
    assert.equal(classifyFixedCommissionAccrual({ ok: false, code: "outro" }, null), "rpc_rejected")
    assert.equal(classifyFixedCommissionAccrual("x", null), "unexpected_response")
  })
  it("serviço do worker registra só o código", () => {
    const src = read("lib/brbyte/check-first-invoice.service.ts")
    assert.match(src, /cron_record_fixed_commission_failure/)
    assert.match(src, /classifyFixedCommissionAccrual/)
  })
})

describe("J20 arquitetura da migração", () => {
  it("dedupe por oportunidade+funcionário+papel+gatilho, sem rule_id", () => {
    const m = CODE.match(/employee_commission_entitlements_one_per_trigger_uidx\s+on\s+public\.employee_commission_entitlements\s*\(([^)]*)\)/)
    assert.ok(m)
    assert.equal(m![1].replace(/\s+/g, ""), "opportunity_id,employee_id,attribution_role,trigger_kind")
  })
  it("lock unificado cron x manual; lock antigo removido", () => {
    assert.match(CODE, /igt\.commission\.opportunity:/)
    assert.ok(!CODE.includes("'igt.fixed.'"))
    assert.ok(!CODE.includes("igt.entitlement.accrue:"))
    assert.ok((CODE.match(/commission_j20_lock_opportunity\(/g) ?? []).length >= 3)
  })
  it("desativação auditada, idempotente e sem delete", () => {
    assert.match(CODE, /commission_rule_deactivated/)
    assert.ok(!/delete\s+from\s+public\.employee_commission_rules/i.test(CODE))
    assert.ok(!/update\s+public\.employee_commission_entitlements/i.test(CODE))
    assert.match(CODE, /trg_employee_commission_rules_active_no_overlap/)
    assert.match(CODE, /j20_active_overlap_remains/)
  })
  it("preflight e verify são somente leitura", () => {
    for (const f of ["supabase/preflight-employee-commission-readiness-3-1f-j20.sql", "supabase/verify-employee-commission-readiness-3-1f-j20.sql"]) {
      const s = read(f).replace(/--[^\n]*/g, "")
      assert.ok(!/\b(insert|update|delete|alter|create|drop|grant|revoke|truncate)\b\s/i.test(s.replace(/'[^']*'/g, "''")), f)
    }
  })
  it("páginas usam avisos do banco; serviço sem service role", () => {
    for (const p of ["app/admin/remuneracao/regras/page.tsx", "app/admin/remuneracao/funcionarios/page.tsx"]) {
      const s = read(p)
      assert.match(s, /<CommissionStateBanners banners=\{commissionBanners\(state/)
      assert.match(s, /loadCommissionOperationalState/)
    }
    const svc = read("lib/commission-operational/service.ts")
    assert.ok(!/service_role|SUPABASE_SERVICE_ROLE|createAdminClient/i.test(svc))
    assert.ok(!read("lib/compensation-config/contract.ts").includes("DRAFT_BANNERS"))
    assert.ok(!read("components/compensation-config/ui.tsx").includes("Comissão bloqueada"))
  })
})
