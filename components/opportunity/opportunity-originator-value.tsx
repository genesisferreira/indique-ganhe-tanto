"use client"

import { useEffect, useState } from "react"
import {
  isEmployeeOrigin,
  isPartnerOrigin,
  originatorRoleLabel,
  originatorText,
  parseOriginatorResponse,
  type OpportunityOriginator,
  type OriginatorLoadState,
} from "@/lib/opportunity-originator/contract"

/**
 * 3.1F-J20R — mostra a originadora (funcionário/parceiro) lida no servidor com a sessão do usuário.
 * Para indicações de indicador, mostra o nome do indicador recebido por props.
 */
export function OpportunityOriginatorValue(props: {
  referralId: string
  originKind?: string | null
  acquisitionKind?: string | null
  source?: string | null
  indicadorNome?: string | null
}) {
  const needsLookup = isEmployeeOrigin(props) || isPartnerOrigin(props)
  const [state, setState] = useState<{ status: OriginatorLoadState | null; originador: OpportunityOriginator | null }>({ status: null, originador: null })

  useEffect(() => {
    if (!needsLookup || !props.referralId) return
    const controller = new AbortController()
    fetch(`/api/opportunities/${encodeURIComponent(props.referralId)}/originator`, { signal: controller.signal, cache: "no-store", credentials: "same-origin" })
      .then((res) => res.json().catch(() => null))
      .then((body) => setState(parseOriginatorResponse(body)))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "unavailable", originador: null })
      })
    return () => controller.abort()
  }, [needsLookup, props.referralId])

  if (needsLookup && state.status === null) return <span className="text-muted-foreground">Carregando…</span>
  const text = originatorText({ ...props, originador: state.originador, originadorStatus: state.status })
  const role = originatorRoleLabel(state.originador?.papel)
  return (
    <span>
      {text}
      {role ? <span className="text-muted-foreground"> ({role})</span> : null}
    </span>
  )
}
