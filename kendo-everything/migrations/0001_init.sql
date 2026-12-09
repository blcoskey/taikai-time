-- Kendo Everything: people, events (taikai and shinsa) and who may score them.

-- Signed-in people and their site role. Site admins named in the ADMIN_EMAILS secret are
-- admins even when they are not in this table, so the first admin can always get in.
CREATE TABLE IF NOT EXISTS users (
  email      TEXT PRIMARY KEY,               -- lower case
  name       TEXT NOT NULL DEFAULT '',
  role       TEXT NOT NULL CHECK (role IN ('admin', 'organiser', 'scorer')),
  added_by   TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per taikai or shinsa. data holds the whole event as JSON (competitions, entries,
-- fights, shinpan, schedule). Saves are compare-and-set on rev, so two people never overwrite
-- each other: zero rows changed means someone saved first.
CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  slug       TEXT NOT NULL UNIQUE,
  kind       TEXT NOT NULL CHECK (kind IN ('taikai', 'shinsa')),
  name       TEXT NOT NULL,
  date       TEXT NOT NULL DEFAULT '',       -- YYYY-MM-DD
  status     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'done')),
  data       TEXT NOT NULL DEFAULT '{}',
  rev        INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Scorers assigned to an event. A scorer can only enter match results for these events.
CREATE TABLE IF NOT EXISTS event_scorers (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  email    TEXT NOT NULL,
  PRIMARY KEY (event_id, email)
);

-- Who changed what, newest last. Kept small by the nightly clean-up.
CREATE TABLE IF NOT EXISTS audit (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       TEXT NOT NULL DEFAULT (datetime('now')),
  email    TEXT NOT NULL,
  event_id INTEGER,
  action   TEXT NOT NULL,
  detail   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_at ON audit (at);
