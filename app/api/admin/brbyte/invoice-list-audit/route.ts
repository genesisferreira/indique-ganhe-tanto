import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { brbyteAdminLogin } from "@/lib/brbyte/admin-http"
import { getAuthorizedBrbyteAdmin } from "@/lib/brbyte/admin-api-auth"
import { getBrbyteOperationalConfig } from "@/lib/brbyte/config"
import { readInvoiceListAuditPage } from "@/lib/brbyte/invoice-list"
import { buildOfficialContractWhere } from "@/lib/brbyte/controllr-automation-rules"
import {
  buildClientInvoiceWhere,
  buildContractOnlyInvoiceWhere,
  buildContractRelationInvoiceWhere,
  buildFlatInvoiceWhere,
  buildFlatStringInvoiceWhere,
  officialInvoiceWhere,
  sanitizeContractRow,
  sanitizeInvoicePage,
} from "@/lib/brbyte/invoice-list-audit"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const PK = /^[1-9]\d{0,17}$/

export async function POST(request: NextRequest) {
  const auth = await getAuthorizedBrbyteAdmin({ requireMaster: true, request })
  if ("error" in auth) return auth.error

  let body: { clientPk?: string; contractPk?: string; mode?: string }
  try {
    body = (await request.json()) as { clientPk?: string; contractPk?: string; mode?: string }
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

  const compare = [
    ["official", officialInvoiceWhere(clientPk, contractPk), "ASC", 1],
    ["flat_equal", buildFlatInvoiceWhere(clientPk, contractPk), "ASC", 1],
    ["contract_only", buildContractOnlyInvoiceWhere(contractPk), "ASC", 1],
  ] as const
  const expand = [
    ["flat_string", buildFlatStringInvoiceWhere(clientPk, contractPk), "ASC", 1],
    ["contract_only_string", buildContractOnlyInvoiceWhere(contractPk, "string"), "ASC", 1],
    ["client_deleted", buildClientInvoiceWhere(clientPk, true), "DESC", 4],
    ["client_any", buildClientInvoiceWhere(clientPk, false), "DESC", 4],
    ["contract_relation", buildContractRelationInvoiceWhere(clientPk, contractPk), "DESC", 4],
  ] as const
  const queries = body.mode === "expand" ? expand : compare

  const pages: Record<string, ReturnType<typeof sanitizeInvoicePage>> = {}
  for (const [name, where, dir, maxPages] of queries) {
    const page = await readInvoiceListAuditPage({
      config,
      cookie: login.cookie,
      where: [...where],
      dir,
      maxPages,
    })
    pages[name] = sanitizeInvoicePage(page)
  }

  let contracts: ReturnType<typeof sanitizeInvoicePage> | null = null
  if (body.mode === "expand") {
    const page = await readInvoiceListAuditPage({
      config,
      cookie: login.cookie,
      where: buildOfficialContractWhere(clientPk),
      path: "/controllrctl/contract/list",
      sortField: "contract_number",
      dir: "ASC",
      maxPages: 1,
    })
    contracts = {
      httpStatus: page.httpStatus,
      success: page.success,
      total: page.total,
      resultCount: page.rows.length,
      pagesRead: page.pagesRead,
      truncated: page.truncated,
      rows: page.rows.slice(0, 20).map(sanitizeContractRow),
    }
  }

  return NextResponse.json({ ok: true, writes: 0, pages, contracts })
}
