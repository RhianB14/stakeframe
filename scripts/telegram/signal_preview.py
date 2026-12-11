"""Project recognized Telegram signal fields onto a private, local preview."""
from datetime import datetime, timedelta, timezone
from html import escape
from pathlib import Path
import re

BRASILIA = timezone(timedelta(hours=-3))
LABEL = re.compile(
    r"^[^\w]*(jogo|evento|mercado|entrada|seleção|cotação(?:\s+(?:poly(?:market)?|pinnacle))?"
    r"|odd(?:\s+poly(?:market)?)?)\s*:\s*(.+?)\s*$", re.I
)
QUOTE = re.compile(r"^\d{1,3}(?:[.,]\d+)?\s*%(?:\s*\(\s*odd\s+\d+(?:[.,]\d+)?\s*\))?$|^(?:odd\s+)?\d+(?:[.,]\d+)?$", re.I)


def signal_fields(text, origin):
    fields = {}
    for line in (text or "").splitlines():
        match = LABEL.fullmatch(line)
        if match:
            label, value = match.groups()
            fields.setdefault(" ".join(label.lower().split()), value[:240])
    event = fields.get("jogo") or fields.get("evento") or ""
    selection = fields.get("entrada") or fields.get("seleção") or ""
    polymarket_quote = (
        fields.get("cotação polymarket") or fields.get("cotação poly")
        or fields.get("odd polymarket") or fields.get("odd poly") or ""
    )
    chasing = origin == "Pomet Chasing"
    quote = polymarket_quote if chasing else polymarket_quote or fields.get("cotação") or fields.get("odd") or ""
    if not QUOTE.fullmatch(quote):
        quote = ""
    if event and selection and quote:
        status = "Campos reconhecidos"
    elif not text or not text.strip():
        status = "Sem texto disponível"
    elif chasing and (event or selection) and not quote:
        status = "Cotação Polymarket pendente"
    else:
        status = "Revisar formato"
    return event, fields.get("mercado", ""), selection, quote, status


