# Deploy automático da main

O workflow Candidate images pode publicar e implantar a revisão atual da
`main` depois de todos os jobs da CI passarem. A opção começa desligada.
A execução manual de Candidate images continua publicando AMD64 e ARM64.
O caminho automático publica apenas ARM64 e envia o manifesto com os cinco
digests ao comando restrito da VPS.

## Habilitação

1. Integre e promova manualmente o commit que introduz este fluxo. O automático
   compara a candidata com o SHA efetivamente servido e encaminha alterações
   nos workflows, scripts operacionais, infraestrutura e migrações para o
   fluxo manual.
2. Instale `scripts/deployment/deploy-main.py` em
   `/usr/local/libexec/stakeframe-deploy-main.py`, com proprietário root e sem
   permissão de escrita para outros usuários. Inicialize um repositório bare
   pertencente ao root em `/var/lib/stakeframe-deploy/history.git`. O comando
   usa a árvore operacional revisada em `/opt/stakeframe`.
3. Crie uma conta SSH dedicada, fora do grupo Docker, e conceda sudo sem senha
   exclusivamente para `/usr/bin/python3 -I /usr/local/libexec/stakeframe-deploy-main.py`.
   Cadastre uma chave exclusiva com a opção `restrict` e o comando forçado
   `sudo -n /usr/bin/python3 -I /usr/local/libexec/stakeframe-deploy-main.py`.
   Teste que a chave recusa um manifesto inválido e que ela não abre um shell.
4. No ambiente GitHub `production-auto`, permita somente a branch `main`.
   Configure as variáveis `STAKEFRAME_DEPLOY_HOST`, `STAKEFRAME_DEPLOY_USER`
   e `STAKEFRAME_DEPLOY_KNOWN_HOSTS`. Use a chave pública do host verificada
   por um canal confiável. Salve a chave privada dedicada em
   `STAKEFRAME_DEPLOY_KEY` nos segredos desse ambiente.
5. Após revisar a configuração e a conectividade, defina a variável de
   **repositório** `STAKEFRAME_AUTO_DEPLOY` como `true`. O próximo push que
   passar na CI poderá iniciar a promoção. Remova a variável para pausar
   novas execuções.

## Comportamento

- A CI precisa ter passado para o SHA exato. Se a `main` avançar antes da
  promoção, a execução atrasada para. A VPS aceita apenas o head atual de
  `main` e exige que o SHA anterior seja ancestral dele.
- A VPS trava a janela, verifica o backup recente, baixa as cinco imagens
  anonimamente por digest e inspeciona arquitetura e SHA nos rótulos.
  Se o GHCR falhar ou o preflight recusar o Compose, a configuração ativa
  permanece intacta.
- Sob os overlays atuais, Compose atualiza API, worker, web e operations.
  A lista é explícita e não inclui o banco nem o serviço de migração.
- Após a troca de configuração, falha no Compose ou nos checks aciona uma
  tentativa de retorno aos pins anteriores. Se o retorno falhar, preserve
  os logs e trate o estado da VPS pelo [runbook manual](promotion-runbook.md).
  O backup dos pins fica em `/etc/stakeframe/deployment.previous.auto-*.env`.
- Se a publicação passar e só o deploy falhar, reexecute os jobs com falha
  para reutilizar os digests. Se a publicação falhar parcialmente, investigue
  as tags imutáveis pelo fluxo manual antes de fazer uma nova publicação.
  Não sobrescreva uma tag existente.
