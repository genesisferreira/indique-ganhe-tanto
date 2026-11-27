import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { loadOpportunityOriginators, originatorStateFor } from "@/lib/opportunity-originator/server"

/**
 * 3.1F-J20R — originador(a) de UMA oportunidade para os detalhes (admin e comercial).
 * Sessão do próprio usuário (cookies; getUser validado no Auth); RLS e RPCs autorizadas decidem o acesso.
 * Somente leitura. Sem chave de serviço. Resposta sem PII do cliente.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NO_STORE = { "Cache-Control": "no-store" }

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params
  if (!UUID_RE.test(id ?? "")) return NextResponse.json({ ok: false, code: "invalid_id" }, { status: 400, headers: NO_STORE })
  const supabase = await createClient()
  const { data: auth, error: authError } = await supabase.auth.getUser()
  if (authError || !auth?.user) return NextResponse.json({ ok: false, code: "unauthenticated" }, { status: 401, headers: NO_STORE })
  const { data: row, error } = await supabase.from("referrals").select("id, origin_kind").eq("id", id).maybeSingle()
  if (error) return NextResponse.json({ ok: false, code: "unavailable" }, { status: 502, headers: NO_STORE })
  if (!row) return NextResponse.json({ ok: false, code: "not_found" }, { status: 404, headers: NO_STORE })
  const r = row as { id: string; origin_kind: string | null }
  if (r.origin_kind !== "employee" && r.origin_kind !== "partner_merchant") {
    return NextResponse.json({ ok: true, status: "not_applicable", originador: null }, { headers: NO_STORE })
  }
  const lookup = await loadOpportunityOriginators(supabase as unknown as Parameters<typeof loadOpportunityOriginators>[0], [r])
  const state = originatorStateFor(lookup, r)
  if (state.originadorStatus === "unavailable") return NextResponse.json({ ok: false, code: "unavailable" }, { status: 502, headers: NO_STORE })
  return NextResponse.json({ ok: true, status: state.originadorStatus, originador: state.originador }, { headers: NO_STORE })
}
