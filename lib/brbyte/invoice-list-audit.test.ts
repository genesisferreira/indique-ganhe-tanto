import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildClientInvoiceWhere,
  buildContractRelationInvoiceWhere,
  buildFlatInvoiceWhere,
  buildFlatStringInvoiceWhere,
  officialInvoiceWhere,
  sanitizeContractRow,
  sanitizeInvoiceRow,
} from "./invoice-list-audit"

describe("auditoria da listagem de faturas", () => {
  it("mantém o filtro oficial pontilhado e oferece o filtro simples equivalente", () => {
    const official = officialInvoiceWhere("9332", "9525")
    assert.equal(official[0].field, "client.client_pk")
    assert.equal(official[0].oper, 5)
    assert.equal(official[0].value, 9332)
    assert.equal(official[2].field, "invoice.contract_pk")
    assert.equal(official[4].field, "invoice_deleted")
    assert.equal(official[4].oper, 7)
    const flat = buildFlatInvoiceWhere("9332", "9525")
    assert.equal(flat[0].field, "client_pk")
    assert.equal(flat[2].field, "contract_pk")
    assert.equal(flat[2].oper, 5)
    const asText = buildFlatStringInvoiceWhere("9332", "9525")
    assert.equal(asText[0].value, "9332")
    assert.equal(asText[2].value, "9525")
    const client = buildClientInvoiceWhere("9332", true)
    assert.equal(client[0].field, "client.client_pk")
    assert.equal(client[2].field, "invoice_deleted")
    const relation = buildContractRelationInvoiceWhere("9332", "9525")
    assert.equal(relation[2].field, "contract.contract_pk")
    assert.equal(relation[2].value, 9525)
  })

  it("devolve campos técnicos e omite texto livre", () => {
    const row = sanitizeInvoiceRow({
      invoice_pk: "362433",
      contract_pk: 9525,
      invoice_date_credit: "2026-12-04 21:04:00",
      invoice_valid: false,
      invoice_deleted: false,
      client_name: "nao imprimir",
      observation: "paid",
    })
    assert.equal(row.invoice_pk.value, "362433")
    assert.equal(row.invoice_valid.value, false)
    assert.equal(row.client_name.value, undefined)
    assert.equal(row.observation.value, undefined)
    assert.equal(JSON.stringify(row).includes("nao imprimir"), false)
  })

  it("omite nome no contrato e preserva os identificadores técnicos", () => {
    const row = sanitizeContractRow({
      contract_pk: 9525,
      contract_number: "0000016443",
      contract_status: 0,
      contract_deleted: false,
      client_name: "nao imprimir",
    })
    assert.equal(row.contract_pk.value, 9525)
    assert.equal(row.contract_number.value, "0000016443")
    assert.equal(row.client_name.value, undefined)
    assert.equal(JSON.stringify(row).includes("nao imprimir"), false)
  })
})
