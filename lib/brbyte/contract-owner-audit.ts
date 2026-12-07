import { createHash } from "node:crypto"
import { INVOICE_EQUAL_OPER, parseOfficialCreditDate, parsePositiveIntegerPk } from "@/lib/brbyte/controllr-automation-rules"

export function documentHashPrefix(value: unknown): string | null {
  const digits = normalizeDocument(value)
  if (!digits) return null
  return createHash("sha256").update(digits).digest("hex").slice(0, 8)
}

export const OWNER_AUDIT_REFERRAL_ID = "ec9e4161-0e4e-473a-abac-daca35f0bf4a"
export const OWNER_AUDIT_CONTRACT_NUMBER = "16443"

export function buildContractNumberWhere(contractNumber: string) {
  return [
    {
      field: "contract_number",
      oper: INVOICE_EQUAL_OPER,
      value: Number(contractNumber),
    },
  ]
}

export function normalizeDocument(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null
  const digits = String(value).replace(/\D/g, "")
  if (digits.length !== 11 && digits.length !== 14) return null
  return digits
}

function digest(digits: string): string {
  return createHash("sha256").update(digits).digest("hex")
}

export function compareNormalizedDocuments(
  left: string | null,
  right: string | null
): "MATCH" | "MISMATCH" | "UNPROVEN" {
  if (!left || !right) return "UNPROVEN"
  return digest(left) === digest(right) ? "MATCH" : "MISMATCH"
}

export function clientsSameOrDifferent(
  verdict: "MATCH" | "MISMATCH" | "UNPROVEN"
): "SAME" | "DIFFERENT" | "UNPROVEN" {
  if (verdict === "MATCH") return "SAME"
  if (verdict === "MISMATCH") return "DIFFERENT"
  return "UNPROVEN"
}

export function readHolderDocument(row: Record<string, unknown>): string | null {
  return (
    normalizeDocument(row.client_doc1) ??
    normalizeDocument(row.client_doc2) ??
    normalizeDocument(row.interest_doc1)
  )
}

function contractNumberMatches(value: unknown, expected: number): boolean {
  if (typeof value === "number" && Number.isSafeInteger(value)) return value === expected
  if (typeof value !== "string") return false
  const digits = value.replace(/\D/g, "").replace(/^0+/, "")
  return digits === String(expected)
}

export function readContractIdentity(row: Record<string, unknown>, expectedNumber: number) {
  const contractPk = parsePositiveIntegerPk(row.contract_pk)
  const clientPk = parsePositiveIntegerPk(row.client_pk)
  if (!contractPk || !clientPk || !contractNumberMatches(row.contract_number, expectedNumber)) {
    return null
  }
  return {
    contractPk,
    contractNumber: expectedNumber,
    clientPk,
    contractStatus: typeof row.contract_status === "number" ? row.contract_status : null,
    contractDeleted: row.contract_deleted === true ? true : row.contract_deleted === false ? false : null,
  }
}

export function classifyContractNumberHits(input: {
  httpStatus: number | null
  total: number | null
  rows: Record<string, unknown>[]
  truncated: boolean
  expectedNumber: number
}) {
  if (input.httpStatus !== 200) {
    return { status: "http_error" as const, httpStatus: input.httpStatus, count: input.rows.length, total: input.total }
  }
  const matched = input.rows
    .map((row) => readContractIdentity(row, input.expectedNumber))
    .filter((row) => row !== null)
  if (input.truncated || (input.total != null && input.total > input.rows.length)) {
    return { status: "inconclusive" as const, httpStatus: input.httpStatus, count: input.rows.length, total: input.total }
  }
  if (input.total != null && input.total > 1) {
    return { status: "ambiguous" as const, httpStatus: input.httpStatus, count: input.rows.length, total: input.total }
  }
  if (matched.length > 1) {
    return { status: "ambiguous" as const, httpStatus: input.httpStatus, count: matched.length, total: input.total }
  }
  if (matched.length === 1 && (input.total == null || input.total === 1) && input.rows.length === 1) {
    return { status: "found" as const, httpStatus: input.httpStatus, count: 1, total: input.total, contract: matched[0] }
  }
  if (matched.length === 0 && input.rows.length === 0) {
    return { status: "none" as const, httpStatus: input.httpStatus, count: 0, total: input.total }
  }
  return { status: "inconclusive" as const, httpStatus: input.httpStatus, count: input.rows.length, total: input.total }
}

