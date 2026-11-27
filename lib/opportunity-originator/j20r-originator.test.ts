import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"
import {
  NO_ORIGINATOR,
  ORIGINATOR_MISSING,
  ORIGINATOR_UNAVAILABLE,
  originatorFieldLabel,
  originatorText,
  parseOriginatorResponse,
} from "@/lib/opportunity-originator/contract"

const root = process.cwd()
const read = (rel: string) => readFileSync(join(root, rel), "utf8")

describe("J20R exibição do originador", () => {
  it("venda externa mostra a originadora, nunca 'Sem originador'", () => {
    const base = { originKind: "employee", acquisitionKind: "employee_external_sales", source: "employee_sales_opportunity" }
    assert.equal(originatorText({ ...base, originador: { nome: "Bruna", tipo: "employee", papel: "external_sales_originator" }, originadorStatus: "ok" }), "Bruna")
    assert.equal(originatorText({ ...base, originadorStatus: "unavailable" }), ORIGINATOR_UNAVAILABLE)
    assert.equal(originatorText({ ...base, originadorStatus: "missing" }), ORIGINATOR_MISSING)
    assert.equal(originatorText({ ...base }), ORIGINATOR_UNAVAILABLE)
    assert.equal(originatorText({ acquisitionKind: "employee_external_sales" }), ORIGINATOR_UNAVAILABLE)
    assert.equal(originatorFieldLabel(base), "Originador(a)")
  })
  it("técnico e parceiro seguem a mesma regra", () => {
    assert.equal(originatorText({ acquisitionKind: "employee_technician", originador: { nome: "Tec", tipo: "employee" }, originadorStatus: "ok" }), "Tec")
    assert.equal(originatorText({ originKind: "partner_merchant", originadorStatus: "unavailable" }), ORIGINATOR_UNAVAILABLE)
    assert.equal(originatorText({ source: "partner_merchant_referral", originador: { nome: "Padaria", tipo: "partner" }, originadorStatus: "ok" }), "Padaria")
    assert.equal(originatorFieldLabel({ originKind: "partner_merchant" }), "Comércio parceiro")
  })
  it("indicador e captação direta preservam o comportamento anterior", () => {
    assert.equal(originatorText({ originKind: "indicator", indicadorNome: "Fulano" }), "Fulano")
    assert.equal(originatorText({ originKind: "web_preregistration", acquisitionKind: "direct_preregistration" }), NO_ORIGINATOR)
  })
  it("parser da rota é estrito", () => {
    assert.deepEqual(parseOriginatorResponse({ ok: true, status: "ok", originador: { nome: "Bruna", tipo: "employee", papel: "external_sales_originator" } }).status, "ok")
    assert.equal(parseOriginatorResponse({ ok: true, status: "missing", originador: null }).status, "missing")
    assert.equal(parseOriginatorResponse({ ok: false }).status, "unavailable")
    assert.equal(parseOriginatorResponse(null).status, "unavailable")
    assert.equal(parseOriginatorResponse({ ok: true, status: "ok", originador: { nome: "", tipo: "employee" } }).status, "unavailable")
    assert.equal(parseOriginatorResponse({ ok: true, status: "ok", originador: { nome: "X", tipo: "hacker" } }).status, "unavailable")
  })
})

describe("J20R arquitetura", () => {
  it("lista admin lê a atribuição pelas RPCs autorizadas, sem service_role", () => {
    const api = read("lib/admin-legacy/admin-list-api.ts")
    assert.match(api, /loadOpportunityOriginators/)
    assert.match(api, /originKind: row\.origin_kind/)
    const srv = read("lib/opportunity-originator/server.ts")
    assert.match(srv, /list_employee_opportunity_origins/)
    assert.match(srv, /list_partner_opportunity_origins/)
    assert.ok(!/service_role|createServiceRoleClient|SUPABASE_SERVICE_ROLE/.test(srv))
    const route = read("app/api/opportunities/[id]/originator/route.ts")
    assert.match(route, /auth\.getUser\(\)/)
    assert.ok(!/service_role|createServiceRoleClient|SUPABASE_SERVICE_ROLE/.test(route))
    assert.ok(!/referred_name|referred_phone|referred_document/.test(route))
  })
  it("telas não fixam 'Sem originador' para funcionário/parceiro", () => {
    const list = read("app/admin/indicacoes/page.tsx")
    assert.ok(!list.includes('indicacao.indicador?.nome ?? "Sem originador"'))
    assert.match(list, /originatorText\(/)
    assert.match(read("app/admin/indicacoes/[id]/page.tsx"), /OpportunityOriginatorValue/)
    assert.match(read("app/comercial/leads/[id]/page.tsx"), /OpportunityOriginatorValue/)
  })
  it("migração é aditiva, prospectiva e diferida", () => {
    const sql = read("supabase/patch-opportunity-originator-integrity-3-1f-j20r.sql").replace(/--[^\n]*/g, "")
    assert.match(sql, /create constraint trigger trg_referrals_require_originator/)
    assert.match(sql, /deferrable initially deferred/)
    assert.match(sql, /after insert or update of origin_kind on public\.referrals/)
    assert.ok(!/\bupdate\s+public\.\w+\s+set\b/i.test(sql))
    assert.ok(!/\bdelete\s+from\b/i.test(sql))
    for (const f of ["supabase/preflight-opportunity-originator-integrity-3-1f-j20r.sql", "supabase/verify-opportunity-originator-integrity-3-1f-j20r.sql"]) {
      const s = read(f).replace(/--[^\n]*/g, "").replace(/'[^']*'/g, "''")
      assert.ok(!/\b(insert|update|delete|alter|create|drop|grant|revoke|truncate)\b\s/i.test(s), f)
    }
  })
})
