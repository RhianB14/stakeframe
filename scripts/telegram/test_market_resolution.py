from types import SimpleNamespace
import unittest

from market_client import market_paths
from market_resolution import resolve


def market(name, kind, options, *, title="", question="", line=None, **changes):
    return {
        "id": name, "slug": name, "sportsMarketType": kind, "outcomes": options,
        "groupItemTitle": title, "question": question or title, "line": line,
        "clobTokenIds": [name + "-one", name + "-two"], "acceptingOrders": True,
        **changes,
    }


def catalog(entries, **event_fields):
    return lambda kind, slug: {"slug": slug, "markets": entries, **event_fields} if slug == "the-event" else {}


class MarketResolutionTests(unittest.TestCase):
    def test_totals_require_the_exact_line_and_full_game_market(self):
        wrong_line = market("different-total", "totals", ["Over", "Under"], title="O/U 2.5", line=2.5)
        first_half = market("first-half", "first_half_totals", ["Over", "Under"], title="1st Half O/U 3.5", line=3.5)
        right = market("full-total", "totals", ["Over", "Under"], title="O/U 3.5", line=3.5)
        event = {"gameId": 123, "markets": [wrong_line]}
        sibling = {"gameId": 123, "markets": [first_half, right]}
        result = resolve(["/event/the-event"], "Mais de 3,5 gols",
                         lambda kind, slug: sibling if slug.endswith("-more-markets") else event)
        self.assertEqual((result["status"], result["outcome"], result["market"]),
                         ("Mercado identificado", "Over", "O/U 3.5"))
        sibling["gameId"] = 50
        self.assertEqual(resolve(["/event/the-event"], "Mais de 3,5 gols",
                                 lambda kind, slug: sibling if slug.endswith("-more-markets") else event),
                         {"status": "Seleção exige revisão"})

    def test_selects_the_map_number_and_marks_closed_markets(self):
        match = market("match", "moneyline", ["Alpha Team", "Beta"], title="Match Winner")
        one = market("map-one", "child_moneyline", ["Alpha Team", "Beta"], title="Game 1 Winner")
        two = market("map-two", "child_moneyline", ["Alpha Team", "Beta"], title="Game 2 Winner",
                     closed=True, acceptingOrders=False, version="v2", positionIds=["x","y"])
        result = resolve(["/event/the-event"], "Alpha Team vence o Game 2", catalog([match, one, two]))
        self.assertEqual((result["status"], result["market"], result["outcome"]),
                         ("Mercado encerrado", "Game 2 Winner", "Alpha Team"))

    def test_double_chance_requires_a_verified_three_way_market(self):
        home = market("home", "moneyline", '["Yes","No"]', title="Alpha Club",
                      question="Will Alpha Club win on 2026-12-11?")
        away = market("away", "moneyline", ["Yes", "No"], title="Beta Club",
                      question="Will Beta Club win on 2026-12-11?")
        draw = market("draw", "moneyline", ["Yes", "No"], title="Draw",
                      question="Will Alpha Club vs. Beta Club end in a draw?")
        result = resolve(["/event/the-event"], "Dupla chance Alpha Club", catalog([home, away, draw], negRisk=True))
        self.assertEqual(result["outcome"], "No")
        self.assertEqual(result["market"], away["question"])
        for source in (catalog([home, away]), catalog([home, away, draw], negRisk=False)):
            self.assertEqual(resolve(["/event/the-event"], "Dupla chance Alpha Club", source),
                             {"status": "Seleção exige revisão"})

    def test_does_not_choose_between_multiple_market_matches(self):
        one = market("first", "moneyline", ["Alpha Club", "Beta Club"])
        second = market("second", "moneyline", ["Alpha Club", "Beta Club"])
        self.assertEqual(resolve(["/event/the-event"], "Alpha Club vence", catalog([one, second])),
                         {"status": "Mercado ambíguo"})
        chosen = resolve(["/event/the-event/second"], "Alpha Club vence", catalog([one, second]))
        self.assertEqual(chosen["outcome"], "Alpha Club")

    def test_keeps_only_public_polymarket_links_and_strips_query_parameters(self):
        signal = SimpleNamespace(
            message="https://not-polymarket.com/event/bait https://polymarket.com/event/the-event?ref=sample",
            get_entities_text=lambda: [(SimpleNamespace(url="https://polymarket.com/event/the-event"), "Ver mercado")],
            reply_markup=SimpleNamespace(rows=[SimpleNamespace(buttons=[
                SimpleNamespace(url="https://polymarket.com@sample.test/event/bait")
            ])]),
        )
        self.assertEqual(market_paths(signal), ["/event/the-event"])
