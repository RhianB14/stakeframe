"""Refresh the local signal dashboard from a restricted preview SSH key."""
import argparse
from pathlib import Path
import subprocess
import time

from market_client import MarketClient


def publish_preview(command, target):
    response = subprocess.run(
        command, encoding="utf-8", capture_output=True, timeout=14, check=True,
    ).stdout
    if not response.startswith("<!doctype html>") or "<title>Sinais do Telegram · StakeFrame</title>" not in response:
        raise ValueError("Prévia remota inválida.")
    if target.exists() and target.read_text(encoding="utf-8") == response:
        return
    staged = target.with_suffix(".sync.tmp")
    staged.write_text(response, encoding="utf-8")
    staged.replace(target)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    command = MarketClient(args.config).command
    last_status = None
    while True:
        try:
            publish_preview(command, args.output)
            status = "PREVIA_REMOTA_ATUALIZADA"
        except (OSError, ValueError, subprocess.SubprocessError):
            status = "PREVIA_REMOTA_INDISPONIVEL"
        if status != last_status:
            print(status, flush=True)
            last_status = status
        if args.once:
            return int(status != "PREVIA_REMOTA_ATUALIZADA")
        time.sleep(20)


if __name__ == "__main__":
    raise SystemExit(main())