class SignalPreview:
    def __init__(self, directory, connection, sources, export_path=None):
        self.connection = connection
        self.sources = sources
        self.path = export_path or Path(directory) / "sinais-telegram.html"
        self.exported = export_path is not None
        with self.connection:
            self.connection.execute(
                """create table if not exists signal_preview (
                     source integer not null, message integer not null, observed_at integer not null,
                     event text not null, market text not null, selection text not null,
                     quote text not null, status text not null,
                     primary key (source,message)
                   )"""
            )
            self.connection.execute(
                """create table if not exists signal_market_preview (
                     source integer not null, message integer not null, status text not null,
                     market text not null, outcome text not null, url text not null,
                     primary key (source,message)
                   )"""
            )
        self.render()

    def record(self, source, message, date, text):
        if source not in self.sources:
            return
        fields = signal_fields(text, self.sources[source])
        with self.connection:
            self.connection.execute(
                """insert into signal_preview values(?,?,?,?,?,?,?,?)
                   on conflict(source,message) do update set
                     observed_at=excluded.observed_at, event=excluded.event, market=excluded.market,
                     selection=excluded.selection, quote=excluded.quote, status=excluded.status""",
                (source, message, int(date.timestamp()), *fields),
            )
        self.render()
        return fields[2]

    def record_market(self, source, message, result):
        with self.connection:
            self.connection.execute(
                """insert into signal_market_preview values(?,?,?,?,?,?)
                   on conflict(source,message) do update set status=excluded.status,
                     market=excluded.market, outcome=excluded.outcome, url=excluded.url""",
                (source, message, *(result.get(field, "") for field in ("status", "market", "outcome", "url"))),
            )
        self.render()

    def protected_to_review(self, destination, include_markets=False):
        return self.connection.execute(
            """select f.source,f.message from forwarded f
               where f.destination=? and f.state='protected' and f.source in (?,?,?)
                 and (not exists(select 1 from signal_preview p
                                 where p.source=f.source and p.message=f.message)
                      or (? and not exists(select 1 from signal_market_preview m
                                           where m.source=f.source and m.message=f.message
                                             and m.status not like '%indisponível')))
               order by f.rowid desc limit 20""",
            (destination, *self.sources, include_markets),
        ).fetchall()

    def render(self):
        totals = {source: (0, 0) for source in self.sources}
        items = self.connection.execute(
            """select source, count(*), sum(status='Campos reconhecidos')
               from signal_preview group by source"""
        )
        for source, total, recognized in items:
            if source in totals:
                totals[source] = (total, recognized)
        cards = "".join(
            f"<section><small>{escape(name)}</small><strong>{totals[source][0]}</strong>"
            f"<span>{totals[source][1]} com campos reconhecidos</span></section>"
            for source, name in self.sources.items()
        )
        entries = self.connection.execute(
            """select p.source,p.message,p.observed_at,p.event,p.market,p.selection,p.quote,p.status,
                      m.status,m.market,m.outcome,m.url
               from signal_preview p left join signal_market_preview m using(source,message)
               where p.source in (?,?,?)
               order by p.observed_at desc, p.message desc limit 100""",
            tuple(self.sources),
        )
        rows = []
        for row in entries:
            source, message, at, event, market, selection, quote, status, match, contract, outcome, url = row
            when = datetime.fromtimestamp(at, BRASILIA).strftime("%d/%m/%Y %H:%M")
            origin = escape(self.sources[source])
            peer = str(source)
            if re.fullmatch(r"-100[1-9][0-9]*", peer):
                origin = f'<a href="https://t.me/c/{peer[4:]}/{message}">{origin}</a>'
            game = f"{escape(event or '—')}<small>{escape(market)}</small>" if market else escape(event or "—")
            identified = escape(match or "—")
            if contract and outcome:
                detail = escape(f"{contract} · {outcome}")
                if url:
                    detail = f'<a href="{escape(url, quote=True)}">{detail}</a>'
                identified += f"<small>{detail}</small>"
            cells = (when, origin, game, escape(selection or "—"), escape(quote or "—"), escape(status), identified)
            rows.append("<tr>" + "".join(f"<td>{value}</td>" for value in cells) + "</tr>")
        body = "".join(rows) or '<tr><td colspan="7">Aguardando sinais dos canais configurados.</td></tr>'
        document = f"""<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="15">
<title>Sinais do Telegram · StakeFrame</title>
<style>
:root {{color-scheme:dark;font-family:system-ui,sans-serif;background:#101215;color:#eef0f2}}
body {{margin:0}} main {{max-width:1050px;margin:auto;padding:2rem 1rem}}
h1 {{margin:0;font-size:1.8rem}} p,small,span {{color:#b5bdc7}}
header {{margin-bottom:1.5rem}} .cards {{display:grid;gap:.75rem;
grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-bottom:1.5rem}}
section {{padding:1rem;border:1px solid #333941;border-radius:.65rem;background:#181c22}}
section strong {{display:block;margin:.25rem 0;color:#c9f267;font-size:1.6rem}}
section span,td small {{display:block;font-size:.85rem}}
.table {{overflow:auto;border:1px solid #333941;border-radius:.65rem}}
table {{width:100%;border-collapse:collapse;text-align:left}}
th,td {{padding:.7rem .85rem;border-bottom:1px solid #333941;vertical-align:top}}
th {{background:#181c22;font-size:.85rem}} td:first-child,td:nth-child(5) {{white-space:nowrap}}
tr:last-child td {{border-bottom:0}} a {{color:#c9f267}} h2 {{font-size:1.05rem}}
</style></head><body><main>
<header><h1>Sinais do Telegram</h1><p>Prévia local para conferência. Horários de Brasília.</p></header>
<div class="cards">{cards}</div>
<h2>Mensagens recentes</h2>
<div class="table"><table><thead><tr><th>Horário</th><th>Origem</th><th>Jogo e mercado</th>
<th>Seleção</th><th>Cotação</th><th>Leitura</th><th>Mercado Polymarket</th></tr></thead><tbody>{body}</tbody></table></div>
</main></body></html>"""
        temp = self.path.with_suffix(".tmp")
        temp.write_text(document, encoding="utf-8")
        if self.exported:
            temp.chmod(0o640)
        temp.replace(self.path)
