-- Separate mutable remote cursors from the immutable local versions.
CREATE TABLE draft_policy(account_id TEXT PRIMARY KEY NOT NULL REFERENCES accounts ON DELETE CASCADE, automatic INTEGER NOT NULL CHECK(automatic IN (0,1)));
CREATE TABLE draft_links(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, draft_id TEXT NOT NULL, remote_id TEXT NOT NULL,
 baseline INTEGER NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY(account_id,draft_id)
);
-- Local test service only. Can be mounted on an independent encrypted fixture.
CREATE TABLE simulated_drafts(
 account_id TEXT NOT NULL REFERENCES accounts ON DELETE CASCADE, id TEXT NOT NULL, version INTEGER NOT NULL,
 body TEXT NOT NULL CHECK(json_valid(body)),PRIMARY KEY(account_id,id)
);
