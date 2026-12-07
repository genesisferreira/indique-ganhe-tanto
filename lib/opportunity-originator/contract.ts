/**
 * 3.1F-J20R — contrato PURO de exibição do originador de uma oportunidade.
 *
 * Causa raiz do "Sem originador" para venda de funcionário: as telas liam apenas
 * `referrals.indicator_profile_id` (indicador). Em oportunidades de funcionário/parceiro esse campo é
 * nulo por desenho; a originadora fica em `sales_opportunity_attributions` (funcionário) ou
 * `partner_merchant_attributions` (parceiro) e é lida pelas RPCs autorizadas
 * `list_employee_opportunity_origins` / `list_partner_opportunity_origins`.
 *
 * Regras: nunca exibir "Sem originador" para origem de funcionário/parceiro; se a leitura falhar,
 * dizer que não foi possível carregar (fail-closed, sem afirmar ausência).
 */

export type OriginatorKind = "employee" | "partner"
export type OpportunityOriginator = { nome: string; tipo: OriginatorKind; papel?: string | null }
export type OriginatorLoadState = "ok" | "missing" | "unavailable"

export const NO_ORIGINATOR = "Sem originador"
export const ORIGINATOR_UNAVAILABLE = "Originador não carregado"
export const ORIGINATOR_MISSING = "Atribuição de originador ausente"

const EMPLOYEE_KINDS = new Set(["employee_external_sales", "employee_technician"])

export function isEmployeeOrigin(input: { originKind?: string | null; acquisitionKind?: string | null; source?: string | null }): boolean {
  return input.originKind === "employee" || EMPLOYEE_KINDS.has(input.acquisitionKind ?? "") || input.source === "employee_sales_opportunity"
}

export function isPartnerOrigin(input: { originKind?: string | null; acquisitionKind?: string | null; source?: string | null }): boolean {
  return input.originKind === "partner_merchant" || input.acquisitionKind === "partner_merchant" || input.source === "partner_merchant_referral"
}

export function originatorRoleLabel(papel: string | null | undefined): string | null {
  if (papel === "external_sales_originator") return "Vendedor externo"
  if (papel === "technician_originator") return "Técnico"
  return null
}

/** Texto do originador para lista/detalhe. `indicadorNome` só vale para indicações de indicador. */
export function originatorText(input: {
  originKind?: string | null
  acquisitionKind?: string | null
  source?: string | null
  originador?: OpportunityOriginator | null
  originadorStatus?: OriginatorLoadState | null
  indicadorNome?: string | null
}): string {
  const employee = isEmployeeOrigin(input)
  const partner = !employee && isPartnerOrigin(input)
  if (employee || partner) {
    const nome = input.originador?.nome?.trim()
    if (nome) return nome
    if (input.originadorStatus === "missing") return ORIGINATOR_MISSING
    return ORIGINATOR_UNAVAILABLE
  }
  const indicador = input.indicadorNome?.trim()
  return indicador || NO_ORIGINATOR
}

/** Rótulo do campo no detalhe. */
export function originatorFieldLabel(input: { originKind?: string | null; acquisitionKind?: string | null; source?: string | null }): string {
  if (isEmployeeOrigin(input)) return "Originador(a)"
  if (isPartnerOrigin(input)) return "Comércio parceiro"
  return "Indicador"
}

/** Parser estrito da resposta de /api/opportunities/[id]/originator. */
export function parseOriginatorResponse(raw: unknown): { status: OriginatorLoadState; originador: OpportunityOriginator | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { status: "unavailable", originador: null }
  const r = raw as Record<string, unknown>
  if (r.ok !== true) return { status: "unavailable", originador: null }
  if (r.status === "missing") return { status: "missing", originador: null }
  const o = r.originador as Record<string, unknown> | null | undefined
  if (r.status !== "ok" || !o || typeof o.nome !== "string" || !o.nome.trim() || (o.tipo !== "employee" && o.tipo !== "partner")) {
    return { status: "unavailable", originador: null }
  }
  return { status: "ok", originador: { nome: o.nome, tipo: o.tipo, papel: typeof o.papel === "string" ? o.papel : null } }
}
