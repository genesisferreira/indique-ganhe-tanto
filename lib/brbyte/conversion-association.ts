import { parsePositiveIntegerPk } from "@/lib/brbyte/controllr-automation-rules"
import {
  compareNormalizedDocuments,
  normalizeDocument,
  readHolderDocument,
} from "@/lib/brbyte/contract-owner-audit"

export type ConversionAssociationCode =
  | "ok"
  | "empty"
  | "ambiguous"
  | "interest_mismatch"
  | "empty_client"
  | "document_mismatch"
  | "unproven"

export type ConversionAssociationDecision = {
  ok: boolean
  code: ConversionAssociationCode
  clientPk: string | null
  interestPk: string | null
  documentVerdict: "MATCH" | "MISMATCH" | "UNPROVEN"
}

export function decideConversionAssociation(input: {
  expectedInterestPk: string
  referralDocument: unknown
  rows: Record<string, unknown>[]
}): ConversionAssociationDecision {
  const expected = parsePositiveIntegerPk(input.expectedInterestPk)
  const blocked = (
    code: ConversionAssociationCode,
    interestPk: string | null = null,
    clientPk: string | null = null,
    documentVerdict: ConversionAssociationDecision["documentVerdict"] = "UNPROVEN"
  ): ConversionAssociationDecision => ({
    ok: false,
    code,
    clientPk,
    interestPk,
    documentVerdict,
  })

  if (!expected) return blocked("unproven")
  if (input.rows.length === 0) return blocked("empty")
  if (input.rows.length > 1) return blocked("ambiguous")

  const row = input.rows[0]
  const interestPk = parsePositiveIntegerPk(row.interest_pk)
  const clientPk = parsePositiveIntegerPk(row.client_pk)
  if (interestPk !== expected) return blocked("interest_mismatch", interestPk, clientPk)
  if (!clientPk) return blocked("empty_client", interestPk, null)
  const referralDoc = normalizeDocument(input.referralDocument)
  const holderDoc = readHolderDocument(row)
  const documentVerdict = compareNormalizedDocuments(referralDoc, holderDoc)
  if (documentVerdict !== "MATCH") {
    return blocked(
      documentVerdict === "MISMATCH" ? "document_mismatch" : "unproven",
      interestPk,
      clientPk,
      documentVerdict
    )
  }
  return { ok: true, code: "ok", clientPk, interestPk, documentVerdict: "MATCH" }
}
