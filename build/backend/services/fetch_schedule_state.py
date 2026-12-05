"""Persist schedule deadlines in Settings, independently of the in-memory timer."""

import datetime as dt
import json

from sqlalchemy import func

from models import Card, Setting, SyncLog

PREFIX = 'fetch_schedule_state:'


def timestamp(value):
    try:
        parsed = value if isinstance(value, dt.datetime) else dt.datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        return parsed.replace(tzinfo=dt.timezone.utc) if parsed.tzinfo is None else parsed.astimezone(dt.timezone.utc)
    except (ValueError, TypeError):
        return None


def read(db, key):
    row = db.get(Setting, PREFIX + key)
    try:
        value = json.loads(row.value) if row else {}
        return value if isinstance(value, dict) else {}
    except (ValueError, TypeError):
        return {}


def _write(db, key, value):
    row = db.get(Setting, PREFIX + key)
    if row is None:
        db.add(Setting(key=PREFIX + key, value=json.dumps(value)))
    else:
        row.value = json.dumps(value)
    db.flush()


def _legacy_price_anchor(db, key):
    if key == 'prices':
        value = db.query(func.max(SyncLog.finished_at)).filter(SyncLog.sync_type == 'price', SyncLog.status == 'success').scalar()
        return timestamp(value) or timestamp(db.query(func.max(Card.last_price_sync_success_at)).scalar())
    if key == 'graded_prices':
        prefix = 'pc_price_product:'
        latest = None
        for value, in db.query(Setting.value).filter(Setting.key >= prefix, Setting.key < prefix + '\uffff'):
            try:
                row = json.loads(value)
                checked = timestamp(row.get('full_checked_at')) if isinstance(row, dict) else None
                if checked and (latest is None or checked > latest):
                    latest = checked
            except (ValueError, TypeError):
                continue
        return latest
    return None


def prepare(db, key, interval_minutes, *, now=None, reset=False, immediate=False):
    now = now or dt.datetime.now(dt.timezone.utc)
    value = read(db, key)
    due = timestamp(value.get('next_run_at')) if value.get('interval_minutes') == interval_minutes else None
    if reset or due is None:
        anchor = None if reset else _legacy_price_anchor(db, key)
        due = (min(anchor, now) if anchor else now) + dt.timedelta(minutes=interval_minutes)
    if immediate:
        due = min(due, now)
    value.update(interval_minutes=interval_minutes, next_run_at=due.isoformat())
    _write(db, key, value)
    return due


def triggered(db, key, interval_minutes, result, *, now=None):
    now = now or dt.datetime.now(dt.timezone.utc)
    value = read(db, key)
    value.update(interval_minutes=interval_minutes, next_run_at=(now + dt.timedelta(minutes=interval_minutes)).isoformat(),
                 last_triggered_at=now.isoformat(), last_result=result.get('status'), last_job_id=result.get('job_id'))
    _write(db, key, value)


def price_freshness(db, key, success_at, attempt_at=None):
    from services.fetch_schedules import minutes
    interval = minutes(db, key)
    success, attempt = timestamp(success_at), timestamp(attempt_at)
    return {'last_successful_fetch_at': success.isoformat() if success else None,
            'last_fetch_attempt_at': attempt.isoformat() if attempt else None, 'interval_minutes': interval,
            'stale': success is None or dt.datetime.now(dt.timezone.utc) - success > dt.timedelta(minutes=interval)}
