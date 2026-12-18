# Reentradas no teste por tipster

## Regra de operação

Uma carteira pode ter uma única posição aberta ou em fila para a mesma seleção. Após uma venda completa registrada como “Saída do tipster”, uma compra distinta com horário estritamente posterior à saída pode iniciar outro ciclo. Uma compra no mesmo segundo da saída não comprova essa sequência. Uma venda parcial, um resultado oficial ou uma venda automática a 99,9% não habilitam a reentrada.

Cada novo ciclo passa pelas regras de preço, liquidez, validade, saldo virtual, taxas e limites do teste. Uma fila cancelada não consome o número do ciclo. O sinal descartado continua na auditoria. A mudança vale para sinais novos e não reprocessa decisões do histórico.

O painel separa o resultado das primeiras compras e das reentradas. Nos dois grupos, o ROI divide o resultado líquido das encerradas pelo custo dessas compras com taxa de entrada. O total já inclui os dois grupos. O laboratório exige outra carteira para confirmar o sinal.

## Publicação da migração 0058

Siga o [procedimento de migração](migration-runbook.md) com backup verificado, autorização específica e imagens da mesma revisão. A nova chave inclui o ciclo. A gravação da versão anterior usa apenas três colunas e é incompatível com a nova chave.

1. Prepare as imagens e coordene uma janela com o worker anterior parado. Registre a contagem por situação e os totais da consulta abaixo.
2. Aplique a migração separadamente. Antes de retomar a coleta, repita a consulta. Os totais devem permanecer iguais e todas as linhas existentes devem estar no ciclo 1.
3. Atualize API e web antes de reiniciar o worker atualizado. Verifique o horário do último ciclo, a cobertura da coleta e as primeiras reentradas na auditoria de sinais.
4. Se houver divergência, interrompa a promoção. Com a migração aplicada, mantenha o gravador antigo parado. Siga o [plano de recuperação](../ROLLBACK.md) antes de qualquer retorno de versão.

```sql
SELECT stage, count(*) AS registros, sum(fees) AS taxas,
       sum(pnl) AS resultado, sum(delta) AS variacao_caixa
FROM integration.trial_pick_fact
GROUP BY stage ORDER BY stage;
```

A conferência abaixo deve retornar zero linhas depois da migração.

```sql
SELECT user_id, wallet, token
FROM integration.polymarket_trial_pick
WHERE stage IN ('queue','open')
GROUP BY user_id, wallet, token HAVING count(*) > 1;
```
