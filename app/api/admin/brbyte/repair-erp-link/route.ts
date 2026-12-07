import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"
import { brbyteAdminLogin } from "@/lib/brbyte/admin-http"
import { getAuthorizedBrbyteAdmin } from "@/lib/brbyte/admin-api-auth"
import { getBrbyteOperationalConfig } from "@/lib/brbyte/config"
import { readInvoiceListAuditPage } from "@/lib/brbyte/invoice-list"
import {
  buildIndicatorFirstInvoiceCreditKey,
  buildOfficialContractWhere,
  buildOfficialInvoiceWhere,
  indicatorRuleVersion,
} from "@/lib/brbyte/controllr-automation-rules"
import {
  OWNER_AUDIT_REFERRAL_ID,
  buildContractNumberWhere,
  classifyContractNumberHits,
  clientsSameOrDifferent,
  compareNormalizedDocuments,
  documentHashPrefix,
  orderContractInvoices,
  readHolderDocument,
} from "@/lib/brbyte/contract-owner-audit"
import { createClientFromRequest } from "@/lib/supabase/server"
import { createServiceRoleClient } from "@/lib/supabase/service-role"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const CONFIRMATION = "CORRIGIR VINCULO ERP"
const REASON = "Correção de vínculo ERP comprovada por interest_pk, documento e contrato."

