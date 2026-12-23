-- Only the simulated provider uses this journal. It contains changes, never bodies.
CREATE TABLE simulation_events(
 seq INTEGER PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE,
 event_json TEXT NOT NULL
);
CREATE INDEX simulation_account ON simulation_events(account_id,seq);
CREATE TRIGGER location_change AFTER UPDATE OF active,flags_json,remote_version ON message_locations
WHEN OLD.active<>NEW.active OR OLD.flags_json<>NEW.flags_json OR OLD.remote_version IS NOT NEW.remote_version
BEGIN
 UPDATE messages SET revision=revision+1 WHERE account_id=NEW.account_id AND id=NEW.message_id;
END;
