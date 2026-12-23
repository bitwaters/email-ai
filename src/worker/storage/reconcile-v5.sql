-- Prior generations remain readable during a rescan but are never actionable.
-- Further capability, revision and intent checks are required before any write.
CREATE VIEW current_locations AS
 SELECT l.* FROM message_locations l JOIN sync_checkpoints s
 ON s.account_id=l.account_id AND s.folder_id=l.folder_id AND s.generation=l.generation
 JOIN accounts a ON a.id=s.account_id
 WHERE l.active=1 AND s.backfill_done=1 AND a.disconnected=0;
