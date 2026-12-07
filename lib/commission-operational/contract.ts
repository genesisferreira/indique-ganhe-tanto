/**
 * 3.1F-J20 — contrato PURO do estado operacional da comissão (sem Next/Supabase).
 * Os avisos refletem o banco (regras ativas, rascunhos, perfis, worker) e nunca
 * afirmam "Comissão bloqueada": o perfil de salário/benefícios não participa da
 * elegibilidade da comissão fixa.
 */
import { ROLE_LABEL, type CommissionRole } from "@/lib/compensation-config/contract"

export type OperationalStatus = "operational" | "worker_disabled" | "no_evidence" | "no_active_rule"

export const OPERATIONAL_STATUS_LABEL: Record<OperationalStatus, string> = {
  operational: "Operacional",
  worker_disabled: "Worker desativado",
  no_evidence: "Integração sem evidência",
  no_active_rule: "Nenhuma regra ativa",
}

export type CommissionOperationalState = {
  activeFixedByRole: Partial<Record<CommissionRole, number>>
  activeRuleCount: number
  draftRuleCount: number
  approvedRuleCount: number
  activeOverlapCount: number
  fixedModalityEnabled: boolean
  approvedProfileCount: number
  activeEmployeesWithoutApprovedProfile: number
  workerRecentRun: boolean
  accrualFailures7d: number
  cronConfigured: boolean
  autoFirstInvoice: boolean
}

export type BannerTone = "ok" | "info" | "warn"
export type Banner = { tone: BannerTone; text: string }

const ROLES: readonly CommissionRole[] = ["technician_originator", "external_sales_originator", "internal_sales_responsible"]

function count(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null
}

export function toCommissionOperationalState(
  raw: unknown,
  env: { cronConfigured: boolean; autoFirstInvoice: boolean }
): CommissionOperationalState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const byRoleRaw = r.activeFixedByRole
  if (!byRoleRaw || typeof byRoleRaw !== "object" || Array.isArray(byRoleRaw)) return null
  const activeFixedByRole: Partial<Record<CommissionRole, number>> = {}
  for (const [k, v] of Object.entries(byRoleRaw as Record<string, unknown>)) {
    if (!(ROLES as readonly string[]).includes(k)) return null
    const n = count(v)
    if (n === null) return null
    activeFixedByRole[k as CommissionRole] = n
  }
  const nums = ["activeRuleCount", "draftRuleCount", "approvedRuleCount", "activeOverlapCount", "approvedProfileCount", "activeEmployeesWithoutApprovedProfile", "accrualFailures7d"] as const
  const parsed: Record<string, number> = {}
  for (const k of nums) {
    const n = count(r[k])
    if (n === null) return null
    parsed[k] = n
  }
  if (typeof r.fixedModalityEnabled !== "boolean" || typeof r.workerRecentRun !== "boolean") return null
  return {
    activeFixedByRole,
    activeRuleCount: parsed.activeRuleCount,
    draftRuleCount: parsed.draftRuleCount,
    approvedRuleCount: parsed.approvedRuleCount,
    activeOverlapCount: parsed.activeOverlapCount,
    fixedModalityEnabled: r.fixedModalityEnabled,
    approvedProfileCount: parsed.approvedProfileCount,
    activeEmployeesWithoutApprovedProfile: parsed.activeEmployeesWithoutApprovedProfile,
    workerRecentRun: r.workerRecentRun,
    accrualFailures7d: parsed.accrualFailures7d,
    cronConfigured: env.cronConfigured === true,
    autoFirstInvoice: env.autoFirstInvoice === true,
  }
}

export function totalActiveFixed(s: CommissionOperationalState): number {
  return Object.values(s.activeFixedByRole).reduce((a, b) => a + (b ?? 0), 0)
}

export function deriveOperationalStatus(s: CommissionOperationalState): OperationalStatus {
  if (!s.fixedModalityEnabled || totalActiveFixed(s) === 0) return "no_active_rule"
  if (!s.cronConfigured || !s.autoFirstInvoice) return "worker_disabled"
  if (!s.workerRecentRun) return "no_evidence"
  return "operational"
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export const PROFILE_NOT_CONFIGURED = "Perfil individual de remuneração não configurado"
export const TRIGGER_BANNER = "Gatilho: primeira fatura válida gerada"
export const FIXED_OPERATIONAL_BANNER = "Comissão fixa operacional"

/** Avisos derivados do banco. `employeeWithoutProfile` só é informado na página de um funcionário. */
export function commissionBanners(
  s: CommissionOperationalState | null,
  opts: { employeeWithoutProfile?: boolean } = {}
): Banner[] {
  if (!s) return [{ tone: "warn", text: "Não foi possível consultar o estado da comissão agora." }]
  const out: Banner[] = []
  for (const role of ROLES) {
    const n = s.activeFixedByRole[role] ?? 0
    if (n > 0) out.push({ tone: "info", text: `${plural(n, "regra ativa", "regras ativas")} para ${ROLE_LABEL[role]}` })
  }
  const status = deriveOperationalStatus(s)
  if (status === "no_active_rule") {
    out.push({ tone: "warn", text: "Nenhuma regra de comissão ativa" })
    out.push({ tone: "warn", text: "Nenhuma comissão será calculada até uma regra fixa ser ativada" })
  } else {
    if (status === "operational") out.push({ tone: "ok", text: FIXED_OPERATIONAL_BANNER })
    if (status === "worker_disabled") out.push({ tone: "warn", text: "Worker desativado: a comissão fixa depende da reconciliação manual" })
    if (status === "no_evidence") out.push({ tone: "warn", text: "Integração sem evidência recente do worker: use a reconciliação manual" })
    out.push({ tone: "info", text: TRIGGER_BANNER })
  }
  if (s.draftRuleCount > 0) out.push({ tone: "info", text: plural(s.draftRuleCount, "regra em rascunho", "regras em rascunho") })
  if (s.approvedRuleCount > 0) out.push({ tone: "info", text: plural(s.approvedRuleCount, "regra aprovada aguardando ativação", "regras aprovadas aguardando ativação") })
  if (s.activeOverlapCount > 0) out.push({ tone: "warn", text: "Sobreposição de regras ativas detectada" })
  if (s.accrualFailures7d > 0) out.push({ tone: "warn", text: `${plural(s.accrualFailures7d, "falha", "falhas")} do worker de comissão nos últimos 7 dias` })
  if (opts.employeeWithoutProfile === true) {
    out.push({ tone: "info", text: `${PROFILE_NOT_CONFIGURED} (não afeta a comissão fixa)` })
  } else if (opts.employeeWithoutProfile === undefined && s.activeEmployeesWithoutApprovedProfile > 0) {
    out.push({ tone: "info", text: `${PROFILE_NOT_CONFIGURED} para ${plural(s.activeEmployeesWithoutApprovedProfile, "funcionário", "funcionários")} (não afeta a comissão fixa)` })
  }
  return out
}

/** Motivo do botão Ativar desabilitado, por estado real da versão. */
export function ruleActivateReason(status: string): string {
  if (status === "active") return "Regra ativa"
  if (status === "draft") return "Aprove a regra antes de ativar"
  if (status === "archived" || status === "superseded") return "Regra inativa: histórico preservado"
  return "Ativação disponível somente para regra aprovada"
}
export const PROFILE_ACTIVATE_REASON = "O perfil vale após a aprovação; não há ativação separada"
