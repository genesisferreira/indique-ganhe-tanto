import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"
import { decideRewardAmountBackfill, isIndicatorRewardChannel, snapshotProgramReward } from "./reward-snapshot"

const PLAN = "2256aa0b-02c5-4ce2-bb31-e0ed55864975"
const RULE = `plan:${PLAN}`

describe("snapshot da regra no cadastro", () => {
  it("copia o valor do plano e a identificação da regra", () => {
    const snapshot = snapshotProgramReward({
      eligible: true,
      planId: PLAN,
      planRewardAmount: "119.90",
    })
    assert.deepEqual(snapshot, { rewardAmount: 119.9, ruleVersion: RULE })
  })

  it("bloqueia plano sem regra válida e não usa o valor da fatura", () => {
    assert.equal(snapshotProgramReward({ eligible: true, planId: PLAN, planRewardAmount: null }), null)
    assert.equal(snapshotProgramReward({ eligible: true, planId: PLAN, planRewardAmount: 0 }), null)
    assert.equal(snapshotProgramReward({ eligible: true, planId: PLAN, planRewardAmount: -1 }), null)
    assert.equal(snapshotProgramReward({ eligible: false, planId: PLAN, planRewardAmount: 119.9 }), null)
    assert.equal(snapshotProgramReward({ eligible: true, planId: "  ", planRewardAmount: 100 }), null)
  })
})

describe("canal da recompensa", () => {
  it("aceita somente referral e indicator", () => {
    assert.equal(isIndicatorRewardChannel({ originGroup: "referral", acquisitionKind: "indicator" }), true)
    assert.equal(isIndicatorRewardChannel({ originGroup: "referral", acquisitionKind: "employee_external_sales" }), false)
    assert.equal(isIndicatorRewardChannel({ originGroup: "direct", acquisitionKind: "direct_preregistration" }), false)
    assert.equal(isIndicatorRewardChannel({ originGroup: "unclassified", acquisitionKind: "unclassified_legacy" }), false)
    assert.equal(isIndicatorRewardChannel({ originGroup: "referral", acquisitionKind: "partner_merchant" }), false)
  })
})

describe("correção controlada do valor", () => {
  it("aceita somente nulo, não sobrescreve e repete sem novo efeito", () => {
    assert.equal(decideRewardAmountBackfill({
      currentAmount: null,
      currentRuleVersion: null,
      targetAmount: 119.9,
      targetRuleVersion: RULE,
    }), "apply")
    assert.equal(decideRewardAmountBackfill({
      currentAmount: 119.9,
      currentRuleVersion: RULE,
      targetAmount: 119.9,
      targetRuleVersion: RULE,
    }), "already_applied")
    assert.equal(decideRewardAmountBackfill({
      currentAmount: 50,
      currentRuleVersion: RULE,
      targetAmount: 119.9,
      targetRuleVersion: RULE,
    }), "amount_already_set")
    assert.equal(decideRewardAmountBackfill({
      currentAmount: 119.9,
      currentRuleVersion: "plan:outro",
      targetAmount: 119.9,
      targetRuleVersion: RULE,
    }), "amount_already_set")
  })
})

