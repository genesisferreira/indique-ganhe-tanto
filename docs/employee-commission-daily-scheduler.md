# Comissão fixa de funcionários — worker diário LIGADO

Atualizado na sprint 3.1F-J20. Substitui o texto da J7 ("DESLIGADA"), que ficou desatualizado
quando o ciclo diário da integração passou a avaliar a primeira fatura automaticamente.

## Como funciona hoje

- **Agendamento:** Vercel Cron `/api/cron/brbyte-sync` com schedule `15 12 * * *` (UTC) =
  **09:15 no horário de Brasília (UTC-3)**, uma vez por dia. O endpoint exige
  `Authorization: Bearer CRON_SECRET` (comparação em tempo constante) e devolve 401 sem ele.
- **Gatilho:** `first_valid_invoice_generated` — a primeira fatura válida gerada no ERP.
  **Pagamento não é exigido.** Fatura excluída/cancelada não é válida.
- **Valor:** o da regra fixa ativa do papel (ex.: Vendedor Externo R$ 50,00). Nunca vem do valor da fatura.
- **Caminho:** `runBrbyteLifecycleSync` → `checkBrbyteFirstInvoiceFromReferral` →
  `accrueFixedCommission` → RPC `cron_accrue_fixed_commission` (somente o papel interno do servidor).
- **Reconciliação manual continua:** botão **Reconciliar comissões** (Admin Master / Admin Financeiro)
  chama `admin_reconcile_employee_commissions`. Não chama ERP.

## Garantias (J20)

1. **Um lock só** para cron e reconciliação manual: `pg_advisory_xact_lock` com a chave
   `igt.commission.opportunity:<oportunidade>` (função `commission_j20_lock_opportunity`).
   Os dois caminhos serializam na mesma oportunidade.
2. **No máximo uma comissão por oportunidade + funcionário + papel + gatilho**, independentemente
   da regra: índice único `employee_commission_entitlements_one_per_trigger_uidx` (sem `rule_id`).
   Segunda fatura, replay e concorrência não criam nova comissão.
3. **Snapshot da regra** gravado no direito (`rule_snapshot`: id, versão, método, gatilho, valor,
   papel, moeda, vigência). Desativar/alterar uma regra nunca reescreve direitos existentes.
4. **Uma regra ativa por papel/escopo/período:** `admin_activate_commission_rule` recusa com
   `active_rule_overlap` e o trigger `trg_employee_commission_rules_active_no_overlap` bloqueia
   qualquer escrita que crie sobreposição.
5. **Regra desativada não é usada** em novas oportunidades (`rule_inactive`). Desativação só por
   Admin Master via `admin_deactivate_commission_rule` (motivo ≥ 20 caracteres, idempotente, auditada
   como `commission_rule_deactivated`; histórico preservado, sem exclusão).
6. **Falhas auditadas sem PII nem valores:** o worker registra apenas oportunidade, origem e código
   (`rpc_error`, `rpc_rejected`, `invalid_referral`, `not_found`, `unexpected_response`) na tabela
   append-only `employee_commission_accrual_failures` via `cron_record_fixed_commission_failure`
   (somente o papel interno do servidor). O total dos últimos 7 dias aparece nos avisos de Remuneração.
7. **Perfil individual de remuneração não participa da elegibilidade** da comissão fixa.
8. Comissão de funcionário **não cria reward nem movimenta carteira** de indicador; nenhum pagamento,
   PIX ou split é executado por este fluxo.

## Avisos em Remuneração

`admin_commission_operational_state()` (somente administradores) alimenta os avisos de
`/admin/remuneracao/regras` e `/admin/remuneracao/funcionarios`: regras ativas por papel,
"Comissão fixa operacional", "Gatilho: primeira fatura válida gerada", rascunhos/aprovadas,
sobreposição, falhas recentes e "Perfil individual de remuneração não configurado" quando aplicável.

## Se o worker parar

- Sem `CRON_SECRET` ou com `BRBYTE_AUTO_CHECK_FIRST_INVOICE` desligado, os avisos mostram
  "Worker desativado" e a comissão depende da reconciliação manual.
- Sem execução nas últimas 36 h, os avisos mostram "Integração sem evidência recente do worker".
- Em ambos os casos, use **Reconciliar comissões**; o lock unificado impede duplicidade.
