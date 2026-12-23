import type Database from 'better-sqlite3'
import { aggregate } from './outbox.ts'
type DB = Database.Database
export function recoverQueue(db: DB, restore = false, account?: string) {
  db.transaction(() => {
    const rows = db
      .prepare(
        `SELECT account_id AS accountId,id,state FROM outbox WHERE state IN ('undo','offline','ready','submitting','confirm') AND stopped_at IS NULL AND (? IS NULL OR account_id=?)`
      )
      .all(account ?? null, account ?? null) as { accountId: string; id: string; state: string }[]
    for (const r of rows) {
      let state: string = 'confirm'
      if (restore || r.state === 'submitting') {
        const attempt = db
          .prepare(
            'SELECT attempt,targets_json FROM send_attempts WHERE account_id=? AND send_id=? AND finished_at IS NULL ORDER BY attempt DESC LIMIT 1'
          )
          .get(r.accountId, r.id) as { attempt: number; targets_json: string } | undefined
        if (attempt) {
          db.prepare(
            `UPDATE send_attempts SET phase='interrupted',finished_at=? WHERE account_id=? AND send_id=? AND attempt=?`
          ).run(Date.now(), r.accountId, r.id, attempt.attempt)
        }
        const targets = restore
          ? (db
              .prepare(
                'SELECT approved_targets_json FROM send_intents i JOIN outbox o ON i.account_id=o.account_id AND i.send_id=o.id AND i.intent_id=o.active_intent WHERE o.account_id=? AND o.id=?'
              )
              .pluck()
              .get(r.accountId, r.id) as string)
          : attempt?.targets_json
        db.prepare(
          `UPDATE outbox_recipients SET result='unknown',evidence_json=json_set(coalesce(evidence_json,'{}'),'$.uncertain',?) WHERE account_id=? AND send_id=? AND result IN ('pending','failed') AND (? IS NULL OR address IN (SELECT value FROM json_each(?)))`
        ).run(restore ? 'snapshot' : 'interrupted', r.accountId, r.id, targets ?? null, targets ?? null)
        state = aggregate(db, r)
      }
      db.prepare(
        'UPDATE outbox SET state=?,revision=revision+1,reviewed_at=NULL WHERE account_id=? AND id=?'
      ).run(state, r.accountId, r.id)
    }
  }).immediate()
}
export function wake(db: DB, start: number, now: number) {
  if (
    now < start ||
    now - start > 1800000 ||
    new Date(now).toDateString() !== new Date(start).toDateString()
  ) {
    db.prepare(
      "UPDATE outbox SET state='confirm',revision=revision+1 WHERE state IN ('undo','offline','ready') AND stopped_at IS NULL"
    ).run()
  }
}
export function unfinished(db: DB) {
  return Number(
    db
      .prepare(
        `SELECT count(*) FROM outbox o WHERE stopped_at IS NULL AND superseded=0 AND (state IN ('undo','offline','ready','submitting','confirm','unknown') OR copy_state='failed' OR EXISTS(SELECT 1 FROM outbox_recipients r WHERE r.account_id=o.account_id AND r.send_id=o.id AND result='unknown'))`
      )
      .pluck()
      .get()
  )
}
