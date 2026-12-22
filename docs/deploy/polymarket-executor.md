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

## Executor de simulação

A VPS usa uma credencial dedicada por proprietário. Registre somente o SHA-256
do token em `integration.polymarket_paper_executor` após aplicar a migração 0040. Guarde o token em `/etc/stakeframe-executor/executor-token` com acesso
somente ao root. Para revogar o acesso, remova o registro do executor.

Compile `apps/web/src/product/polymarket-paper-engine.ts` com TypeScript para
ESM e instale os arquivos emitidos, `polymarket-paper-executor.mjs` e um
`package.json` com `{"type":"module"}` em `/opt/stakeframe-executor`.
Instale a unidade `stakeframe-paper-executor.service` em
`/etc/systemd/system`. A unidade usa a imagem Node fixada por digest e inicia
depois do Docker. O executor só faz conexões HTTPS de saída.

Depois de iniciar a unidade, confira o status do executor em **Ativação**.
A configuração e a ativação são feitas pelo site. Enquanto a conta estiver
vinculada ao executor, o navegador só sincroniza o estado e envia comandos de
ativação e regras. O executor usa revisão do estado para rejeitar gravações
desatualizadas.

## Filtros de esporte por favorito

Aplique a migração `0062_favorite_copy_sports` antes de publicar a API e o
serviço de avisos do Telegram. A migração preserva o estado de cada favorito
nos dois controles. A coluna `tips_paused` continua indicando a pausa de
cópia e `alerts_paused` passa a controlar apenas os avisos de compra do
favorito. Novos favoritos começam com as duas opções pausadas. Atualize
`polymarket-paper-executor.mjs` junto com `polymarket-executor-runtime.mjs`.
Publique a interface depois de confirmar que o executor recebe `copySports` em
`/favorites` e a classificação `copySport` em `/favorites/feed` nos eventos
identificados. A API mostra perfis restritos como pausados para executores
sem o cabeçalho `x-stakeframe-copy-sports: 1`. Mantenha a API compatível ao
reverter o executor. Pause o modo real antes de reverter a API para uma
versão que desconheça os filtros.

O valor nulo preserva todos os mercados. Uma lista exige um esporte reconhecido
e permitido. O executor verifica a fila e relê a regra antes de comprar.
Ampliar a lista ou retomar a cópia reinicia o corte dos sinais para esse
favorito. O filtro não altera vendas, resgates, testes ou categorias do Telegram.

## Execução real

A unidade padrão inicia em simulação. Para instalar o modo real, copie
`polymarket-executor-{runtime,bankroll,copy,costs,orders,wallet,redemption,manual-sales}.mjs` de `apps/api/src` para o
bundle e inclua as dependências de runtime do SDK e do assinador.

Monte o arquivo privado `trading-wallet` no diretório de credenciais do
executor. O JSON contém `wallet` (endereço do perfil) e `key` (chave privada).
Monte um diretório privado, persistente e gravável para o registro das
tentativas e aponte `POLYMARKET_ORDER_JOURNAL` para ele. Preserve esse registro
entre reinícios. Use `polymarket-executor-preflight.mjs` para conferir a
autenticação na VPS antes de ativar no painel.

A ampliação de **Recomendações** usa a migração 0042 e grava o instante em que
a cópia é ativada para cada tipster. Instale o motor compilado do mesmo commit
na VPS do executor antes de publicar o botão **Ativar cópia**. O motor usa esse
instante para selecionar os sinais que podem abrir entradas.

Publique a API com o contrato de sincronização da banca antes de atualizar o
bundle do executor. Com um saldo inicial registrado, o executor consulta os
depósitos e saques da carteira a cada minuto, inclusive com o modo real
pausado. A importação começa após a data de referência do saldo inicial.
Para contas antigas sem essa referência, a primeira consulta define o início
da importação. Os lançamentos anteriores permanecem no histórico e o saldo
inicial é preservado. Se já houver lançamentos manuais após a data de
referência, a importação começa depois do último lançamento manual para
preservar o histórico sem registrar novamente a mesma movimentação.

