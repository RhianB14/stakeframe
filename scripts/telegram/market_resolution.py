"""Resolve Telegram signal selections from public Polymarket market data."""
import json
import re
import sys
import unicodedata
from decimal import Decimal, InvalidOperation
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

GAMMA = "https://gamma-api.polymarket.com"
SLUG = r"[a-z0-9]+(?:-[a-z0-9]+)*"
LINK = re.compile(rf"/(event|market)/({SLUG})(?:/({SLUG}))?/?")
TOTAL = re.compile(r"(mais de|menos de|over|under) (\d+(?:[.,]\d+)?) (?:gols|goals)")
WIN = re.compile(r"(.+?) (?:vence|wins)(?: (?:o |the )?(?:game|mapa|map) (\d+))?")
DOUBLE = re.compile(r"(?:dupla chance|double chance) (.+)")
YES_NO = {"yes", "no"}


def fold(text):
    return " ".join(
        "".join(c for c in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(c)).split()
    )


def words(text):
    return " ".join(re.findall(r"[a-z0-9]+", fold(text)))


def team_matches(signal, label):
    wanted = words(signal)
    actual = words(label)
    return bool(wanted and (wanted == actual or len(wanted) >= 4 and f" {wanted} " in f" {actual} "))


def values(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return []
    return value if isinstance(value, list) else []


def outcomes(market):
    return [value for value in values(market.get("outcomes")) if isinstance(value, str)]


def market_team(market):
    name = market.get("groupItemTitle")
    if not isinstance(name, str) or {words(item) for item in outcomes(market)} != YES_NO:
        return ""
    question = words(str(market.get("question") or ""))
    return name if re.fullmatch(rf"will {re.escape(words(name))} win on \d{{4}} \d{{2}} \d{{2}}", question) else ""


def winning_outcomes(market, team):
    name = market_team(market)
    if name:
        return [label for label in outcomes(market) if words(label) == "yes" and team_matches(team, name)]
    return [label for label in outcomes(market) if words(label) not in YES_NO and team_matches(team, label)]


def total_outcomes(market, line, outcome):
    try:
        same_line = Decimal(str(market.get("line"))) == line
    except InvalidOperation:
        return []
    if market.get("sportsMarketType") != "totals" or not same_line:
        return []
    # Full-game goals are cataloged as O/U. Other periods and statistic types
    # have separate market types or group titles.
    title = fold(str(market.get("groupItemTitle") or ""))
    if not re.fullmatch(r"o/u \d+(?:[.,]\d+)?", title):
        return []
    return [label for label in outcomes(market) if words(label) == outcome]


def double_chance(markets, team):
    rows = [market for market in markets if market.get("sportsMarketType") == "moneyline"]
    winners = [(market, market_team(market)) for market in rows if market_team(market)]
    draws = [
        market for market in rows
        if {words(item) for item in outcomes(market)} == YES_NO
        and re.fullmatch(r"will .+ end in a draw", words(str(market.get("question") or "")))
    ]
    if len(rows) != 3 or len(winners) != 2 or len(draws) != 1:
        return []
    intended = [market for market, name in winners if team_matches(team, name)]
    if len(intended) != 1:
        return []
    opponent = next(market for market, _ in winners if market is not intended[0])
    return [(opponent, label) for label in outcomes(opponent) if words(label) == "no"]


def match_markets(event, markets, selection):
    selection = fold(selection)
    if total := TOTAL.fullmatch(selection):
        line = Decimal(total[2].replace(",", "."))
        outcome = "over" if total[1] in ("mais de", "over") else "under"
        return [(market, label) for market in markets for label in total_outcomes(market, line, outcome)]
    if win := WIN.fullmatch(selection):
        team, game = win.groups()
        kind = "child_moneyline" if game else "moneyline"
        return [
            (market, label)
            for market in markets
            if market.get("sportsMarketType") == kind
            and (not game or words(str(market.get("groupItemTitle") or "")) == f"game {game} winner")
            for label in winning_outcomes(market, team)
        ]
    if double := DOUBLE.fullmatch(selection):
        if event.get("negRisk") is True:
            return double_chance(markets, double[1])
    return []


def public_get(kind, slug):
    request = Request(
        f"{GAMMA}/{kind}/slug/{slug}",
        headers={"Accept": "application/json", "User-Agent": "StakeFrame-Signal-Observer/1"},
        method="GET",
    )
    try:
        with urlopen(request, timeout=5) as response:
            data = json.load(response)
    except HTTPError as error:
        if error.code == 404:
            return {}
        raise
    return data if isinstance(data, dict) and data.get("slug") == slug else {}


def resolve(paths, selection, fetch=public_get):
    links = [link for path in sorted(set(paths)) if (link := LINK.fullmatch(path))]
    if not links:
        return {"status": "Sem link de mercado"}
    if len(links) != 1:
        return {"status": "Links de mercado ambíguos"}
    kind, slug, market_slug = links[0].groups()
    if kind == "market" and market_slug:
        return {"status": "Link de mercado inválido"}
    try:
        if kind == "market":
            market = fetch("markets", slug)
            markets = [market] if market else []
            event = {}
        else:
            event = fetch("events", slug)
            markets = list(event.get("markets") or [])
            if market_slug:
                markets = [market for market in markets if market.get("slug") == market_slug]
            elif TOTAL.fullmatch(fold(selection)) and event.get("gameId") and not slug.endswith("-more-markets"):
                sibling = fetch("events", slug + "-more-markets")
                if sibling.get("gameId") == event["gameId"]:
                    markets.extend(sibling.get("markets") or [])
    except (OSError, URLError, ValueError):
        return {"status": "Consulta Polymarket indisponível"}
    if not markets:
        return {"status": "Mercado não localizado"}
    candidates = {
        (market.get("conditionId") or market.get("id"), label): (market, label)
        for market, label in match_markets(event, markets, selection)
        if market.get("conditionId") or market.get("id")
    }
    if len(candidates) != 1:
        return {"status": "Mercado ambíguo" if candidates else "Seleção exige revisão"}
    market, outcome = next(iter(candidates.values()))
    ids = values(market.get("positionIds") if market.get("version") == "v2" else market.get("clobTokenIds"))
    if len(ids) != len(outcomes(market)) or not ids[outcomes(market).index(outcome)]:
        return {"status": "Identificador de seleção indisponível"}
    status = "Mercado identificado"
    if market.get("closed") is True:
        status = "Mercado encerrado"
    elif market.get("acceptingOrders") is not True:
        status = "Mercado sem ordens"
    result = {"status": status, "market": str(market.get("question") or "")[:240], "outcome": outcome[:100]}
    resolved_slug = market.get("slug")
    if isinstance(resolved_slug, str) and re.fullmatch(SLUG, resolved_slug):
        result["url"] = f"https://polymarket.com/event/{slug}/{resolved_slug}" if kind == "event" and resolved_slug != slug else (
            f"https://polymarket.com/{kind}/{slug}"
        )
    return result


def main():
    try:
        data = json.loads(sys.stdin.buffer.readline(8192))
        paths = data["paths"]
        selection = data["selection"]
        if not isinstance(paths, list) or len(paths) > 10 or any(
            not isinstance(path, str) or len(path) > 320 for path in paths
        ) or not isinstance(selection, str) or not 1 <= len(selection) <= 240:
            raise ValueError("request format")
        result = resolve(paths, selection)
    except (KeyError, TypeError, ValueError):
        result = {"status": "Sinal com dados insuficientes"}
    print(json.dumps(result, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    main()
