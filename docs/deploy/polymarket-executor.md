# Preparação da VPS do executor Polymarket

O site, a API, a coleta, o banco e o simulador atual permanecem na VPS do
StakeFrame. A segunda VPS será usada apenas para o executor. A compra da
máquina e a aprovação da região não instalam nem ativam o executor.

## Na chegada da VPS

1. Crie uma instância Linux em Europa (Irlanda), região AWS `eu-west-1`,
   com IPv4 público. Para começar com um executor isolado, use 2 vCPUs e 2 GB
   de memória. Registre a chave pública SSH e confira a chave do host pelo
   console do provedor antes de aceitar a primeira conexão.
2. Instale Docker, Python 3 e curl. Copie `scripts/deployment/executor-host-check.py`
   para o servidor e rode `python3 executor-host-check.py` com o usuário que
   terá acesso ao Docker. A checagem não precisa de chaves da carteira.
3. Confira `stakeframe: ready`, `docker: ready` e a arquitetura. O código de
   saída 0 indica que esses checks passaram e o endpoint de região respondeu
   `allowed`. O código 1 indica falha de infraestrutura. O código 2 pede
   avaliação da resposta de geobloqueio. Compare o país retornado com a
   [documentação da API](https://docs.polymarket.com/api-reference/geoblock)
   e confira a elegibilidade da conta separadamente. O check não envia ordens.
4. Confirme a elegibilidade da conta e do uso da API com a Polymarket antes
   de provisionar credenciais de negociação ou depositar fundos para o bot.

## Integração a implementar

- A interface web salva regras e ativação no StakeFrame. O executor abre
  conexões HTTPS de saída para consultar os comandos da conta. A comunicação
  usa uma credencial própria, revogável, sem acesso ao banco.
- O servidor persiste uma instrução única por entrada e o executor devolve
  o status e o horário da última comunicação. Em caso de desconexão ou
  resposta incerta, o executor suspende novas entradas e reconcilia o estado
  antes de tentar novamente.
- O primeiro aceite é em simulação. Ative pelo site, feche a aba e verifique
  se a segunda VPS continua registrando atividade. Reinicie o executor e
  confira que a mesma instrução não aparece duas vezes. Só depois vem a
  integração de assinatura, consulta do livro e submissão de ordens reais.
- O modo teste atual é independente dessa migração. Ele continua rodando
  no navegador e a nova VPS não precisa receber acesso à carteira durante
  os testes de infraestrutura.
