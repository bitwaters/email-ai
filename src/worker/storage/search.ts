import { scanWal } from './scan'
import type Database from 'better-sqlite3'
import { openDatabase, type Vault } from './database'
import schema from './search-v1.sql?raw'

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
function words(text: string) {
  return Array.from(segmenter.segment(text.normalize('NFC')))
    .filter((part) => part.isWordLike)
    .map((part) => part.segment)
    .join(' ')
}

export function verifySearch(
  vault: Vault,
  core: Database.Database,
  account: string,
  row: { id: string; subject: string; plain: string }
) {
  const db = openDatabase(vault, 'search', schema)
  try {
    const change = core
      .prepare('SELECT seq FROM index_changes WHERE account_id=? AND object_key=? AND text_done=0')
      .pluck()
      .get(account, row.id)
    if (change !== undefined) {
      db.transaction(() => {
        db.prepare('DELETE FROM documents WHERE account_id=? AND message_id=?').run(account, row.id)
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO documents
          (account_id,message_id,source_kind,part_key,revision,locator_json) VALUES(?,?,'message','body',1,'{}')`
          )
          .run(account, row.id)
        db.prepare('INSERT INTO terms(rowid,subject,body) VALUES(?,?,?)').run(
          lastInsertRowid,
          words(row.subject),
          words(row.plain)
        )
        for (const code of new Set(row.plain.match(/\b[A-Z]+(?:-\d+)+\b/g))) {
          db.prepare("INSERT INTO exact_terms VALUES(?,'code',?)").run(lastInsertRowid, code)
        }
      })()
      if (vault.fresh && vault.marker) scanWal(vault.dir, 'search', vault.marker)
      core.prepare('UPDATE index_changes SET text_done=1 WHERE seq=?').run(change)
    }
    const fullText = db
      .prepare(
        `SELECT message_id FROM documents d JOIN terms ON terms.rowid=d.rowid
                                  WHERE account_id=? AND terms MATCH ?`
      )
      .pluck()
    const exact = db
      .prepare(
        `SELECT message_id FROM documents d JOIN exact_terms e ON e.doc_rowid=d.rowid
                               WHERE account_id=? AND kind='code' AND term=?`
      )
      .pluck()
    const hits = {
      fts5: fullText.get(account, words('发票')),
      exact: exact.get(account, 'INV-2026-0412')
    }
    if (
      hits.fts5 !== row.id ||
      fullText.get('other', words('发票')) ||
      hits.exact !== row.id ||
      exact.get(account, 'INV-2026-412')
    )
      throw Error('SEARCH')
    return hits
  } finally {
    db.close()
  }
}