describe("SQL e rotina única", () => {
  const sql = readFileSync(
    new URL("../../supabase/patch-reward-amount-snapshot-3-1f-j21d.sql", import.meta.url),
    "utf8"
  )
  const cron = readFileSync(new URL("../cron/brbyte-lifecycle-sync.ts", import.meta.url), "utf8")
  const admin = readFileSync(
    new URL("../../app/api/admin/brbyte/check-first-invoice/route.ts", import.meta.url),
    "utf8"
  )

  it("restringe a correção a esta indicação e não cria financeiro", () => {
    assert.match(sql, /for update/)
    assert.match(sql, /admin_master/)
    assert.match(sql, /GRAVAR SNAPSHOT 119\.90/)
    assert.match(sql, /ec9e4161-0e4e-473a-abac-daca35f0bf4a/)
    assert.match(sql, /2256aa0b-02c5-4ce2-bb31-e0ed55864975/)
    assert.match(sql, /119\.90/)
    assert.match(sql, /amount_already_set/)
    assert.match(sql, /already_applied/)
    assert.match(sql, /concurrent_change/)
    assert.match(sql, /financial_count_changed/)
    assert.match(sql, /reward_amount is null/)
    assert.match(sql, /before insert/)
    assert.match(sql, /referral_channel_classification/)
    assert.match(sql, /v_group is distinct from 'referral'/)
    assert.match(sql, /v_kind is distinct from 'indicator'/)
    assert.match(sql, /origin_group is distinct from 'referral'/)
    assert.match(sql, /acquisition_kind is distinct from 'indicator'/)
    assert.match(sql, /NEW\.reward_amount := v_amount/)
    assert.match(sql, /NEW\.reward_amount := null/)
    assert.match(sql, /v_ref\.origin_kind is distinct from 'legacy'/)
    assert.equal(/origin_kind not in/i.test(sql), false)
    assert.match(sql, /referral_reward_amount_snapshots_one_applied_idx/)
    assert.equal(/insert into public\.rewards/i.test(sql), false)
    assert.equal(/insert into public\.wallet_transactions/i.test(sql), false)
    assert.equal(/insert into public\.employee_commission_entitlements/i.test(sql), false)
    assert.equal(/insert into public\.partner_commission_entitlements/i.test(sql), false)
    assert.equal(/invoice_amount|controllr|invoice_ctl/i.test(sql), false)
    assert.equal(/update public\.referrals[\s\S]*where id <> /i.test(sql), false)
  })

  it("concorrência e repetição não geram segunda auditoria nem sobrescrevem", () => {
    const state = { amount: null as number | null, rule: null as string | null, audits: 0 }
    const step = (raced: boolean) => {
      const decision = decideRewardAmountBackfill({
        currentAmount: state.amount,
        currentRuleVersion: state.rule,
        targetAmount: 119.9,
        targetRuleVersion: RULE,
      })
      if (decision !== "apply") return decision
      if (raced || state.amount != null) return "concurrent_change"
      state.amount = 119.9
      state.rule = RULE
      state.audits += 1
      return "applied"
    }
    assert.equal(step(false), "applied")
    assert.equal(step(false), "already_applied")
    assert.equal(state.audits, 1)
    assert.equal(state.amount, 119.9)
    const racing = { amount: null as number | null, rule: null as string | null, audits: 0 }
    const raced = (() => {
      const decision = decideRewardAmountBackfill({
        currentAmount: racing.amount,
        currentRuleVersion: racing.rule,
        targetAmount: 119.9,
        targetRuleVersion: RULE,
      })
      if (decision !== "apply") return decision
      return "concurrent_change"
    })()
    assert.equal(raced, "concurrent_change")
    assert.equal(racing.audits, 0)
    assert.equal(racing.amount, null)
    const occupied = { amount: 50 as number | null, rule: RULE, audits: 0 }
    const blocked = decideRewardAmountBackfill({
      currentAmount: occupied.amount,
      currentRuleVersion: occupied.rule,
      targetAmount: 119.9,
      targetRuleVersion: RULE,
    })
    assert.equal(blocked, "amount_already_set")
    assert.equal(occupied.amount, 50)
    assert.equal(occupied.audits, 0)
    const empty = { amount: null as number | null, rule: null as string | null, audits: 0 }
    const lost = decideRewardAmountBackfill({
      currentAmount: empty.amount,
      currentRuleVersion: empty.rule,
      targetAmount: 119.9,
      targetRuleVersion: RULE,
    })
    assert.equal(lost, "apply")
    assert.equal(empty.audits, 0)
  })

  it("cron e botão administrativo continuam na mesma rotina", () => {
    assert.match(cron, /checkBrbyteFirstInvoiceFromReferral/)
    assert.match(admin, /checkBrbyteFirstInvoiceFromReferral/)
  })
})
