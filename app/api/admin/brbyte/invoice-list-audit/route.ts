import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { brbyteAdminLogin, brbyteAdminPostForm } from "@/lib/brbyte/admin-http"
import { getAuthorizedBrbyteAdmin } from "@/lib/brbyte/admin-api-auth"
import { getBrbyteOperationalConfig } from "@/lib/brbyte/config"
import { readInvoiceListAuditPage } from "@/lib/brbyte/invoice-list"
import { buildOfficialContractWhere, buildOfficialInvoiceWhere } from "@/lib/brbyte/controllr-automation-rules"
import { createServiceRoleClient } from "@/lib/supabase/service-role"
import {
  OWNER_AUDIT_CONTRACT_NUMBER,
  OWNER_AUDIT_REFERRAL_ID,
  buildContractNumberWhere,
  classifyContractNumberHits,
  clientsSameOrDifferent,
  collectResultRows,
  compareNormalizedDocuments,
  historyPk,
  normalizeDocument,
  orderContractInvoices,
  readHolderDocument,
  readInterestIdentity,
} from "@/lib/brbyte/contract-owner-audit"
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

  let body: { clientPk?: string; contractPk?: string; mode?: string; referralId?: string; contractNumber?: string }
  try {
    body = (await request.json()) as {
      clientPk?: string
      contractPk?: string
      mode?: string
      referralId?: string
      contractNumber?: string
    }
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_payload" }, { status: 400 })
  }
  if (body.mode === "owner") {
    if (body.referralId !== OWNER_AUDIT_REFERRAL_ID || body.contractNumber !== OWNER_AUDIT_CONTRACT_NUMBER) {
      return NextResponse.json({ ok: false, code: "audit_scope" }, { status: 400 })
    }
    const config = getBrbyteOperationalConfig()
    if (!config) {
      return NextResponse.json({ ok: false, code: "missing_credentials" }, { status: 503 })
    }
    const login = await brbyteAdminLogin(config)
    if ("error" in login) {
      return NextResponse.json({ ok: false, code: "login_failed", httpStatus: login.httpStatus }, { status: 502 })
    }
    const contractPage = await readInvoiceListAuditPage({
      config,
      cookie: login.cookie,
      where: buildContractNumberWhere(OWNER_AUDIT_CONTRACT_NUMBER),
      path: "/controllrctl/contract/list",
      sortField: "contract_number",
      dir: "ASC",
      maxPages: 2,
    })
    const decision = classifyContractNumberHits({
      httpStatus: contractPage.httpStatus,
      total: contractPage.total,
      rows: contractPage.rows,
      truncated: contractPage.truncated,
      expectedNumber: Number(OWNER_AUDIT_CONTRACT_NUMBER),
    })
    const foundRow = decision.status === "found" ? contractPage.rows[0] : null
    const crmContracts = await readInvoiceListAuditPage({
      config,
      cookie: login.cookie,
      where: buildOfficialContractWhere("9332"),
      path: "/controllrctl/contract/list",
      sortField: "contract_number",
      dir: "ASC",
      maxPages: 2,
    })
    const crmRow = crmContracts.rows.find((row) => String(row.contract_pk) === "9525") ?? null
    const interest = await brbyteAdminPostForm(config, login.cookie, "/controllrctl/client_interest/list", {
      where: JSON.stringify([{ field: "interest_pk", oper: 5, value: 202 }]),
      page: "1",
      start: "0",
      limit: "15",
      sort: "interest_pk",
      dir: "ASC",
    })
    const interestRows = interest.ok ? collectResultRows(interest.json) : []
    const interestIds = interestRows.slice(0, 5).map(readInterestIdentity)
    const db = createServiceRoleClient() as unknown as {
      from: (table: string) => {
        select: (columns: string) => {
          eq: (column: string, value: string) => {
            maybeSingle: () => Promise<{ data: Record<string, unknown> | null }>
            order: (column: string, options: { ascending: boolean }) => {
              limit: (count: number) => Promise<{ data: Record<string, unknown>[] | null }>
            }
          }
        }
      }
    }
    const referral = await db
      .from("referrals")
      .select("id, referred_document, brbyte_id_interessado, brbyte_client_pk, brbyte_contract_pk")
      .eq("id", OWNER_AUDIT_REFERRAL_ID)
      .maybeSingle()
    const history = await db
      .from("brbyte_referral_history")
      .select("phase, endpoint, http_status, payload, created_at")
      .eq("referral_id", OWNER_AUDIT_REFERRAL_ID)
      .order("created_at", { ascending: true })
      .limit(20)
    const referralDoc = normalizeDocument(referral.data?.referred_document)
    const client9332Doc = crmRow ? readHolderDocument(crmRow) : null
    const contractDoc = foundRow ? readHolderDocument(foundRow) : null
    const referralToClient = compareNormalizedDocuments(referralDoc, client9332Doc)
    const referralToContract = compareNormalizedDocuments(referralDoc, contractDoc)
    const clientToContract = compareNormalizedDocuments(client9332Doc, contractDoc)
    let invoices: ReturnType<typeof orderContractInvoices> | null = null
    const invoiceQueries: Array<{ name: string; httpStatus: number | null; total: number | null; count: number; truncated: boolean }> = []
    if (decision.status === "found") {
      const official = await readInvoiceListAuditPage({
        config,
        cookie: login.cookie,
        where: buildOfficialInvoiceWhere(decision.contract.clientPk, decision.contract.contractPk),
        dir: "ASC",
        maxPages: 8,
      })
      const pages = [{ name: "official_pk", page: official }]
      if (official.httpStatus !== 200 || official.rows.length === 0 || official.truncated) {
        pages.push({
          name: "contract_number",
          page: await readInvoiceListAuditPage({
            config,
            cookie: login.cookie,
            where: buildContractNumberWhere(OWNER_AUDIT_CONTRACT_NUMBER),
            dir: "ASC",
            maxPages: 8,
          }),
        })
      }
      for (const item of pages) {
        invoiceQueries.push({
          name: item.name,
          httpStatus: item.page.httpStatus,
          total: item.page.total,
          count: item.page.rows.length,
          truncated: item.page.truncated,
        })
      }
      const usable = [...pages].reverse().find((item) => item.page.httpStatus === 200 && !item.page.truncated)
      if (usable) invoices = orderContractInvoices(usable.page.rows)
    }
    const historyRows = (history.data ?? []).map((row) => ({
      phase: typeof row.phase === "string" ? row.phase : null,
      endpoint: typeof row.endpoint === "string" ? row.endpoint : null,
      httpStatus: typeof row.http_status === "number" ? row.http_status : null,
      createdAt: typeof row.created_at === "string" ? row.created_at : null,
      ...historyPk(row.payload),
    }))
    return NextResponse.json({
      ok: true,
      writes: 0,
      contractSearch: decision,
      crmContractCount: crmContracts.rows.length,
      crmContractTotal: crmContracts.total,
      crmContractTruncated: crmContracts.truncated,
      crmContractHttp: crmContracts.httpStatus,
      interestHttp: interest.status,
      interestCount: interestRows.length,
      interestIds,
      storedInterestPk: referral.data?.brbyte_id_interessado == null ? null : String(referral.data.brbyte_id_interessado),
      storedClientPk: referral.data?.brbyte_client_pk == null ? null : String(referral.data.brbyte_client_pk),
      storedContractPk: referral.data?.brbyte_contract_pk == null ? null : String(referral.data.brbyte_contract_pk),
      referralToClient9332: referralToClient,
      referralToContractClient: referralToContract,
      clientsSameOrDifferent: clientsSameOrDifferent(clientToContract),
      history: historyRows,
      invoiceQueries,
      invoices,
    })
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
