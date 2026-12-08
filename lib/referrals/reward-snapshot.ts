import { indicatorRuleVersion } from "@/lib/brbyte/controllr-automation-rules"

/**
 * Snapshot imutável da regra do plano no cadastro da indicação elegível.
 * O valor da fatura não entra neste cálculo.
 */
export function snapshotProgramReward(input: {
  eligible: boolean
  planId?: string | null
  planRewardAmount?: unknown
}): { rewardAmount: number; ruleVersion: string } | null {
  if (!input.eligible) return null
  const planId = input.planId?.trim()
  if (!planId) return null
  const amount = typeof input.planRewardAmount === "number"
    ? input.planRewardAmount
    : typeof input.planRewardAmount === "string" && input.planRewardAmount.trim()
      ? Number(input.planRewardAmount)
      : Number.NaN
  if (!Number.isFinite(amount) || amount <= 0) return null
  const rewardAmount = Math.round(amount * 100) / 100
  return {
    rewardAmount,
    ruleVersion: indicatorRuleVersion({ planId, rewardAmount }),
  }
}

/** Canal comercial do snapshot. origin_kind não entra nesta decisão. */
export function isIndicatorRewardChannel(input: {
  originGroup?: string | null
  acquisitionKind?: string | null
}): boolean {
  return input.originGroup === "referral" && input.acquisitionKind === "indicator"
}

export function decideRewardAmountBackfill(input: {
  currentAmount: number | null
  currentRuleVersion: string | null
  targetAmount: number
  targetRuleVersion: string
}): "apply" | "already_applied" | "amount_already_set" {
  if (input.currentAmount == null) return "apply"
  if (
    Number(input.currentAmount) === input.targetAmount &&
    input.currentRuleVersion === input.targetRuleVersion
  ) {
    return "already_applied"
  }
  return "amount_already_set"
}
