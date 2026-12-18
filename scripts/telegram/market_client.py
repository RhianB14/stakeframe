"""Send market identification queries through the read-only observer SSH key."""
import asyncio
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import urlsplit

from market_resolution import LINK, resolve


def market_paths(message):
    text = getattr(message, "message", "") or ""
    candidates = re.findall(r"https?://[^\s<>]+", text)
    if hasattr(message, "get_entities_text"):
        for entity, value in message.get_entities_text():
            candidates.append(getattr(entity, "url", None) or value)
    for row in getattr(getattr(message, "reply_markup", None), "rows", ()) or ():
        candidates.extend(button.url for button in row.buttons if getattr(button, "url", None))
    paths = set()
    for candidate in candidates:
        try:
            url = urlsplit(candidate)
        except (ValueError, TypeError):
            continue
        if url.scheme == "https" and url.netloc.lower() in {"polymarket.com", "www.polymarket.com"} and LINK.fullmatch(url.path):
            paths.add(url.path.rstrip("/"))
    return sorted(paths)


class LocalMarketClient:
    async def resolve(self, message, selection):
        return await asyncio.to_thread(resolve, market_paths(message), selection)


class MarketClient:
    def __init__(self, config_path):
        config = json.loads(Path(config_path).read_text(encoding="utf-8"))
        host, identity = config["host"], Path(config["identity"])
        if not isinstance(host, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}", host):
            raise ValueError("Endereço inválido do observador de mercado.")
        if not identity.is_absolute() or not identity.is_file():
            raise ValueError("Chave do observador de mercado indisponível.")
        self.command = [
            "ssh", "-F", "none", "-T", "-o", "BatchMode=yes",
            "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=5",
            "-o", "IdentitiesOnly=yes", "-i", str(identity), f"stakeframe-signals@{host}",
        ]

    def lookup(self, paths, selection):
        payload = json.dumps({"paths": paths, "selection": selection}, ensure_ascii=True)
        completed = subprocess.run(
            self.command, input=payload + "\n", encoding="utf-8",
            capture_output=True, timeout=18, check=True,
        )
        result = json.loads(completed.stdout)
        if not isinstance(result, dict) or not isinstance(result.get("status"), str):
            raise ValueError("Resposta inválida do observador de mercado.")
        fields = {
            field: value
            for field in ("status", "market", "outcome", "url")
            if isinstance(value := result.get(field), str)
        }
        url = urlsplit(fields.get("url", ""))
        if url.scheme != "https" or url.netloc != "polymarket.com" or not LINK.fullmatch(url.path):
            fields.pop("url", None)
        return fields

    async def resolve(self, message, selection):
        paths = market_paths(message)
        if not paths:
            return {"status": "Sem link de mercado"}
        try:
            return await asyncio.to_thread(self.lookup, paths, selection)
        except (OSError, ValueError, subprocess.SubprocessError):
            return {"status": "Observador de mercado indisponível"}
