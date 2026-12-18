# Eficiência das entradas no modo Teste

Abra **Teste → Bancas virtuais → Eficiência das entradas** na lista geral ou na carteira de um tipster. A consulta é sob demanda e o botão Atualizar faz uma nova leitura. O horário mostrado é o de Brasília.

## Três leituras da mesma sessão

1. **Resultado do teste** acompanha compras simuladas nas últimas 24 horas pelo horário de execução. O primeiro ciclo fica separado das reentradas. O líquido inclui as taxas das encerradas e considera as vendas antecipadas. O ROI divide o líquido pelo custo das encerradas com a taxa de compra. O custo das abertas é inicial, mesmo após uma venda parcial. As taxas totais incluem as abertas.
2. **Descartes** considera sinais nas últimas 24 horas e separa saldo, liquidez e teto da odd no livro. A contagem inclui repetições. Para o resultado hipotético, cada carteira usa a primeira cotação elegível da seleção por motivo. Uma seleção pode estar em vários grupos ou ter sido aceita em outra tentativa. Essas hipóteses não compartilham caixa ou profundidade e não devem ser somadas entre si ou ao teste. Só uma resolução oficial conhecida no instante da consulta produz resultado.
3. **Comparação de valores** reproduz sinais das últimas 24 horas com preço executável documentado para o valor original. Cada perfil parte do capital inicial, sem posições anteriores à janela. As compras são ordenadas pela avaliação e sequência do executor. Uma posição consome saldo até a observação do resultado oficial. O filtro de categoria é aplicado depois da decisão. O cenário sem teto de caixa preserva os demais limites. O quadro de entradas em comum contabiliza US$ 2,50 e US$ 5 apenas quando os dois cenários limitados aceitam a mesma avaliação. Ele já está contido nos cenários.

Para liquidez insuficiente, o teste guarda a primeira alternativa válida no mesmo livro, tentando US$ 2,50 e depois US$ 1, sempre abaixo da entrada configurada. Ela só participa se a fila estiver cheia ou o sinal expirar por liquidez. Se a entrada normal for executada, o registro alternativo é descartado. Para odds acima do máximo, a simulação remove apenas o teto da odd no livro. As regras do sinal original continuam ativas. Não há estimativa para sinais filtrados antes da consulta, preços ausentes ou livros antigos sem registro. Dados coletados antes da publicação podem afetar a cobertura por 24 horas.

## Publicação e conferência

- Verifique a revisão aprovada e o backup. A migração 0060 acrescenta dois índices parciais na tabela de sinais. A criação exige uma janela sem gravações concorrentes nessa tabela. Meça o tempo na base de destino e confira o ciclo seguinte. Preserve os registros da sessão.
- Publique API, worker e web juntos. A API usa o parâmetro `capital=efficiency` na rota de leitura do teste. Confira os filtros por carteira e categoria, o carregamento das bancas e a contagem de resoluções oficiais em [Bancas virtuais](trial-capital.md).
- Confira que o caixa e o resultado do teste permaneceram intactos e que os sinais da fila continuam obedecendo ao prazo anterior. Monitore o tempo dos ciclos e a idade das seleções pendentes. Não há envio de ordens ou notificações adicionais.
- Se necessário, restaure as imagens anteriores conforme o [procedimento de retorno](../ROLLBACK.md). Os novos índices e campos opcionais de auditoria são compatíveis com a versão anterior.
