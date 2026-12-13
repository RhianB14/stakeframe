"""Read-only companion for the already authorized Telegram observer."""
import asyncio
import json
import logging
import os
from pathlib import Path
import re
import time
import unicodedata
from urllib.parse import urlsplit

BOT_ID = 9214689504
BOT_NAME = "clutch_smart_bot"


def parse_alert(message):
    if (message.sender_id != BOT_ID or message.chat_id != BOT_ID or message.out
            or message.fwd_from or message.edit_date):
        return None
    text = message.message or ""
    if not re.match(r"^⚡\s*CLUTCH PICK\s*·", text):
        return None
    bet = re.findall(r"(?m)^✅\s*Bet:\s*([^\n]+?)\s*@\s*(\d{1,2}(?:\.\d+)?)¢\s*$", text)
    prob = re.findall(r"(?m)^🧠\s*AI:\s*(\d{1,3}(?:\.\d+)?)%", text)
    conf = re.findall(r"(?m)^🔥\s*Confidence:[^\n]*?([1-5])/5\s*$", text)
    urls = [urlsplit(getattr(getattr(button, "type", button), "url", "") or "")
            for row in getattr(message.reply_markup, "rows", []) for button in row.buttons]
    slugs = {u.path.split("/")[2] for u in urls
             if u.scheme == "https" and u.netloc == "polymarket.com"
             and re.fullmatch(r"/event/[a-z0-9][a-z0-9-]{1,155}/?", u.path)}
    if not (len(bet) == len(prob) == len(conf) == len(slugs) == 1):
        return None
    side, cents = bet[0]
    while side and (unicodedata.category(side[0]) in ("So", "Mn", "Cf", "Sk") or side[0].isspace()):
        side = side[1:]
    if not 0 < len(side) <= 110 or not 0 < float(cents) < 100 or not 0 < float(prob[0]) <= 100:
        return None
    return dict(id=message.id, sent=int(message.date.timestamp()*1000),
                slug=slugs.pop(), side=side, price=float(cents)/100,
                probability=float(prob[0])/100, confidence=int(conf[0]))


async def snapshot(client, bot, directory):
    messages = await client.get_messages(bot, limit=50)
    now = int(time.time()*1000)
    alerts = []
    for message in reversed(messages):
        if not message.date or message.date.timestamp()*1000 <= now-900000:
            continue
        item = parse_alert(message)
        if item:
            alerts.append(item)
        elif "CLUTCH PICK" in (message.message or ""):
            logging.warning("CLUTCH_FORMAT_UNSUPPORTED")
    tmp = directory / ".alerts.tmp"
    with tmp.open("w", encoding="utf-8") as stream:
        json.dump({"sampled": now, "alerts": alerts}, stream, ensure_ascii=False)
    # Only the sanitized snapshot is exposed inside the read-only bind mount.
    # The host parent remains private to the Telegram service (0700).
    tmp.chmod(0o644)
    os.replace(tmp, directory / "alerts.json")
    return len(alerts)


async def observe_clutch(client):
    directory = Path(os.environ["STAKEFRAME_CLUTCH_DIR"])
    bot = None
    while True:
        interval = 15
        try:
            if not bot:
                entity = await client.get_entity(BOT_NAME)
                if (not entity.bot or entity.id != BOT_ID or
                        (entity.username or "").lower() != BOT_NAME):
                    raise ValueError("CLUTCH_SOURCE")
                bot = entity
            await snapshot(client, bot, directory)
        except Exception as exc:
            logging.warning("CLUTCH_OBSERVER_RETRY")
            interval = max(60, getattr(exc, "seconds", 0) or 0)
        await asyncio.sleep(interval)
