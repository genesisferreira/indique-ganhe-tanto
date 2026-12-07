import "server-only"

import { createClient } from "@/lib/supabase/server"
import { isCronSecretConfigured } from "@/lib/cron/auth"
import { isBrbyteAutoCheckFirstInvoiceEnabled } from "@/lib/brbyte/config"
import { toCommissionOperationalState, type CommissionOperationalState } from "@/lib/commission-operational/contract"

/**
 * 3.1F-J20 — estado operacional lido no servidor com a SESSÃO do usuário (sem service role).
 * A autorização é refeita no banco (finance_admin_actor_role). Uma RPC por carregamento.
 */
export const OPERATIONAL_STATE_RPC = "admin_commission_operational_state" as const

type RpcClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string } | null }>
}

export async function loadCommissionOperationalState(): Promise<CommissionOperationalState | null> {
  try {
    const supabase = (await createClient()) as unknown as RpcClient
    const { data, error } = await supabase.rpc(OPERATIONAL_STATE_RPC, {})
    if (error) {
      console.warn("[commission-operational] read_unavailable", { code: error.code ?? null })
      return null
    }
    return toCommissionOperationalState(data, {
      cronConfigured: isCronSecretConfigured(),
      autoFirstInvoice: isBrbyteAutoCheckFirstInvoiceEnabled(),
    })
  } catch {
    console.warn("[commission-operational] read_unavailable", { code: null })
    return null
  }
}
