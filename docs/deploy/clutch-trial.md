# Comparação CLUTCH em modo teste

O painel de teste contém três bancas virtuais isoladas. Cada uma usa o capital, a entrada, a faixa de odds e os limites do teste massivo. O experimento fica fora do ranking e dos totais por tipster. Não usa chaves de negociação, não envia mensagens e não altera favoritos.

- **IA do CLUTCH** aceita apenas alertas originais do bot confirmado no chat privado. O evento, o mercado de vencedor único e a seleção precisam corresponder. A probabilidade informada pelo bot precisa superar o preço médio executável mais a taxa por cota.
- **Smart Money** acompanha compras públicas das carteiras da amostra fixa. Uma venda da mesma carteira na mesma seleção antes da entrada cancela o sinal.
- **Concordância** exige os dois sinais no mesmo token, em qualquer ordem, antes de expirar o primeiro. Usa o preço do sinal mais recente como referência e consulta o livro de novo. Aplica a mesma verificação de vantagem líquida da IA.

O prazo de entrada é de 15 minutos a partir do sinal mais antigo envolvido. Cada estratégia pode abrir uma posição por token durante o teste. Após a entrada, as saídas das três bancas seguem a resolução oficial ou a venda simulada a 99,9% se habilitada e executável. A venda posterior da carteira de origem não determina a saída. Isso mantém a mesma regra de encerramento nas três bancas. Os resultados são realizados e a confiança exibida é a informada pelo CLUTCH.

## Ativação opcional após autorização

1. Aplicar a migração aditiva `0049_clutch_trial` e publicar API, worker e web compatíveis. Manter a execução real desligada. Conferir o teste massivo ativo e o capital antes de habilitar a leitura. A primeira amostra fixa a lista e o início do experimento. Alterações no arquivo depois disso não substituem a lista.
2. Preparar `smart.json` fora do Git com um vetor JSON de 1 a 256 endereços públicos únicos em minúsculas. Conferir a origem e a quantidade das carteiras. Uma amostra parcial não representa a lista completa. Instalar o arquivo para leitura junto de `clutch-relay.mjs` e do executor atualizado em `/opt/stakeframe-executor`. Preservar os demais componentes do executor.
3. Na VPS do leitor, preservar o encaminhador anterior e gerar um candidato em arquivo novo com `python3 -B attach_clutch.py /opt/stakeframe-telegram/forward_signals.py /opt/stakeframe-telegram/forward_signals.candidate.py`. Revisar a diferença antes de instalar o candidato e `clutch_observer.py` no diretório do serviço. O adaptador exige a versão compatível e reutiliza a sessão já autorizada, sem iniciar outro cliente.
4. Criar o subdiretório exclusivo `/var/lib/stakeframe-telegram/clutch` com modo 0755 e dono do serviço, dentro da pasta privada 0700. Só a amostra normalizada fica legível pelo contêiner. Configurar `STAKEFRAME_CLUTCH_DIR=/var/lib/stakeframe-telegram/clutch` em `stakeframe-telegram-signals.service`. Verificar se a política de escrita permite esse subdiretório. Reiniciar o leitor e confirmar a atualização de `alerts.json` sem registrar seu conteúdo.
5. No comando Docker de `stakeframe-paper-executor.service`, manter os demais parâmetros e acrescentar `--mount type=bind,src=/var/lib/stakeframe-telegram/clutch,dst=/run/clutch,readonly --env STAKEFRAME_CLUTCH_DIR=/run/clutch` antes da imagem. Nunca montar a pasta da sessão. Recarregar o systemd e reiniciar o executor. Não executar dois processos sobre o mesmo diário.
6. Conferir no painel de teste a hora do Telegram, a coleta, a contagem de carteiras e as três bancas independentes. Com um sinal novo, comparar evento, seleção, horário, taxa e decisão na auditoria. Confirmar que o teste por tipster continua e que os registros reais não mudaram. Sinais anteriores à ativação não geram entradas.

## Falhas e reversão

O leitor consulta as últimas 50 mensagens a cada 15 segundos. A coleta pública é paginada e pode ter lacunas. O painel sinaliza ciclos incompletos. Os avisos `CLUTCH_FORMAT_UNSUPPORTED`, `CLUTCH_OBSERVER_RETRY`, `CLUTCH_RELAY_RETRY` e `CLUTCH_TRIAL_RETRY` não incluem mensagens nem credenciais.

Para interromper apenas a captação, retirar as duas variáveis e a montagem extra e restaurar os serviços anteriores. Após 120 segundos sem atualização, novas entradas ficam suspensas. Posições abertas continuam sendo avaliadas enquanto o teste e o worker compatível estiverem ativos. A retomada ignora sinais da interrupção. Para reverter também a aplicação, restaurar a versão anterior e manter a migração aditiva e os registros. O encerramento definitivo da sessão de teste por exclusão da linha pai remove a auditoria correspondente em cascata.