export async function POST(request: NextRequest) {
  const auth = await getAuthorizedBrbyteAdmin({ requireMaster: true, request })
  if ("error" in auth) return auth.error

  let body: { mode?: string; confirmation?: string }
  try {
    body = (await request.json()) as { mode?: string; confirmation?: string }
  } catch {
    return NextResponse.json({ ok: false, code: "invalid_payload" }, { status: 400 })
  }
  const execute = body.mode === "execute"
  const reconcile = body.mode === "reconcile"
  if ((execute || reconcile) && body.confirmation !== CONFIRMATION) {
    return NextResponse.json({ ok: false, code: "confirmation_required" }, { status: 400 })
  }

  const config = getBrbyteOperationalConfig()
  if (!config) return NextResponse.json({ ok: false, code: "missing_credentials" }, { status: 503 })
  const login = await brbyteAdminLogin(config)
  if ("error" in login) {
    return NextResponse.json({ ok: false, code: "login_failed" }, { status: 502 })
  }

  const contractPage = await readInvoiceListAuditPage({
    config,
    cookie: login.cookie,
    where: buildContractNumberWhere("16443"),
    path: "/controllrctl/contract/list",
    sortField: "contract_number",
    maxPages: 2,
  })
  const decision = classifyContractNumberHits({
    httpStatus: contractPage.httpStatus,
    total: contractPage.total,
    rows: contractPage.rows,
    truncated: contractPage.truncated,
    expectedNumber: 16443,
  })
  const found = decision.status === "found" ? decision.contract : null
  const foundRow = decision.status === "found" ? contractPage.rows[0] : null
  const oldContracts = await readInvoiceListAuditPage({
    config,
    cookie: login.cookie,
    where: buildOfficialContractWhere("9332"),
    path: "/controllrctl/contract/list",
    sortField: "contract_number",
    maxPages: 1,
  })
  const oldRow = oldContracts.rows.find((row) => String(row.contract_pk) === "9525") ?? null
  const db = createServiceRoleClient() as unknown as {
    from: (table: string) => {
      select: (columns: string, options?: { count?: "exact"; head?: boolean }) => {
        eq: (column: string, value: string) => Promise<{ data: Record<string, unknown> | null; count: number | null }> & {
          maybeSingle: () => Promise<{ data: Record<string, unknown> | null }>
        }
      }
    }
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: { code?: string; idempotent?: boolean } | null; error: { message: string } | null }>
  }
  const referral = await db
    .from("referrals")
    .select("id, referred_document, brbyte_id_interessado, brbyte_client_pk, brbyte_contract_pk, reward_amount, plan_id, first_invoice_paid")
    .eq("id", OWNER_AUDIT_REFERRAL_ID)
    .maybeSingle()
  const rewards = await db.from("rewards").select("id", { count: "exact", head: true }).eq("referral_id", OWNER_AUDIT_REFERRAL_ID)
  const wallet = await db.from("wallet_transactions").select("id", { count: "exact", head: true }).eq("referral_id", OWNER_AUDIT_REFERRAL_ID)
  const referralDoc = typeof referral.data?.referred_document === "string" ? referral.data.referred_document : null
  const identityMatch = compareNormalizedDocuments(referralDoc, foundRow ? readHolderDocument(foundRow) : null)
  const identityMismatch = compareNormalizedDocuments(referralDoc, oldRow ? readHolderDocument(oldRow) : null)
  const holderPrefix = documentHashPrefix(foundRow ? readHolderDocument(foundRow) : null)
  const otherPrefix = documentHashPrefix(oldRow ? readHolderDocument(oldRow) : null)

  let invoices: ReturnType<typeof orderContractInvoices> | null = null
  if (found && found.clientPk === "9350" && found.contractPk === "9543" && found.contractDeleted === false && found.contractStatus === 1) {
    const page = await readInvoiceListAuditPage({
      config,
      cookie: login.cookie,
      where: buildOfficialInvoiceWhere(found.clientPk, found.contractPk),
      dir: "ASC",
      maxPages: 8,
    })
    if (page.httpStatus === 200 && !page.truncated) invoices = orderContractInvoices(page.rows)
  }

  const proof = {
    ok: true,
    writes: 0,
    contract: found,
    identityMatch,
    identityMismatch,
    clients: clientsSameOrDifferent(compareNormalizedDocuments(
      oldRow ? readHolderDocument(oldRow) : null,
      foundRow ? readHolderDocument(foundRow) : null
    )),
    storedInterestPk: referral.data?.brbyte_id_interessado ?? null,
    storedClientPk: referral.data?.brbyte_client_pk ?? null,
    storedContractPk: referral.data?.brbyte_contract_pk ?? null,
    rewardCount: rewards.count ?? 0,
    walletCount: wallet.count ?? 0,
    firstInvoicePk: invoices?.firstPk ?? null,
    firstCreditAt: invoices?.firstCreditAt ?? null,
    secondRejected: invoices?.targetIsFirst === false,
  }

  const ready =
    found?.clientPk === "9350" &&
    found.contractPk === "9543" &&
    found.contractDeleted === false &&
    found.contractStatus === 1 &&
    identityMatch === "MATCH" &&
    identityMismatch === "MISMATCH" &&
    proof.clients === "DIFFERENT" &&
    String(proof.storedInterestPk) === "202" &&
    invoices?.firstPk === "361966" &&
    invoices.firstCreditAt === "2026-10-28 09:26:09" &&
    invoices.targetIsFirst === false &&
    holderPrefix &&
    otherPrefix

  if (!execute && !reconcile) return NextResponse.json(proof)
  if (!ready || !holderPrefix || !otherPrefix) {
    return NextResponse.json({ ...proof, ok: false, code: "proof_rejected" }, { status: 409 })
  }
  if ((rewards.count ?? 0) > 1 || (wallet.count ?? 0) > 1) {
    return NextResponse.json({ ...proof, ok: false, code: "duplicate_financial_link" }, { status: 409 })
  }
  if ((rewards.count ?? 0) > 0 || (wallet.count ?? 0) > 0) {
    if (String(proof.storedClientPk) !== "9350" || String(proof.storedContractPk) !== "9543") {
      return NextResponse.json({ ...proof, ok: false, code: "existing_financial_link" }, { status: 409 })
    }
  }

  if (reconcile) {
    if (String(proof.storedClientPk) !== "9350" || String(proof.storedContractPk) !== "9543") {
      return NextResponse.json({ ...proof, ok: false, code: "link_not_repaired" }, { status: 409 })
    }
  }

  if (!execute) {
    const creditKey = buildIndicatorFirstInvoiceCreditKey({
      referralId: OWNER_AUDIT_REFERRAL_ID,
      invoicePk: "361966",
      ruleVersion: indicatorRuleVersion({
        planId: typeof referral.data?.plan_id === "string" ? referral.data.plan_id : null,
        rewardAmount:
          typeof referral.data?.reward_amount === "number" || typeof referral.data?.reward_amount === "string"
            ? referral.data.reward_amount
            : null,
      }),
    })
    const credit = await db.rpc("mark_first_invoice_paid_from_sync", {
      p_referral_id: OWNER_AUDIT_REFERRAL_ID,
      p_paid_at: "2026-10-28T09:26:09.000Z",
      p_external_reference: creditKey,
      p_amount: null,
      p_payload: {
        source: "erp_link_repair",
        invoice_pk: "361966",
        contract_pk: "9543",
        rule_version: indicatorRuleVersion({
          planId: typeof referral.data?.plan_id === "string" ? referral.data.plan_id : null,
          rewardAmount:
            typeof referral.data?.reward_amount === "number" || typeof referral.data?.reward_amount === "string"
              ? referral.data.reward_amount
              : null,
        }),
      },
    })
    const rewardsAfter = await db.from("rewards").select("id", { count: "exact", head: true }).eq("referral_id", OWNER_AUDIT_REFERRAL_ID)
    const walletAfter = await db.from("wallet_transactions").select("id", { count: "exact", head: true }).eq("referral_id", OWNER_AUDIT_REFERRAL_ID)
    return NextResponse.json({
      ok: credit.error == null && (rewardsAfter.count ?? 0) <= 1 && (walletAfter.count ?? 0) <= 1,
      linkApplied: false,
      rewardCount: rewardsAfter.count ?? 0,
      walletCount: walletAfter.count ?? 0,
      creditCode: credit.data?.code ?? null,
      rewardAmountSource: "program_plan_rule",
      erpWrites: 0,
    })
  }

  const userDb = createClientFromRequest(request) as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: { ok?: boolean; applied?: boolean; code?: string } | null; error: { message: string } | null }>
  }
  const repair = await userDb.rpc("repair_referral_erp_link", {
    p_referral_id: OWNER_AUDIT_REFERRAL_ID,
    p_old_client_pk: "9332",
    p_old_contract_pk: "9525",
    p_new_client_pk: "9350",
    p_new_contract_pk: "9543",
    p_old_contract_number: "16425",
    p_new_contract_number: "16443",
    p_reason: REASON,
    p_confirmation: CONFIRMATION,
    p_holder_hash_prefix: holderPrefix,
    p_other_hash_prefix: otherPrefix,
  })
  if (repair.error || !repair.data || (repair.data as { ok?: boolean }).ok !== true) {
    return NextResponse.json({ ok: false, code: "repair_rejected", writes: 0 }, { status: 409 })
  }

  return NextResponse.json({
    ok: true,
    linkApplied: (repair.data as { applied?: boolean }).applied === true,
    linkCode: (repair.data as { code?: string }).code ?? null,
    rewardCount: rewards.count ?? 0,
    walletCount: wallet.count ?? 0,
    creditCode: null,
    erpWrites: 0,
  })
}
