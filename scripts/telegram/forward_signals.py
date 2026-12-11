"""Native forwarding from three approved Telegram sources to a private group."""
import argparse
import asyncio
from datetime import datetime, timedelta, timezone
from getpass import getpass
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3

from market_client import LocalMarketClient, MarketClient
from signal_preview import SignalPreview

SOURCE_NAMES = ("Pomet Chasing", "BOT DO FM", "Pomet Consensus")
DEFAULT_STATE = Path.home() / ".stakeframe" / "telegram-forwarder"


def normalized(name):
    return " ".join(name.casefold().split())


def private_managed_entity(entity):
    public = getattr(entity, "username", None) or any(
        item.active for item in (getattr(entity, "usernames", None) or [])
    )
    managed = getattr(entity, "creator", False) or getattr(entity, "admin_rights", None)
    return not public and bool(managed)


def validate_routes(sources, destination):
    if len(sources) != len(SOURCE_NAMES) or len(set(sources)) != len(sources):
        raise ValueError("Selecione três origens distintas.")
    if destination in sources:
        raise ValueError("Use um grupo de destino diferente dos grupos de origem.")


def matches(dialogs, title):
    found = [dialog for dialog in dialogs if normalized(dialog.name) == normalized(title)]
    if len(found) != 1:
        raise ValueError(f'Localize exatamente um grupo ou canal com o nome "{title}".')
    return found[0]


def resolve_routes(dialogs, config):
    by_id = {item.id: item for item in dialogs}
    sources = config["sources"]
    target = config["destination"]
    validate_routes(list(sources.values()), target)
    if set(sources) != set(SOURCE_NAMES):
        raise ValueError("A configuração precisa conter as três origens aprovadas.")
    if not all(peer in by_id for peer in (*sources.values(), target)):
        raise ValueError("O acesso a um dos grupos configurados não está mais disponível.")
    destination = by_id[target]
    if not destination.is_group or not private_managed_entity(destination.entity):
        raise ValueError("O destino precisa ser um grupo privado que esta conta administra.")
    return {by_id[peer].id: by_id[peer].input_entity for peer in sources.values()}, destination


class Outbox:
    def __init__(self, path):
        self.connection = sqlite3.connect(path)
        with self.connection:
            self.connection.execute(
                """create table if not exists forwarded (
                     source integer not null, message integer not null, destination integer not null,
                     random_id integer not null unique, state text not null default 'pending',
                     primary key (source,message,destination)
                   )"""
            )

    def add(self, source, message, destination):
        with self.connection:
            self.connection.execute(
                """insert into forwarded(source,message,destination,random_id) values(?,?,?,?)
                   on conflict(source,message,destination) do nothing""",
                (source, message, destination, secrets.randbits(63)),
            )

    def pending(self, destination):
        return self.connection.execute(
            """select source,message,random_id from forwarded
               where destination=? and state='pending' order by rowid limit 50""",
            (destination,),
        ).fetchall()

    def finish(self, random_id, state):
        with self.connection:
            self.connection.execute("update forwarded set state=? where random_id=?", (state, random_id))

    def close(self):
        self.connection.close()


def write_config(path, config):
    tmp = path.with_suffix(".new")
    with tmp.open("x", encoding="utf-8") as stream:
        json.dump(config, stream, indent=2, ensure_ascii=False)
    tmp.replace(path)


def load_credentials(path):
    if path.is_file():
        value = json.loads(path.read_text(encoding="utf-8"))
        return value["api_id"], value["api_hash"]
    api_id = int(input("API ID do Telegram: ").strip())
    api_hash = getpass("API hash do Telegram: ").strip()
    if api_id < 1 or not re.fullmatch(r"[0-9a-fA-F]{32}", api_hash):
        raise ValueError("Confira o API ID e o API hash.")
    return api_id, api_hash


async def authorize(client, errors):
    if await client.is_user_authorized():
        return
    phone = getpass("Telefone Telegram no formato internacional: ").strip()
    sent = await client.send_code_request(phone)
    try:
        await client.sign_in(phone, getpass("Código recebido no Telegram: ").strip(), phone_code_hash=sent.phone_code_hash)
    except errors.SessionPasswordNeededError:
        await client.sign_in(password=getpass("Senha da verificação em dois passos: "))


