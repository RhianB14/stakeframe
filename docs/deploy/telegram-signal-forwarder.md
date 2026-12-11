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

A entrega dos sinais no grupo privado é a integração disponível neste passo.
A leitura do texto, a identificação da seleção e a integração com o executor
da Polymarket são etapas separadas.
