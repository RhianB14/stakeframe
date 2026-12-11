import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

from forward_signals import Outbox, SOURCE_NAMES, matches, resolve_routes, forward_pending, replay_cutover


def chat(peer, name, *, public=False, managed=False):
    return SimpleNamespace(
        id=peer, name=name, is_group=True, input_entity=peer,
        entity=SimpleNamespace(username="public" if public else None, creator=managed),
    )


class Protected(Exception):
    pass


class Duplicate(Exception):
    pass


class Invalid(Exception):
    pass


class Flood(Exception):
    pass


class Server(Exception):
    pass


class RelayTests(unittest.IsolatedAsyncioTestCase):
    def test_resolves_exact_sources_and_requires_a_separate_private_destination(self):
        sources = [chat(index, name) for index, name in enumerate(SOURCE_NAMES)]
        destination = chat(45, "StakeFrame Sinais", managed=True)
        config = {"sources": dict(zip(SOURCE_NAMES, range(3))), "destination": 45}
        self.assertIs(matches(sources, "  bot   do   FM "), sources[1])
        self.assertEqual(resolve_routes([*sources, destination], config)[0], {0: 0, 1: 1, 2: 2})
        with self.assertRaisesRegex(ValueError, "privado"):
            resolve_routes([*sources, chat(45, "Público", public=True, managed=True)], config)
        with self.assertRaisesRegex(ValueError, "diferente"):
            resolve_routes(sources, {**config, "destination": 1})
        with self.assertRaisesRegex(ValueError, "exatamente um"):
            matches([sources[0], chat(22, SOURCE_NAMES[0])], SOURCE_NAMES[0])

    def test_journal_keeps_the_same_random_id_after_restart_and_deduplicates(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "queue.sqlite"
            queue = Outbox(path)
            queue.add(-1001, 42, -1009)
            message, = queue.pending(-1009)
            queue.close()
            queue = Outbox(path)
            try:
                queue.add(-1001, 42, -1009)
                self.assertEqual(queue.pending(-1009), [message])
                self.assertEqual(queue.pending(-1008), [])
                queue.finish(message[2], "sent")
                queue.add(-1001, 42, -1009)
                self.assertEqual(queue.pending(-1009), [])
            finally:
                queue.close()

    async def test_cutover_replays_only_recent_messages_in_source_order(self):
        now = datetime(2026, 12, 11, 15, 30, tzinfo=timezone.utc)
        published = [
            SimpleNamespace(id=5, date=now, message="último"),
            SimpleNamespace(id=4, date=now - timedelta(seconds=1), message="anterior"),
            SimpleNamespace(id=3, date=now - timedelta(seconds=8), message="fora da janela"),
        ]
        seen = []

        class Telegram:
            async def iter_messages(self, entity, *, limit):
                self.entity = entity
                self.limit = limit
                for message in published:
                    yield message

        async def receive(source, message):
            seen.append((source, message.id))

        client = Telegram()
        await replay_cutover(client, {-1001: "origem configurada"}, now - timedelta(seconds=3), receive)
        self.assertEqual((client.entity, client.limit), ("origem configurada", 50))
        self.assertEqual(seen, [(-1001, 4), (-1001, 5)])

    async def test_respects_protected_messages_and_never_sends_removed_sources(self):
        with tempfile.TemporaryDirectory() as directory:
            queue = Outbox(Path(directory) / "queue.sqlite")
            queue.add(-1001, 1, -1009)
            queue.add(-1001, 2, -1009)
            queue.add(-1999, 3, -1009)
            calls = []
            async def fake_client(request):
                calls.append(request)
                if request["id"] == [1]:
                    raise Protected()
            request = lambda **fields: fields
            errors = SimpleNamespace(
                ChatForwardsRestrictedError=Protected, RandomIdDuplicateError=Duplicate,
                MessageIdInvalidError=Invalid, FloodWaitError=Flood, ServerError=Server,
            )
            sender = asyncio.create_task(forward_pending(
                fake_client, queue, {-1001: "approved source"}, chat(-1009, "Private"), request,
                errors, asyncio.Event(),
            ))
            try:
                await asyncio.sleep(0)
                self.assertEqual([entry["id"] for entry in calls], [[1], [2]])
                self.assertTrue(all(entry["to_peer"] == -1009 for entry in calls))
                states = queue.connection.execute("select state from forwarded order by rowid").fetchall()
                self.assertEqual(states, [("protected",), ("sent",), ("removed_source",)])
            finally:
                sender.cancel()
                await asyncio.gather(sender, return_exceptions=True)
                queue.close()
