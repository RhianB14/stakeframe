# Bancas virtuais e descartes por saldo

Em **Teste → Bancas virtuais**, a lista inclui as carteiras da sessão, mesmo as que ainda não fizeram uma entrada. O saldo livre usa o capital inicial por tipster mais o resultado líquido das posições encerradas menos o valor ainda comprometido nas abertas. Vendas parciais reduzem esse compromisso e podem deixá-lo negativo. Uma posição em fila não gera débito.

Os alertas visuais comparam o caixa disponível com o valor da entrada configurada antes das taxas. A primeira faixa fica abaixo de uma entrada. A segunda vai de uma até menos de dez. O custo efetivo pode impedir a compra mesmo quando o saldo cobre o valor nominal.

## Como interpretar os números

- Os descartes abrangem as últimas 24 horas pelo horário do sinal. Vários sinais podem se referir à mesma seleção. A tela informa as duas contagens e distingue o impedimento exclusivo por saldo de outros limites simultâneos. Descartes antigos sem cotação aparecem como tal.
- A comparação começa com a primeira avaliação documentada de cada perfil nesta sessão. Inclui decisões com execução possível no livro para o valor original antes de aplicar os limites de caixa, posições e exposição. A fila usa o instante da avaliação efetiva. Um sinal sem preço executável para o valor original fica fora de todos os cenários, ainda que uma entrada menor pudesse ter passado.
- Cada valor de entrada é calculado no mesmo livro, respeitando a quantidade mínima de cotas, a profundidade, as odds e a taxa de mercado. Os cenários de US$ 1, US$ 2,50 e US$ 5 usam o capital inicial por tipster. A quarta simulação permite US$ 5 sem limite de caixa, mantendo os demais limites. As simulações não alteram a banca, os sinais nem as decisões do teste.
- Cada cenário mantém uma posição por seleção até observar uma resolução oficial inequívoca, inclusive a zero. A coleta normal aproveita a primeira confirmação. Uma consulta de metadados em segundo plano revisa até 40 seleções pendentes por minuto enquanto o teste está ativo. Uma demora na confirmação também adia a liberação de caixa na comparação.
- As saídas antecipadas do teste principal não são reproduzidas nesses cenários. O ROI divide o resultado líquido das encerradas pelo custo dessas entradas com taxas. O resultado dos descartes aceitos já integra o resultado do cenário. Os sinais sem cotação registrada não geram lucro ou prejuízo estimado.

## Publicação da migração 0059

1. Com autorização específica para a revisão e a migração, siga o [procedimento de migração](migration-runbook.md) e confira o backup. Registre as contagens do teste e o último ciclo. Não reinicie a sessão do teste.
2. Aplique a migração antes de atualizar o worker e a API. Ela cria a tabela de observações por usuário e seleção e o índice das pendências. Não há recálculo retroativo nem alteração das posições existentes.
3. Publique a API, o worker e a web da mesma revisão. Confira a atualização dos ciclos, o carregamento de `#pm-bot-results?lab=capital` em Teste e o detalhe de uma carteira. Compare saldo, abertas e realizado com a ficha do mesmo perfil no mesmo instante, sem filtros.
4. Após a primeira avaliação com preço e taxa, confira os contadores abaixo. Uma carteira ainda sem avaliação deve continuar mostrando a mensagem de espera. Investigue avisos repetidos de `TRIAL_CAPITAL_RETRY` e a idade da pendência mais antiga. A duração da rotação depende do volume de seleções.
5. Em caso de falha, siga o [plano de recuperação](../ROLLBACK.md). A versão anterior pode operar com a nova tabela presente. Preserve os registros coletados.

```sql
SELECT count(*) AS selecoes,
       count(*) FILTER (WHERE resolved_at IS NULL) AS pendentes,
       count(*) FILTER (WHERE payout = 0) AS resolvidas_a_zero,
       min(checked_at) FILTER (WHERE resolved_at IS NULL) AS consulta_mais_antiga
FROM integration.trial_capital_market;
```