async def forward_pending(client, outbox, sources, destination, send_request, errors, wake, check_destination=None):
    while True:
        wake.clear()
        pending = outbox.pending(destination.id)
        if not pending:
            try:
                await asyncio.wait_for(wake.wait(), timeout=15)
            except TimeoutError:
                pass
            continue
        if check_destination:
            try:
                await check_destination()
            except errors.FloodWaitError as error:
                print("TELEGRAM_PEDIU_PAUSA", error.seconds, flush=True)
                await asyncio.sleep(max(1, error.seconds))
                continue
            except (ConnectionError, TimeoutError, OSError, errors.ServerError):
                print("TELEGRAM_INDISPONIVEL", flush=True)
                await asyncio.sleep(10)
                continue
        for source, message, random_id in pending:
            if source not in sources:
                outbox.finish(random_id, "removed_source")
                continue
            try:
                await client(send_request(
                    from_peer=sources[source], id=[message], random_id=[random_id],
                    to_peer=destination.input_entity,
                ))
                outbox.finish(random_id, "sent")
                print("MENSAGEM_ENCAMINHADA", flush=True)
            except errors.RandomIdDuplicateError:
                outbox.finish(random_id, "sent")
            except errors.ChatForwardsRestrictedError:
                outbox.finish(random_id, "protected")
                print("MENSAGEM_PROTEGIDA", flush=True)
            except errors.MessageIdInvalidError:
                outbox.finish(random_id, "unavailable")
                print("MENSAGEM_INDISPONIVEL", flush=True)
            except errors.FloodWaitError as error:
                print("TELEGRAM_PEDIU_PAUSA", error.seconds, flush=True)
                await asyncio.sleep(max(1, error.seconds))
                break
            except (ConnectionError, TimeoutError, OSError, errors.ServerError):
                print("TELEGRAM_INDISPONIVEL", flush=True)
                await asyncio.sleep(10)
                break


async def record_preview(preview, source, message, market_client=None):
    try:
        selection = preview.record(source, message.id, message.date, message.message)
        if selection and market_client is not None:
            preview.record_market(source, message.id, await market_client.resolve(message, selection))
    except (OSError, sqlite3.Error):
        print("PREVIA_INDISPONIVEL", flush=True)


async def review_protected(client, preview, sources, destination, errors, market_client=None):
    for source, message_id in preview.protected_to_review(destination, market_client is not None):
        if source not in sources:
            continue
        try:
            message = await client.get_messages(sources[source], ids=message_id)
        except errors.FloodWaitError as error:
            print("TELEGRAM_PEDIU_PAUSA", error.seconds, flush=True)
            break
        except (OSError, TimeoutError, errors.RPCError):
            print("MENSAGEM_INDISPONIVEL_PARA_PREVIA", flush=True)
            continue
        if message is not None:
            await record_preview(preview, source, message, market_client)


async def replay_cutover(client, sources, since, receive_message):
    for source, entity in sources.items():
        batch = []
        async for message in client.iter_messages(entity, limit=50):
            if message.date < since:
                break
            if getattr(message, "message", None) is not None:
                batch.append(message)
        for message in reversed(batch):
            await receive_message(source, message)


