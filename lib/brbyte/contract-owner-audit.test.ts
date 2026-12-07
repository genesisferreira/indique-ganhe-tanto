import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildContractNumberWhere,
  classifyContractNumberHits,
  clientsSameOrDifferent,
  compareNormalizedDocuments,
  orderContractInvoices,
  readHolderDocument,
} from "./contract-owner-audit"

const LEFT = "90000000001"
const RIGHT = "90000000002"

describe("auditoria do titular do contrato", () => {
  it("filtra pelo contract_number e não pelo contract_pk", () => {
    const where = buildContractNumberWhere("16443")
    assert.equal(where[0].field, "contract_number")
    assert.equal(where[0].oper, 5)
    assert.equal(where[0].value, 16443)
    assert.equal(JSON.stringify(where).includes("contract_pk"), false)
  })

  it("um único contrato com o número pedido é encontrado", () => {
    const decision = classifyContractNumberHits({
      httpStatus: 200,
      total: 1,
      truncated: false,
      expectedNumber: 16443,
      rows: [{ contract_pk: 88001, contract_number: 16443, client_pk: 77001, contract_status: 0, contract_deleted: false }],
    })
    assert.equal(decision.status, "found")
    if (decision.status === "found") {
      assert.equal(decision.contract.contractPk, "88001")
      assert.equal(decision.contract.clientPk, "77001")
    }
  })

  it("mais de um contrato para por ambiguidade", () => {
    const decision = classifyContractNumberHits({
      httpStatus: 200,
      total: 2,
      truncated: false,
      expectedNumber: 16443,
      rows: [
        { contract_pk: 1, contract_number: 16443, client_pk: 2, contract_status: 0, contract_deleted: false },
        { contract_pk: 3, contract_number: 16443, client_pk: 4, contract_status: 0, contract_deleted: false },
      ],
    })
    assert.equal(decision.status, "ambiguous")
  })

  it("compara documentos por hash e não devolve o valor", () => {
    assert.equal(compareNormalizedDocuments(LEFT, LEFT), "MATCH")
    assert.equal(compareNormalizedDocuments(LEFT, RIGHT), "MISMATCH")
    assert.equal(compareNormalizedDocuments(null, LEFT), "UNPROVEN")
    assert.equal(clientsSameOrDifferent("MATCH"), "SAME")
    assert.equal(clientsSameOrDifferent("MISMATCH"), "DIFFERENT")
    const row = { client_doc1: LEFT, client_name: "nao imprimir" }
    const report = {
      documentCompared: compareNormalizedDocuments(readHolderDocument(row), LEFT),
    }
    assert.equal(report.documentCompared, "MATCH")
    assert.equal(JSON.stringify(report).includes(LEFT), false)
    assert.equal(JSON.stringify(report).includes("nao imprimir"), false)
  })

  it("ordena a primeira fatura pela emissão e pelo pk", () => {
    const ordered = orderContractInvoices([
      {
        invoice_pk: 362433,
        invoice_code: 362433,
        contract_pk: 88001,
        client_pk: 77001,
        invoice_date_document: "2026-11-04 11:08:00",
        invoice_date_due: "2026-11-20 00:00:00",
        invoice_date_credit: "2026-12-04 21:04:00",
        invoice_amount_document: "84.26",
        invoice_amount_paid: "86.24",
        invoice_deleted: false,
      },
      {
        invoice_pk: 100,
        contract_pk: 88001,
        client_pk: 77001,
        invoice_date_document: "2026-10-01 00:00:00",
        invoice_date_credit: null,
        invoice_deleted: false,
      },
    ])
    assert.equal(ordered.firstPk, "100")
    assert.equal(ordered.targetIsFirst, false)
    assert.equal(ordered.target?.creditAt, "2026-12-04 21:04:00")
  })
})
