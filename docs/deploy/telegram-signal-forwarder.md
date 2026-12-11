# Encaminhar sinais do Telegram

O encaminhador preserva a origem da mensagem usando o encaminhamento nativo do
Telegram. As origens configuradas são **Pomet Chasing**, **BOT DO FM** e
**Pomet Consensus**. Nenhuma ordem é enviada à Polymarket.

Use uma conta que já tenha acesso às três origens. Confirme as permissões de
encaminhamento dos canais e escolha um grupo privado que essa conta administre.
Adicione o bot consumidor ao grupo privado e habilite a leitura das mensagens
necessárias antes de conectar um parser de sinais.

## Configuração

Em um terminal privado, instale os requisitos em um ambiente Python separado e
execute a configuração.

```powershell
$relayEnv = Join-Path $env:LOCALAPPDATA 'StakeFrame\telegram-forwarder\venv'
python -m venv $relayEnv
$relayPython = Join-Path $relayEnv 'Scripts\python.exe'
& $relayPython -m pip install -r scripts/telegram/forward-signals-requirements.txt
& $relayPython scripts/telegram/forward_signals.py setup
& $relayPython scripts/telegram/forward_signals.py check
```

O comando `setup` solicita o API ID e o API hash de sua aplicação no
[portal de desenvolvedor do Telegram](https://my.telegram.org/apps).
Se precisar ativar a sessão, ele pede o telefone, o código e, quando aplicável,
a senha da verificação em duas etapas no próprio terminal. O segredo e a sessão
SQLite ficam no perfil local em `~/.stakeframe/telegram-forwarder`. Mantenha
essa pasta privada e fora do Git. Para encerrar uma sessão concedida, use
**Configurações → Dispositivos** no aplicativo Telegram.

## Teste e ativação

```powershell
& $relayPython scripts/telegram/forward_signals.py run
& $relayPython scripts/telegram/forward_signals.py run --send
```

O primeiro comando observa mensagens novas e valida o fluxo sem encaminhar.
Encerre-o antes de iniciar o segundo, que ativa o encaminhamento. Execute
uma única instância por pasta de estado. O encaminhador precisa continuar em
execução para observar mensagens. Para operação contínua, use um serviço
dedicado na máquina onde a sessão foi autorizada.

Cada mensagem recebida fica registrada em uma fila local sem o texto do sinal.
A fila mantém a identidade do encaminhamento em tentativas posteriores. O bot
pula mensagens protegidas pelo Telegram e informa quando o Telegram pede uma
pausa por limite de uso. O início do processo não busca o histórico dos canais.

## Prévia local dos sinais

Adicione `--preview` ao comando `run` para mostrar os campos reconhecidos em
`~/.stakeframe/telegram-forwarder/sinais-telegram.html`. A página local atualiza
também quando a mensagem está protegida contra encaminhamentos. Ela mostra a
origem, o horário, o jogo, o mercado quando informado, a seleção e a cotação.
O SQLite guarda somente os campos reconhecidos e a identificação da mensagem.
Ao iniciar, a prévia também tenta ler até 20 mensagens bloqueadas já registradas
na fila e ainda ausentes da visualização. A origem precisa continuar configurada. Para Pomet Chasing, a prévia exige
que a cotação esteja identificada como Polymarket ou Poly. Se faltar, mostra
**Cotação Polymarket pendente**.

`run --preview` permite observar sem encaminhar. `run --send --preview` também
encaminha mensagens quando o Telegram permite. Os campos exibidos servem para
conferência e o texto permanece fora do fluxo de execução de apostas.

## Identificação de mercados na VPS

A prévia consulta um observador isolado quando
`~/.stakeframe/telegram-forwarder/resolver.json` contém o endereço da VPS em
`host` e o caminho absoluto da identidade SSH dedicada em `identity`. A sessão
e as credenciais do Telegram continuam no perfil local. A consulta inclui
somente o caminho público da Polymarket e a seleção identificada.

Na VPS, instale `market_resolution.py` com acesso de escrita restrito ao
administrador. A chave pública do observador na conta `stakeframe-signals` usa
a opção `restrict` do OpenSSH e um comando obrigatório
`/usr/bin/python3 -I /opt/stakeframe-signal-observer/market_resolution.py`.
A conta consulta o catálogo público da Polymarket e recebe os dados pelo stdin.

A prévia sinaliza seleção ambígua, mercado fechado e cotação pendente. Os
tipos reconhecidos incluem total de gols com linha exata, vencedor de partida
ou mapa e dupla chance em mercados de três resultados confirmados. A
identificação usa consultas GET e apresenta o resultado para conferência.

## Sessão independente na VPS

A unidade `scripts/deployment/stakeframe-telegram-signals.service` usa uma conta
de serviço dedicada, um diretório de sessão privado e o catálogo público da
Polymarket. O pacote de dependências deve corresponder à versão de Telethon dos
requisitos. Em uma implantação com dependências empacotadas, a unidade usa
o diretório `vendor` dentro do aplicativo.

Prepare o arquivo `routes.json` no diretório privado da conta de serviço com as
três origens e o grupo de destino já aprovados. Execute `setup` com
`--use-saved-routes` e o diretório de estado dessa conta. Digite API ID, hash,
telefone e o código do Telegram num terminal interativo privado. A autorização
cria uma sessão nova na VPS.

Valide as três rotas com `check` antes da troca. Pare a instância anterior,
preserve o SQLite do encaminhador e inicialize a unidade na VPS. O arquivo
`cutover.json` recebe o instante exato da transição no campo `since` em segundos
Unix. A retomada examina somente a janela da troca e usa a fila existente para
evitar reenvios. A unidade mantém a consulta de mercados e exporta a prévia
para o diretório próprio.

Se a prévia precisar aparecer no computador do operador, `preview_sync.py` usa
uma identidade SSH separada cujo comando obrigatório somente lê a prévia
exportada. O catálogo e a sessão do Telegram são usados na própria VPS.
