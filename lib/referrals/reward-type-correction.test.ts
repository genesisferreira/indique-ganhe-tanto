import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

const sql = readFileSync(
  new URL("../../supabase/patch-reward-type-pix-3-1f-j21d.sql", import.meta.url),
  "utf8"
)
const schema = readFileSync(new URL("../../supabase/schema.sql", import.meta.url), "utf8")

describe("correção exclusiva do tipo para PIX", () => {
  it("aceita somente o enum pix e a confirmação desta indicação", () => {
    assert.match(schema, /create type public\.reward_type as enum \('pix', 'desconto_fatura'\)/)
    assert.match(sql, /to_reward_type = 'pix'/)
    assert.match(sql, /CORRIGIR TIPO PIX/)
    assert.match(sql, /ec9e4161-0e4e-473a-abac-daca35f0bf4a/)
    assert.match(sql, /reward_type = 'pix'::public\.reward_type/)
    assert.match(sql, /reward_type::text = 'desconto_fatura'/)
    assert.match(sql, /reward_type::text = 'pix'/)
    assert.match(sql, /for update/)
    assert.match(sql, /admin_master/)
    assert.match(sql, /auth\.uid\(\)/)
    assert.match(sql, /119\.90/)
    assert.match(sql, /plan:2256aa0b-02c5-4ce2-bb31-e0ed55864975/)
    assert.match(sql, /brbyte_id_interessado is distinct from '202'/)
    assert.match(sql, /brbyte_client_pk is distinct from '9350'/)
    assert.match(sql, /brbyte_contract_pk is distinct from '9543'/)
    assert.match(sql, /origin_kind is distinct from 'legacy'/)
    assert.match(sql, /origin_group is distinct from 'referral'/)
    assert.match(sql, /acquisition_kind is distinct from 'indicator'/)
    assert.match(sql, /already_applied/)
    assert.match(sql, /financial_already_present/)
    assert.match(sql, /concurrent_change/)
    assert.match(sql, /scope_rejected/)
    assert.match(sql, /forbidden/)
    assert.match(sql, /from public\.payments/)
    assert.equal(/pix_keys|key_value/i.test(sql), false)
    assert.equal(/insert into public\.rewards/i.test(sql), false)
    assert.equal(/insert into public\.wallet_transactions/i.test(sql), false)
    assert.equal(/insert into public\.payments/i.test(sql), false)
    assert.equal(/insert into public\.employee_commission_entitlements/i.test(sql), false)
    assert.equal(/insert into public\.partner_commission_entitlements/i.test(sql), false)
    assert.equal(/controllr|invoice_amount|split|transfer/i.test(sql), false)
    assert.equal(/set reward_amount|set reward_rule_version/i.test(sql), false)
  })
})
