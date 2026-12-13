import unittest
from datetime import datetime, timezone
from types import SimpleNamespace as Obj
from clutch_observer import BOT_ID, parse_alert


class Alerts(unittest.TestCase):
    def setUp(self):
        self.button = Obj(url="https://polymarket.com/event/alpha-beta")
        self.message = Obj(id=42, date=datetime.now(timezone.utc), chat_id=BOT_ID,
                           sender_id=BOT_ID, fwd_from=None, out=False, edit_date=None,
                           message="⚡ CLUTCH PICK · Test\n✅ Bet: 🛡 Alpha @ 62¢\n"
                                   "🧠 AI: 65% · Edge: +4 pp\n🔥 Confidence: ▰▰▰▱▱ 3/5",
                           reply_markup=Obj(rows=[Obj(buttons=[Obj(type=self.button)])]))

    def test_two_button_shapes_and_minimal_fields(self):
        result = parse_alert(self.message)
        self.assertEqual(result["side"], "Alpha")
        self.assertAlmostEqual(result["price"], 0.62)
        self.assertEqual(result["confidence"], 3)
        self.assertNotIn("message", result)
        self.message.reply_markup.rows[0].buttons = [self.button]
        self.assertEqual(parse_alert(self.message), result)

    def test_wrong_origin(self):
        for field, val in (("sender_id", 1), ("chat_id", 2), ("out", True),
                           ("fwd_from", True), ("edit_date", True)):
            with self.subTest(field=field):
                self.assertIsNone(parse_alert(Obj(**{**vars(self.message), field: val})))

    def test_reject_ambiguous_url_and_changed_format(self):
        self.message.reply_markup.rows[0].buttons.append(Obj(url="https://polymarket.com/event/other"))
        self.assertIsNone(parse_alert(self.message))
        self.message.reply_markup.rows[0].buttons.pop()
        self.button.url = "https://polymarket.com.invalid/event/alpha-beta"
        self.assertIsNone(parse_alert(self.message))


if __name__ == "__main__":
    unittest.main()
