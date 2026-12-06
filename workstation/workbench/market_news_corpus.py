"""Revision-preserving local news inputs for point-in-time research."""
from contextlib import closing, contextmanager
from datetime import datetime
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import Path
from datetime import timezone, timedelta
import json
import re
import sqlite3

CHINA = timezone(timedelta(hours=8))
KINDS = {"news": "flash", "major_news": "article", "anns_d": "announcement",
         "irm_qa_sh": "qa", "irm_qa_sz": "qa", "research_report": "report",
         "cctv_news": "transcript", "npr": "policy"}
MEDIA = {"news": "新浪财经", "major_news": "新闻通讯", "anns_d": "上市公司公告",
         "irm_qa_sh": "上证e互动", "irm_qa_sz": "深交所互动易", "research_report": "券商研报",
         "cctv_news": "央视新闻联播", "npr": "国家政策库"}


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False)


def digest(value):
    return sha256(_json(value).encode()).hexdigest()


class _PlainText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden += 1
        if tag in ("p", "div", "br", "tr", "li"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.hidden = max(0, self.hidden - 1)

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def plain(value):
    value = str(value or "").strip()
    if re.search(r"</?[a-zA-Z][\w:-]*(?:\s|/?>)", value):
        parser = _PlainText()
        parser.feed(value)
        parser.close()
        value = "\n".join(s.strip() for s in "".join(parser.parts).splitlines() if s.strip())
    return value


def _clocks(value):
    raw = str(value or "").strip()
    try:
        if re.fullmatch(r"\d{8}|\d{4}-\d{2}-\d{2}", raw):
            return None, datetime.strptime(raw.replace("-", ""), "%Y%m%d").date().isoformat(), "date"
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        dt = dt.replace(tzinfo=CHINA) if dt.tzinfo is None else dt.astimezone(CHINA)
        return dt.isoformat(), dt.date().isoformat(), "timestamp"
    except ValueError:
        return None, None, "unknown"


def normalize(api, raw, safe_url):
    kind = KINDS[api]
    question = plain(raw.get("q"))
    text = plain(raw.get("content") or raw.get("content_html") or raw.get("summary"))
    if kind == "qa":
        text = "\n".join(t for t in (question, plain(raw.get("a"))) if t)
    title = plain(raw.get("title")) or question
    synthetic = not title
    if synthetic and text:
        title = re.split(r"(?<=[。！？])|\n", text, maxsplit=1)[0][:140]
    if not title:
        return None
    code = str(raw.get("ts_code") or "").strip().upper()
    symbols = [code] if re.fullmatch(r"\d{6}\.(?:SH|SZ|BJ)", code) else []
    source = raw.get("src") or raw.get("puborg") or raw.get("inst_csname") or MEDIA[api]
    clock = next((raw[k] for k in ("rec_time", "datetime", "pub_time", "pubtime", "ann_date", "trade_date", "date")
                  if raw.get(k)), None)
    published_at, published_date, precision = _clocks(clock)
    if api == "anns_d" and published_at and datetime.fromisoformat(published_at).time().isoformat() == "00:00:00":
        # This feed supplies midnight placeholders alongside the disclosure date.
        published_at, precision = None, "date"
    original_link = str(raw.get("url") or "").strip()
    # Provider IDs / document URLs survive a change of headline or body. Without
    # either, retain distinct same-second flashes rather than merging by clock.
    identity = raw.get("id") or raw.get("news_id")
    if not identity and original_link:
        # Rolling media pages publish multiple timestamped dispatches on one URL.
        identity = [original_link, clock] if api == "major_news" else original_link
    if kind == "qa" and not identity:
        identity = [code, raw.get("trade_date"), question]
    if not identity:
        identity = [source, clock, code, title if not synthetic else text]
    return {"provider": "dataapi", "provider_name": "本机财经资讯", "api_name": api,
            "kind": kind, "provider_id": api + "/" + digest(identity), "source": str(source),
            "title": title, "title_derived": synthetic, "text": text, "url": safe_url(original_link),
            "symbols": symbols, "industry": str(raw.get("industry") or raw.get("ind_name") or ""),
            "topic": raw.get("ptype"), "published_at": published_at, "published_date": published_date,
            "published_at_raw": str(clock) if clock else None, "time_precision": precision,
            "publication_clock": "Asia/Shanghai" if precision == "timestamp" else None,
            "cluster_id": sha256(title.casefold().encode()).hexdigest()[:24],
            "symbol_mapping": "provider_ts_code" if symbols else "unmapped",
            "raw_body_stored": bool(text), "raw_record_stored": True, "retracted": bool(raw.get("retracted")),
            "source_content_hash": digest(raw), "summary": "", "summary_created_at": None,
            "evidence_status": "provider_observation", "schema_version": 1}


def _instant(value):
    stamp = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("NEWS_AWARE_TIMESTAMP_REQUIRED")
    return stamp.timestamp()


class NewsCorpus:
    def __init__(self, root):
        self.path = Path(root) / "news_corpus.sqlite3"
        self.legacy = Path(root) / "events.json"
        self._legacy_signature = None

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=20)) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS revisions (
                    provider TEXT NOT NULL, identity TEXT NOT NULL, revision INTEGER NOT NULL,
                    content_hash TEXT NOT NULL, observed REAL NOT NULL, published REAL,
                    published_date TEXT, kind TEXT NOT NULL, symbol TEXT NOT NULL, industry TEXT,
                    retracted INTEGER NOT NULL, event TEXT NOT NULL, body TEXT NOT NULL, raw TEXT,
                    PRIMARY KEY(provider,identity,revision));
                CREATE INDEX IF NOT EXISTS revision_time ON revisions(observed);
                CREATE TABLE IF NOT EXISTS collection (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            """)
            yield db

    def _insert(self, db, event, raw):
        event = event.copy()
        body = event.pop("text", "")
        symbols = event.get("symbols") or [""]
        published = event.get("published_at")
        db.execute("INSERT INTO revisions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
            event["provider"], event["provider_id"], event["revision"], event["content_hash"],
            _instant(event["available_at"]), _instant(published) if published else None,
            event.get("published_date"), event["kind"], symbols[0], event.get("industry", ""),
            int(bool(event.get("retracted"))), _json(event), body, _json(raw) if raw is not None else None))

    def ingest(self, api, records, stamp, receipt, safe_url, checkpoint=None):
        _instant(stamp)
        count = 0
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            for raw in records:
                event = normalize(api, raw, safe_url)
                if not event:
                    continue
                previous = db.execute("""SELECT content_hash, revision, json_extract(event,'$.first_seen_at')
                    FROM revisions WHERE provider='dataapi' AND identity=? ORDER BY revision DESC LIMIT 1""",
                    (event["provider_id"],)).fetchone()
                fingerprint = event["source_content_hash"]
                if previous and previous[0] == fingerprint:
                    continue
                event.update(content_hash=fingerprint, first_seen_at=previous[2] if previous else stamp,
                             available_at=stamp, retrieved_at=stamp, revision=(previous[1]+1 if previous else 1),
                             request_ids=receipt.get("request_ids", []), route=receipt.get("route"))
                self._insert(db, event, raw)
                count += 1
            if checkpoint:
                if checkpoint[0] == api + "/closed":
                    db.execute("""INSERT OR IGNORE INTO collection VALUES
                        (?,COALESCE((SELECT value FROM collection WHERE key=?),?))""",
                        (api + "/coverage_start", *checkpoint))
                db.execute("INSERT OR REPLACE INTO collection VALUES (?,?)", checkpoint)
        return count

    def checkpoints(self):
        with self.connect() as db:
            return dict(db.execute("SELECT key,value FROM collection"))

    def sync_legacy(self):
        if not self.legacy.exists():
            return
        stat = self.legacy.stat()
        signature = (stat.st_mtime_ns, stat.st_size)
        if self._legacy_signature == signature:
            return
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            saved = db.execute("SELECT value FROM collection WHERE key='legacy'").fetchone()
            old_sig, old_count = json.loads(saved[0]) if saved else (None, 0)
            if old_sig != list(signature):
                history = json.loads(self.legacy.read_text(encoding="utf8"))
                for old in history[old_count if old_count <= len(history) else 0:]:
                    if not old.get("available_at"):
                        continue
                    event = dict(old, provider=old.get("provider","ffd"), kind="article", symbols=[],
                                 industry="", raw_record_stored=False)
                    clock, day, precision = _clocks(event.get("published_at"))
                    event.update(published_at=clock, published_date=day, time_precision=precision)
                    exists = db.execute("SELECT 1 FROM revisions WHERE provider=? AND identity=? AND revision=?",
                        (event["provider"], event["provider_id"], event["revision"])).fetchone()
                    if not exists:
                        self._insert(db, event, None)
                db.execute("INSERT OR REPLACE INTO collection VALUES ('legacy',?)", (_json([signature,len(history)]),))
        self._legacy_signature = signature

    def query(self, cutoff, *, symbols=None, kinds=None, industry=None, date=None, limit=200,
              offset=0, include_raw=False, paid_only=False, preview=False, observed_after=None):
        # Resolve revisions at the cutoff BEFORE filtering mutable attributes.
        # The same transaction sees a consistent set during concurrent ingestion.
        clock = _instant(cutoff)
        local_day = datetime.fromtimestamp(clock, CHINA).date().isoformat()
        values = [clock, clock, local_day]
        restrict = "AND provider='dataapi'" if paid_only else ""
        where = ["chosen=1", "NOT retracted", "(published IS NULL OR published<=?)",
                 "(published_date IS NULL OR published_date<=?)"]
        if observed_after is not None:
            where.append("observed>?")
            values.append(_instant(observed_after))
        for field, selected in (("symbol", symbols), ("kind", kinds)):
            if selected is not None:
                selected = [selected] if isinstance(selected, str) else list(selected)
                if not selected:
                    return []
                where.append(field+" IN (" + ",".join("?" for _ in selected) + ")")
                values.extend(selected)
        if industry:
            where.append("industry=?")
            values.append(industry)
        if date:
            where.append("published_date=?")
            values.append(str(date))
        if not isinstance(limit, int) or not 1 <= limit <= 5000 or not isinstance(offset,int) or offset < 0:
            raise ValueError("NEWS_PAGINATION_INVALID")
        values.extend([limit, offset])
        body = "substr(r.body,1,280)" if preview else "r.body"
        with self.connect() as db:
            query = f"""WITH visible AS (
                SELECT rowid AS rid, symbol, kind, industry, published_date, published, retracted,
                       COALESCE(published,cast(strftime('%s',published_date||'T00:00:00+08:00') AS REAL),
                                observed) AS sort_time, observed, identity, provider,
                       ROW_NUMBER() OVER(PARTITION BY provider,identity ORDER BY revision DESC) AS chosen
                FROM revisions WHERE observed<=? {restrict})
                SELECT r.event, {body}, {('r.raw' if include_raw else 'NULL')}
                FROM (SELECT rid, sort_time, observed, identity, provider FROM visible WHERE {' AND '.join(where)}
                      ORDER BY sort_time DESC, observed DESC, provider, identity LIMIT ? OFFSET ?) selected
                JOIN revisions r ON r.rowid=selected.rid
                ORDER BY selected.sort_time DESC, selected.observed DESC, selected.provider, selected.identity"""
            result = []
            for encoded, text, raw in db.execute(query, values):
                item = json.loads(encoded)
                item["text"] = text
                if include_raw:
                    item["raw_record"] = json.loads(raw) if raw is not None else None
                result.append(item)
            return result
