-- One row per chat the bot talks in: a private chat (id = the user's id) or a
-- group. Settings live here, so a group has its own time zone.
CREATE TABLE chats (
  id INTEGER PRIMARY KEY,                  -- Telegram chat id
  type TEXT NOT NULL DEFAULT 'private',    -- private, group, supergroup
  lang TEXT NOT NULL DEFAULT 'en',         -- en, fa
  zone TEXT NOT NULL DEFAULT 'UTC',        -- IANA name or a fixed offset like +03:30
  zone_set INTEGER NOT NULL DEFAULT 0,     -- 0 while the zone is only a guess
  date_order TEXT NOT NULL DEFAULT 'mdy',  -- how 03/04 is read: mdy or dmy
  default_time INTEGER NOT NULL DEFAULT 540, -- minutes after midnight, for a date without a time
  h12 INTEGER NOT NULL DEFAULT 0,          -- 12-hour clock in English
  snooze TEXT NOT NULL DEFAULT '15,30,60,180,1440', -- snooze buttons, in minutes
  pending TEXT,                            -- JSON: what the next message answers
  blocked INTEGER NOT NULL DEFAULT 0,      -- the bot can't write here any more
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  user_id INTEGER,                         -- who made it (in groups)
  text TEXT NOT NULL,
  rule TEXT,                               -- JSON repeat rule; NULL for a one-off
  next_at INTEGER,                         -- next scheduled time (Unix ms); NULL when none is left
  snooze_at INTEGER,                       -- a snooze, on top of the schedule
  due_at INTEGER,                          -- the earlier of the two: what delivery looks at
  status TEXT NOT NULL DEFAULT 'active',   -- active, paused, stalled (chat unreachable), done, deleted
  source_msg INTEGER,                      -- the message it was made from, so editing it updates the reminder
  confirm_msg INTEGER,                     -- the bot's confirmation, updated along with it
  sent_count INTEGER NOT NULL DEFAULT 0,
  last_sent_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX reminders_due ON reminders (due_at) WHERE status = 'active' AND due_at IS NOT NULL;
CREATE INDEX reminders_chat ON reminders (chat_id, status, due_at);
CREATE INDEX reminders_source ON reminders (chat_id, source_msg);
CREATE INDEX reminders_created ON reminders (chat_id, created_at);

-- Small state: the delivery lock.
CREATE TABLE kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
