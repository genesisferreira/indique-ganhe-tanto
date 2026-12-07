import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { brbyteAdminLogin } from "@/lib/brbyte/admin-http"
import { getAuthorizedBrbyteAdmin } from "@/lib/brbyte/admin-api-auth"
import { getBrbyteOperationalConfig } from "@/lib/brbyte/config"
import { readInvoiceListAuditPage } from "@/lib/brbyte/invoice-list"
import {
  buildContractOnlyInvoiceWhere,
  buildFlatInvoiceWhere,
  officialInvoiceWhere,
  sanitizeInvoicePage,
} from "@/lib/brbyte/invoice-list-audit"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const PK = /^[1-9]\d{0,17}$/

export async function POST(request: NextRequest) {
  const auth = await getAuthorizedBrbyteAdmin({ requireMaster: true, request })
  if ("error" in auth) return auth.error

  let body: { clientPk?: string; contractPk?: string }
  try {
    body = (await request.json()) as { clientPk?: string; contractPk?: string }
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_payload" }, { status: 400 })
  }
  const clientPk = String(body.clientPk ?? "").trim()
  const contractPk = String(body.contractPk ?? "").trim()
  if (!PK.test(clientPk) || !PK.test(contractPk)) {
    return NextResponse.json({ ok: false, code: "invalid_pk" }, { status: 400 })
  }

  const config = getBrbyteOperationalConfig()
  if (!config) {
    return NextResponse.json({ ok: false, code: "missing_credentials" }, { status: 503 })
  }
  const login = await brbyteAdminLogin(config)
  if ("error" in login) {
    return NextResponse.json({ ok: false, code: "login_failed", httpStatus: login.httpStatus }, { status: 502 })
  }

  const queries = [
    ["official", officialInvoiceWhere(clientPk, contractPk)],
    ["flat_equal", buildFlatInvoiceWhere(clientPk, contractPk)],
    ["contract_only", buildContractOnlyInvoiceWhere(contractPk)],
  ] as const

  const pages: Record<string, ReturnType<typeof sanitizeInvoicePage>> = {}
  for (const [name, where] of queries) {
    const page = await readInvoiceListAuditPage({ config, cookie: login.cookie, where: [...where] })
    pages[name] = sanitizeInvoicePage(page)
  }

  return NextResponse.json({ ok: true, writes: 0, pages })
}
