import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { readFileSync } from "node:fs"
import { decideConversionAssociation } from "./conversion-association"
import { orderContractInvoices } from "./contract-owner-audit"

const DOC = "90000000001"
const OTHER = "90000000002"

function row(input: { interest: number; client?: number | null; document?: string }) {
  return {
    interest_pk: input.interest,
    client_pk: input.client ?? null,
    interest_doc1: input.document ?? DOC,
  }
}

describe("associação da conversão", () => {
  it("aceita somente o interessado 202 com documento igual", () => {
    const decision = decideConversionAssociation({
      expectedInterestPk: "202",
      referralDocument: DOC,
      rows: [row({ interest: 202, client: 9350 })],
    })
    assert.equal(decision.ok, true)
    assert.equal(decision.clientPk, "9350")
  })

  it("bloqueia o interessado 190", () => {
    const decision = decideConversionAssociation({
      expectedInterestPk: "202",
      referralDocument: DOC,
      rows: [row({ interest: 190, client: 9332 })],
    })
    assert.equal(decision.ok, false)
    assert.equal(decision.code, "interest_mismatch")
  })

  it("bloqueia documento divergente, cliente vazio e mais de uma linha", () => {
    assert.equal(
      decideConversionAssociation({
        expectedInterestPk: "202",
        referralDocument: DOC,
        rows: [row({ interest: 202, client: 9350, document: OTHER })],
      }).code,
      "document_mismatch"
    )
    assert.equal(
      decideConversionAssociation({
        expectedInterestPk: "202",
        referralDocument: DOC,
        rows: [row({ interest: 202, client: null })],
      }).code,
      "empty_client"
    )
    assert.equal(
      decideConversionAssociation({
        expectedInterestPk: "202",
        referralDocument: DOC,
        rows: [row({ interest: 202, client: 9350 }), row({ interest: 202, client: 9351 })],
      }).code,
      "ambiguous"
    )
  })

  it("não escolhe a cobrança 362433 como primeira", () => {
    const ordered = orderContractInvoices([
      {
        invoice_pk: 362433,
        contract_pk: 9543,
        client_pk: 9350,
        invoice_date_document: "2026-11-04 11:08:07",
        invoice_date_credit: "2026-12-04 21:04:15",
        invoice_deleted: false,
      },
      {
        invoice_pk: 361966,
        contract_pk: 9543,
        client_pk: 9350,
        invoice_date_document: "2026-10-27 09:14:02",
        invoice_date_credit: "2026-10-28 09:26:09",
        invoice_deleted: false,
      },
    ])
    assert.equal(ordered.firstPk, "361966")
    assert.equal(ordered.targetIsFirst, false)
    assert.equal(ordered.firstCreditAt, "2026-10-28 09:26:09")
  })
})

describe("RPC de correção do vínculo", () => {
  const sql = readFileSync(
    new URL("../../supabase/patch-erp-link-repair-3-1f-j21c.sql", import.meta.url),
    "utf8"
  )

  it("exige Admin Master, trava a linha e não escreve no Controllr", () => {
    assert.match(sql, /for update/)
    assert.match(sql, /admin_master/)
    assert.match(sql, /CORRIGIR VINCULO ERP/)
    assert.match(sql, /ec9e4161-0e4e-473a-abac-daca35f0bf4a/)
    assert.equal(/controllr|invoice_ctl|brbyteAdmin/i.test(sql), false)
    assert.equal(/insert into public\.rewards/i.test(sql), false)
    assert.equal(/insert into public\.wallet/i.test(sql), false)
    assert.match(sql, /already_applied/)
    assert.match(sql, /identifier_reused/)
  })
})
