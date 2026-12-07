import "server-only"

import type { OpportunityOriginator, OriginatorLoadState } from "@/lib/opportunity-originator/contract"

/**
 * 3.1F-J20R — lê originadores de funcionário/parceiro com a SESSÃO do próprio usuário (sem chave de serviço),
 * pelas RPCs autorizadas (admin: todas; comercial: só as próprias). Sem PII do cliente nos logs.
 */
type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>
}

export type OriginatorRow = { id: string; origin_kind?: string | null }
export type OriginatorLookup = {
  byId: Map<string, OpportunityOriginator>
  /** Oportunidades cuja leitura falhou (não afirmar ausência). */
  unavailable: Set<string>
}

export async function loadOpportunityOriginators(client: RpcClient, rows: OriginatorRow[]): Promise<OriginatorLookup> {
  const byId = new Map<string, OpportunityOriginator>()
  const unavailable = new Set<string>()
  const employeeIds = rows.filter((r) => r.origin_kind === "employee").map((r) => r.id)
  const partnerIds = rows.filter((r) => r.origin_kind === "partner_merchant").map((r) => r.id)
  for (let i = 0; i < employeeIds.length; i += 500) {
    const ids = employeeIds.slice(i, i + 500)
    const { data, error } = await client.rpc("list_employee_opportunity_origins", { p_opportunity_ids: ids })
    if (error || !Array.isArray(data)) {
      console.warn("[opportunity-originator]", { step: "employee_origins", code: error?.code ?? "invalid_response" })
      ids.forEach((id) => unavailable.add(id))
      continue
    }
    for (const o of data as Array<{ opportunity_id?: string; attribution_role?: string; originator_name?: string | null }>) {
      if (o.opportunity_id && o.originator_name) byId.set(o.opportunity_id, { nome: o.originator_name, tipo: "employee", papel: o.attribution_role ?? null })
    }
  }
  for (let i = 0; i < partnerIds.length; i += 500) {
    const ids = partnerIds.slice(i, i + 500)
    const { data, error } = await client.rpc("list_partner_opportunity_origins", { p_opportunity_ids: ids })
    if (error || !Array.isArray(data)) {
      console.warn("[opportunity-originator]", { step: "partner_origins", code: error?.code ?? "invalid_response" })
      ids.forEach((id) => unavailable.add(id))
      continue
    }
    for (const o of data as Array<{ opportunity_id?: string; public_display_name?: string | null }>) {
      if (o.opportunity_id && o.public_display_name) byId.set(o.opportunity_id, { nome: o.public_display_name, tipo: "partner", papel: null })
    }
  }
  return { byId, unavailable }
}

export function originatorStateFor(lookup: OriginatorLookup, row: OriginatorRow): { originador: OpportunityOriginator | null; originadorStatus: OriginatorLoadState | null } {
  if (row.origin_kind !== "employee" && row.origin_kind !== "partner_merchant") return { originador: null, originadorStatus: null }
  const found = lookup.byId.get(row.id)
  if (found) return { originador: found, originadorStatus: "ok" }
  return { originador: null, originadorStatus: lookup.unavailable.has(row.id) ? "unavailable" : "missing" }
}
