import { buildOfficialInvoiceWhere, INVOICE_EQUAL_OPER, INVOICE_IS_OPER } from "@/lib/brbyte/controllr-automation-rules"

const VALUE_KEYS = new Set([
  "invoice_pk",
  "contract_pk",
  "client_pk",
  "client.client_pk",
  "invoice.contract_pk",
  "invoice_code",
  "invoice_number",
  "invoice_date_document",
  "invoice_date",
  "invoice_date_issue",
  "invoice_date_due",
  "invoice_date_credit",
  "invoice_amount_document",
  "invoice_amount",
  "invoice_amount_paid",
  "invoice_deleted",
  "invoice_valid",
  "invoice_msg",
])

export function buildFlatInvoiceWhere(clientPk: string, contractPk: string) {
  return [
    { field: "client_pk", oper: INVOICE_EQUAL_OPER, value: Number(clientPk) },
    { field: "AND" },
    { field: "contract_pk", oper: INVOICE_EQUAL_OPER, value: Number(contractPk) },
    { field: "AND" },
    { field: "invoice_deleted", oper: INVOICE_IS_OPER, value: false },
  ]
}

export function buildContractOnlyInvoiceWhere(
  contractPk: string,
  valueMode: "number" | "string" = "number"
) {
  return [
    {
      field: "contract_pk",
      oper: INVOICE_EQUAL_OPER,
      value: valueMode === "string" ? contractPk : Number(contractPk),
    },
    { field: "AND" },
    { field: "invoice_deleted", oper: INVOICE_IS_OPER, value: false },
  ]
}

export function buildFlatStringInvoiceWhere(clientPk: string, contractPk: string) {
  return [
    { field: "client_pk", oper: INVOICE_EQUAL_OPER, value: clientPk },
    { field: "AND" },
    { field: "contract_pk", oper: INVOICE_EQUAL_OPER, value: contractPk },
    { field: "AND" },
    { field: "invoice_deleted", oper: INVOICE_IS_OPER, value: false },
  ]
}

export function buildClientInvoiceWhere(clientPk: string, includeDeleted: boolean) {
  const client = { field: "client.client_pk", oper: INVOICE_EQUAL_OPER, value: Number(clientPk) }
  if (!includeDeleted) return [client]
  return [
    client,
    { field: "AND" },
    { field: "invoice_deleted", oper: INVOICE_IS_OPER, value: false },
  ]
}

export function buildContractRelationInvoiceWhere(clientPk: string, contractPk: string) {
  return [
    { field: "client.client_pk", oper: INVOICE_EQUAL_OPER, value: Number(clientPk) },
    { field: "AND" },
    { field: "contract.contract_pk", oper: INVOICE_EQUAL_OPER, value: Number(contractPk) },
    { field: "AND" },
    { field: "invoice_deleted", oper: INVOICE_IS_OPER, value: false },
  ]
}

export function officialInvoiceWhere(clientPk: string, contractPk: string) {
  return buildOfficialInvoiceWhere(clientPk, contractPk)
}

function valueType(value: unknown): string {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value
}

function allowValue(key: string, value: unknown): boolean {
  if (VALUE_KEYS.has(key)) return true
  if (/propor|prorat|parcel|installment|portion/i.test(key)) {
    return typeof value === "boolean" || typeof value === "number" || value === null
  }
  return false
}

export function sanitizeInvoiceRow(row: Record<string, unknown>) {
  const fields: Record<string, { type: string; value?: unknown }> = {}
  for (const [key, value] of Object.entries(row)) {
    const type = valueType(value)
    if (allowValue(key, value)) {
      fields[key] = { type, value: type === "object" ? undefined : value }
      if (type === "object" && value && typeof value === "object") {
        const nested = value as Record<string, unknown>
        fields[key] = {
          type,
          value: {
            keys: Object.keys(nested).slice(0, 12),
            client_pk: nested.client_pk ?? null,
            contract_pk: nested.contract_pk ?? null,
          },
        }
      }
    } else {
      fields[key] = { type }
    }
  }
  return fields
}

const CONTRACT_VALUE_KEYS = new Set([
  "contract_pk",
  "client_pk",
  "client.client_pk",
  "contract_status",
  "contract_deleted",
  "contract_number",
])

export function sanitizeContractRow(row: Record<string, unknown>) {
  const fields: Record<string, { type: string; value?: unknown }> = {}
  for (const [key, value] of Object.entries(row)) {
    const type = valueType(value)
    if (CONTRACT_VALUE_KEYS.has(key) && type !== "object") {
      fields[key] = { type, value }
    } else {
      fields[key] = { type }
    }
  }
  return fields
}

export function sanitizeInvoicePage(input: {
  httpStatus: number | null
  success: boolean | null
  total: number | null
  rows: Record<string, unknown>[]
  pagesRead?: number
  truncated?: boolean
}) {
  const limited = input.rows.slice(0, 40)
  return {
    httpStatus: input.httpStatus,
    success: input.success,
    total: input.total,
    resultCount: input.rows.length,
    pagesRead: input.pagesRead ?? 1,
    truncated: Boolean(input.truncated) || input.rows.length > limited.length,
    rows: limited.map(sanitizeInvoiceRow),
  }
}
