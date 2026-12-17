-- The last message that fired each reminder, so deleting the reminder can
-- take that message's snooze buttons away.
ALTER TABLE reminders ADD COLUMN fired_msg INTEGER;

-- 1 once the person picked a clock style, by hand or by writing "5pm" for the
-- first time. Until then, writing am or pm switches English chats to 12-hour.
ALTER TABLE chats ADD COLUMN h12_set INTEGER NOT NULL DEFAULT 0;

-- Fewer snooze buttons by default. A fired reminder also offers "this evening"
-- or "tomorrow" on its own. New chats get this list from the code.
UPDATE chats SET snooze = '15,60,180' WHERE snooze = '15,30,60,180,1440';
