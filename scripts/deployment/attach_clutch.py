"""Generate, without replacing the running observer, its CLUTCH-enabled copy."""
import argparse
from pathlib import Path


def render(source):
    begin = "        client.add_event_handler(receive, events.NewMessage(chats=list(sources), incoming=True))"
    end = "        finally:\n            if sender:\n                sender.cancel()"
    if source.count(begin) != 1 or source.count(end) != 1 or "observe_clutch" in source:
        raise ValueError("Unexpected forwarder version")
    source = source.replace(begin, begin + '''
        clutch_task = None
        if os.environ.get("STAKEFRAME_CLUTCH_DIR"):
            from clutch_observer import observe_clutch
            clutch_task = asyncio.create_task(observe_clutch(client))''')
    source = source.replace(end, '''        finally:
            if clutch_task:
                clutch_task.cancel()
                await asyncio.gather(clutch_task, return_exceptions=True)
            if sender:
                sender.cancel()''')
    compile(source, "forward_signals.py", "exec")
    return source


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("source", type=Path)
    cli.add_argument("candidate", type=Path)
    args = cli.parse_args()
    result = render(args.source.read_text(encoding="utf-8-sig"))
    with args.candidate.open("x", encoding="utf-8") as output:
        output.write(result)
