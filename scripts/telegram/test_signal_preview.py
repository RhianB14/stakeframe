from datetime import datetime, timezone
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from forward_signals import Outbox, review_protected
from preview_sync import publish_preview
from signal_preview import SignalPreview, signal_fields


SOURCES = {-1001234: "BOT DO FM", -1002345: "Pomet Chasing", -1003456: "Pomet Consensus"}
WHEN = datetime(2026, 12, 11, 15, 30, tzinfo=timezone.utc)
SAMPLE = """
🎯 Perfil fictício
Jogo: Aurora x Central
Entrada: Central vence o Game 1
Cotação: 57.0% (Odd 1.75)
Nota privada fora da prévia
"""


class SignalPreviewTests(unittest.IsolatedAsyncioTestCase):
    def test_recognizes_the_public_polymarket_quote_and_leaves_unknown_formats_for_review(self):
        self.assertEqual(
            signal_fields(SAMPLE, "BOT DO FM"),
            ("Aurora x Central", "", "Central vence o Game 1", "57.0% (Odd 1.75)", "Campos reconhecidos"),
        )
        self.assertEqual(
            signal_fields(
                "🏟 Jogo: Rio x Serra\nMercado: Gols\nEntrada: Mais de 3.5 gols\n"
                "Cotação Pinnacle: 63.4% (Odd 1.58)\nCotação Poly: 61.0% (Odd 1.64)",
                "Pomet Chasing",
            ),
            ("Rio x Serra", "Gols", "Mais de 3.5 gols", "61.0% (Odd 1.64)", "Campos reconhecidos"),
        )
        self.assertEqual(signal_fields("Jogo: Aurora x Central", "Pomet Consensus")[4], "Revisar formato")
        self.assertEqual(signal_fields(None, "BOT DO FM")[4], "Sem texto disponível")

    def test_chasing_leaves_the_quote_pending_when_only_reference_or_unlabeled_odds_exist(self):
        base = "Jogo: Aurora x Central\nEntrada: Central\n"
        for line in (
            "Cotação Pinnacle: 63% (Odd 1.59)",
            "Cotação Pinnacle: 63% (Odd 1.59)\nCotação: 61% (Odd 1.64)",
            "Odd: 1.64",
            "Cotação Poly: indisponível\nCotação: 61% (Odd 1.64)",
        ):
            with self.subTest(line=line):
                self.assertEqual(
                    signal_fields(base + line, "Pomet Chasing")[3:],
                    ("", "Cotação Polymarket pendente"),
                )
        self.assertEqual(
            signal_fields(base + "Odd Polymarket: 1.64", "Pomet Chasing")[3:],
            ("1.64", "Campos reconhecidos"),
        )

    def test_sync_replaces_the_local_preview_only_with_a_complete_dashboard(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "preview.html"
            target.write_text("anterior", encoding="utf-8")
            command = ["ssh", "observer"]
            with patch("preview_sync.subprocess.run", return_value=SimpleNamespace(stdout="erro remoto")):
                with self.assertRaises(ValueError):
                    publish_preview(command, target)
            self.assertEqual(target.read_text(encoding="utf-8"), "anterior")

            html = "<!doctype html><title>Sinais do Telegram · StakeFrame</title><p>Mercado identificado</p>"
            with patch("preview_sync.subprocess.run", return_value=SimpleNamespace(stdout=html)):
                publish_preview(command, target)
            self.assertEqual(target.read_text(encoding="utf-8"), html)

    async def test_reads_only_detected_protected_messages_and_builds_a_safe_preview(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            queue = Outbox(root / "outbox.sqlite")
            try:
                queue.add(-1001234, 4, -47)
                queue.add(-1002345, 5, -47)
                queue.add(-1009999, 6, -47)
                for source, message, random_id in queue.pending(-47):
                    if source != -1002345:
                        queue.finish(random_id, "protected")
                preview = SignalPreview(root, queue.connection, SOURCES)
                calls = []

                class Telegram:
                    async def get_messages(self, source, *, ids):
                        calls.append((source, ids))
                        text = SAMPLE.replace("Aurora x Central", "<script>exemplo</script>")
                        return SimpleNamespace(id=ids, date=WHEN, message=text)

                errors = SimpleNamespace(FloodWaitError=OSError, RPCError=RuntimeError)
                await review_protected(Telegram(), preview, dict(SOURCES), -47, errors)
                await review_protected(Telegram(), preview, dict(SOURCES), -47, errors)
                self.assertEqual(calls, [("BOT DO FM", 4)])
                page = preview.path.read_text(encoding="utf-8")
                self.assertIn("11/12/2026 12:30", page)
                self.assertIn("https://t.me/c/1234/4", page)
                self.assertIn("&lt;script&gt;exemplo&lt;/script&gt;", page)
                self.assertNotIn("<script>", page)
                self.assertNotIn("Nota privada", page)
                self.assertEqual(queue.connection.execute("select count(*) from signal_preview").fetchone(), (1,))
                self.assertEqual(queue.connection.execute("select state from forwarded where message=4").fetchone(), ("protected",))

                class Observer:
                    async def resolve(self, message, selection):
                        self_id = message.id
                        self_selection = selection
                        calls.append((self_id, self_selection))
                        return {"status": "Mercado identificado", "market": "Game 1 Winner", "outcome": "Central"}

                await review_protected(Telegram(), preview, dict(SOURCES), -47, errors, Observer())
                self.assertEqual(calls[-2:], [("BOT DO FM", 4), (4, "Central vence o Game 1")])
                page = preview.path.read_text(encoding="utf-8")
                self.assertIn("Mercado identificado", page)
                self.assertIn("Game 1 Winner · Central", page)
            finally:
                queue.close()