O modo real registra compras e vendas depois da confirmação de liquidação.
A venda segue a saída total do tipster, respeitando o preço mínimo configurado.

## Conciliação de custos

Publique a API e o contrato atualizado antes de instalar o executor. Os campos
novos no estado são opcionais. A atualização do executor deve incluir o módulo
de custos, a leitura de posições, as vendas manuais e a conciliação de resgates.
O histórico é conferido em janelas diárias. Cada compra usa o débito da
carteira menos o valor executado. Em vendas, a taxa corresponde ao valor bruto
das cotas vendidas menos o crédito líquido. Créditos já líquidos entram uma
única vez no resultado. Operações ambíguas permanecem pendentes.

Confira se o caixa coincide com a banca inicial mais depósitos, menos saques
e compras, mais vendas e resgates. Compare o mesmo instante e a mesma carteira.
O disponível para negociação pode excluir reservas. Cada venda realiza apenas
o custo proporcional das cotas vendidas. O crédito final liquida o restante.
Uma fração ainda em carteira continua disponível para conciliação posterior.

## Resgate de posições vencedoras

O executor concilia os créditos da carteira antes de enviar um resgate. Quando
encontra uma posição elegível, dá dois minutos para o resgate automático da
Polymarket e consulta o histórico do mercado novamente antes de enviar pelo
relayer. A posição é encerrada após a confirmação do crédito na carteira.

Preserve os arquivos `.redeem` no backup do diário do executor. Uma rejeição
definitiva do relayer permite uma nova tentativa. Uma tentativa sem
identificador segue em conciliação pelo histórico, pois a transação pode ter
sido enviada. Consulte os registros `RESGATE_*` no log do serviço para
acompanhar o envio e o crédito.

## Limpeza de perdas resolvidas

Inclua `polymarket-executor-loss-cleanup.mjs` no bundle do executor real.
Para habilitar a rotina na carteira de depósito autorizada, crie o arquivo
`loss-cleanup` no diretório de credenciais com o JSON
`{"wallet":"<endereço público do perfil>"}`. A ausência do arquivo ou a
troca da carteira desativa a rotina. Ela usa a autorização de resgate do
relayer existente. Remova o arquivo para interromper as próximas varreduras.

A cada cinco minutos o executor consulta as perdas resgatáveis e confere
carteira, posição, preço final, saldo e resolução na Polygon. Cada lote inclui
até oito mercados. Após um envio a próxima consulta ocorre em um minuto.
A rotina usa apenas o índice perdedor do CTF ou a posição binária V2 com
pagamento final zero. Preserva o lado vencedor, inclusive frações, e mantém
os lançamentos, resultados e taxas do StakeFrame. Posições com venda pendente,
entradas ainda sem liquidação ou dados divergentes ficam para revisão.

O log `LIMPEZA_PERDAS` informa quantas perdas a carteira listou e quantas
foram enviadas. A baixa é conferida na consulta seguinte. Preserve os arquivos
`.loss` junto ao diário de ordens. Um envio ambíguo requer conciliação antes
de uma nova tentativa. Apenas uma rejeição definitiva do relayer admite uma
segunda tentativa individual.

## Recuperação das ordens reais

Inclua o volume de `POLYMARKET_ORDER_JOURNAL` no backup criptografado da VPS.
O snapshot do banco do StakeFrame protege os registros sincronizados. O
backup do volume preserva as tentativas feitas antes dessa sincronização.

No ensaio de restauração, mantenha o envio de ordens desligado. Restaure o
volume com as permissões originais, confira os arquivos com extensão
`.jsonl` e compare as ordens registradas com o histórico autenticado da
Polymarket antes de retomar. Uma tentativa sem resposta registrada precisa
de conferência manual antes de uma ordem substituta.