async def main(args):
    from telethon import TelegramClient, errors, events
    from telethon.tl.functions.messages import ForwardMessagesRequest

    directory = args.state_dir.expanduser().resolve()
    if not directory.is_dir():
        if args.mode != "setup":
            raise ValueError("Configure primeiro o encaminhador.")
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    session = directory / "forwarder"
    credential_file = directory / "credentials.json"
    config_file = directory / "routes.json"
    if args.mode != "setup" and (not credential_file.is_file() or not config_file.is_file()):
        raise ValueError("Configure primeiro a sessão e as rotas.")
    api_id, api_hash = load_credentials(credential_file)
    client = TelegramClient(str(session), api_id, api_hash, flood_sleep_threshold=0,
                            catch_up=False, sequential_updates=True)
    lock = sqlite3.connect(directory / "instance.sqlite", timeout=0)
    try:
        try:
            lock.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as error:
            raise ValueError("Já há um encaminhador usando esta sessão.") from error
        await client.connect()
        if args.mode == "setup":
            await authorize(client, errors)
            dialogs = [dialog for dialog in await client.get_dialogs()
                       if dialog.is_group or dialog.is_channel]
            if args.use_saved_routes:
                config = json.loads(config_file.read_text(encoding="utf-8"))
            else:
                sources = {}
                for name in SOURCE_NAMES:
                    title = input(f"Nome do canal ou grupo para {name} [{name}]: ").strip() or name
                    sources[name] = matches(dialogs, title).id
                destination_name = input("Nome exato do grupo privado de destino: ").strip()
                destination = matches(dialogs, destination_name)
                config = {"sources": sources, "destination": destination.id}
            resolve_routes(dialogs, config)
            if not credential_file.exists():
                write_config(credential_file, {"api_id": api_id, "api_hash": api_hash})
            if not args.use_saved_routes:
                write_config(config_file, config)
            print("ROTAS_CONFIGURADAS", flush=True)
            return

        if not await client.is_user_authorized():
            raise ValueError("A sessão do Telegram expirou. Execute setup para renová-la.")
        dialogs = [dialog for dialog in await client.get_dialogs()
                   if dialog.is_group or dialog.is_channel]
        config = json.loads(config_file.read_text(encoding="utf-8"))
        sources, destination = resolve_routes(dialogs, config)
        print("ROTAS_VALIDADAS", len(sources), flush=True)
        if args.mode == "check":
            return

        live = args.send
        outbox = Outbox(directory / "outbox.sqlite")
        wake = asyncio.Event()
        started_at = datetime.now(timezone.utc).replace(microsecond=0)
        cutover_path = directory / "cutover.json"
        recover = cutover_path.is_file()
        if recover:
            timestamp = json.loads(cutover_path.read_text(encoding="utf-8"))["since"]
            requested = datetime.fromtimestamp(timestamp, timezone.utc)
            started_at = max(started_at - timedelta(minutes=5), min(started_at, requested))
        preview = None
        market_client = None
        if args.preview:
            resolver_config = directory / "resolver.json"
            if args.resolve_local:
                market_client = LocalMarketClient()
            elif resolver_config.is_file():
                try:
                    market_client = MarketClient(resolver_config)
                except (OSError, ValueError, KeyError, TypeError):
                    print("OBSERVADOR_DE_MERCADO_INDISPONIVEL", flush=True)
            try:
                preview = SignalPreview(
                    directory, outbox.connection, {peer: name for name, peer in config["sources"].items()},
                    args.preview_path,
                )
            except (OSError, sqlite3.Error):
                print("PREVIA_INDISPONIVEL", flush=True)

        async def receive_message(source, message):
            if source not in sources or message.date < started_at:
                return
            if live:
                outbox.add(source, message.id, destination.id)
                wake.set()
            else:
                print("MENSAGEM_NOVA_SIMULADA", flush=True)
            if preview is not None:
                await record_preview(preview, source, message, market_client)

        async def receive(event):
            await receive_message(event.chat_id, event.message)

        async def check_destination():
            entity = await client.get_entity(destination.input_entity)
            if not private_managed_entity(entity):
                raise ValueError("O destino deixou de ser um grupo privado administrado pela conta.")

        client.add_event_handler(receive, events.NewMessage(chats=list(sources), incoming=True))
        sender = asyncio.create_task(forward_pending(
            client, outbox, sources, destination, ForwardMessagesRequest, errors, wake, check_destination,
        )) if live else None
        print("ENCAMINHAMENTO_ATIVO" if live else "MODO_SIMULADO", flush=True)
        try:
            if recover:
                await replay_cutover(client, sources, started_at, receive_message)
                cutover_path.unlink()
                print("TRANSICAO_TELEGRAM_CONCILIADA", flush=True)
            if preview is not None:
                await review_protected(client, preview, sources, destination.id, errors, market_client)
                print("PREVIA_LOCAL_ATIVA", flush=True)
            if sender:
                done, _ = await asyncio.wait((sender, client.disconnected), return_when=asyncio.FIRST_COMPLETED)
                if sender in done:
                    sender.result()
            else:
                await client.disconnected
        finally:
            if sender:
                sender.cancel()
                await asyncio.gather(sender, return_exceptions=True)
            outbox.close()
    finally:
        try:
            await client.disconnect()
        finally:
            lock.close()


def cli():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("setup", "check", "run"))
    parser.add_argument("--state-dir", type=Path, default=DEFAULT_STATE)
    parser.add_argument("--send", action="store_true", help="Encaminha mensagens no modo run.")
    parser.add_argument("--preview", action="store_true", help="Mostra os campos identificados numa prévia local.")
    parser.add_argument("--resolve-local", action="store_true", help="Consulta o catálogo público diretamente.")
    parser.add_argument("--preview-path", type=Path, help="Arquivo para exportar a prévia.")
    parser.add_argument("--use-saved-routes", action="store_true", help="Valida as rotas pré-configuradas na autorização.")
    args = parser.parse_args()
    if args.mode != "run" and (args.send or args.preview):
        parser.error("--send e --preview são exclusivos do modo run")
    if (args.resolve_local or args.preview_path) and not args.preview:
        parser.error("--resolve-local e --preview-path exigem --preview")
    if args.use_saved_routes and args.mode != "setup":
        parser.error("--use-saved-routes é exclusivo do modo setup")
    try:
        asyncio.run(main(args))
    except KeyboardInterrupt:
        print("ENCAMINHADOR_ENCERRADO")
    except ValueError as error:
        parser.exit(1, f"{error}\n")
    except Exception as error:
        parser.exit(1, f"Falha do encaminhador: {type(error).__name__}\n")


if __name__ == "__main__":
    cli()