export function collectResultRows(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== "object") return []
  const root = payload as Record<string, unknown>
  const candidates = [root.results, root.data, root.rows]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter((row) => row && typeof row === "object") as Record<string, unknown>[]
    }
  }
  return []
}

export function readInterestIdentity(row: Record<string, unknown>) {
  return {
    interestPk: parsePositiveIntegerPk(row.interest_pk),
    clientPk: parsePositiveIntegerPk(row.client_pk),
  }
}

type InvoiceTech = {
  invoicePk: string | null
  invoiceCode: string | null
  contractPk: string | null
  clientPk: string | null
  documentAt: string | null
  dueAt: string | null
  creditAt: string | null
  amountDocument: string | number | null
  amountPaid: string | number | null
  deleted: boolean | null
  documentMs: number | null
}

function scalar(value: unknown): string | number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim()) return value.trim()
  return null
}

function asBool(value: unknown): boolean | null {
  if (value === true || value === false) return value
  return null
}

export function technicalInvoice(row: Record<string, unknown>): InvoiceTech {
  const documentAt = typeof row.invoice_date_document === "string" ? row.invoice_date_document : null
  const creditAt = typeof row.invoice_date_credit === "string" ? row.invoice_date_credit : null
  const documentIso = parseOfficialCreditDate(documentAt)
  return {
    invoicePk: parsePositiveIntegerPk(row.invoice_pk),
    invoiceCode: scalar(row.invoice_code) == null && scalar(row.invoice_number) == null
      ? null
      : String(scalar(row.invoice_code) ?? scalar(row.invoice_number)),
    contractPk: parsePositiveIntegerPk(row.contract_pk),
    clientPk: parsePositiveIntegerPk(row.client_pk),
    documentAt,
    dueAt: typeof row.invoice_date_due === "string" ? row.invoice_date_due : null,
    creditAt,
    amountDocument: scalar(row.invoice_amount_document),
    amountPaid: scalar(row.invoice_amount_paid),
    deleted: asBool(row.invoice_deleted),
    documentMs: documentIso ? Date.parse(documentIso) : null,
  }
}

export function orderContractInvoices(rows: Record<string, unknown>[]) {
  const technical = rows.map(technicalInvoice)
  const eligible = technical.filter((row) => row.deleted === false && row.documentMs != null && row.invoicePk)
  const ordered = [...eligible].sort((a, b) => {
    if (a.documentMs !== b.documentMs) return (a.documentMs ?? 0) - (b.documentMs ?? 0)
    return Number(a.invoicePk) - Number(b.invoicePk)
  })
  const target = technical.find((row) => row.invoicePk === "362433" || row.invoiceCode === "362433") ?? null
  const first = ordered[0] ?? null
  const firstProven = ordered.length > 0 && ordered.length === technical.filter((row) => row.deleted !== true).length
  return {
    invoices: technical.map(({ documentMs: _documentMs, ...rest }) => rest),
    orderedPk: ordered.map((row) => row.invoicePk),
    target,
    firstPk: first?.invoicePk ?? null,
    firstDocumentAt: first?.documentAt ?? null,
    firstCreditAt: first?.creditAt ?? null,
    targetIsFirst: Boolean(target && first && target.invoicePk === first.invoicePk),
    firstProven,
  }
}

export function historyPk(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { interestPk: null, clientPk: null, contractPk: null }
  }
  const row = payload as Record<string, unknown>
  return {
    interestPk: parsePositiveIntegerPk(row.interest_pk ?? row.interestPk),
    clientPk: parsePositiveIntegerPk(row.client_pk ?? row.clientPk),
    contractPk: parsePositiveIntegerPk(row.contract_pk ?? row.contractPk),
  }
}
