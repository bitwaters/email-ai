import type Database from 'better-sqlite3'
import { readObject, digest } from './objects.ts'
import type { Vault } from './database.ts'
import { extractFile } from '../reading/inspect.ts'
import { failure, type Extraction } from '../reading/extract.ts'
export function attachments(core: Database.Database, vault: Vault) {
  const list = core.prepare(
    `SELECT a.id,a.filename,a.state,b.digest,a.extraction_json FROM attachments a LEFT JOIN blobs b ON b.account_id=a.account_id AND b.id=a.blob_id WHERE a.account_id=? AND a.message_id=? AND a.kind='attachment'`
  )
  function parts(id: string, key: string) {
    const rows = list.all(id, key) as {
      id: string
      filename: string
      state: string
      digest: string | null
      extraction_json: string | null
    }[]
    return rows.map((p) => {
      const cache = p.extraction_json ? JSON.parse(p.extraction_json) : null
      const indexed: Extraction | undefined = cache?.digest === p.digest ? cache?.search : undefined
      const status =
        p.state === 'quarantine'
          ? '已隔离'
          : !p.digest
            ? '未下载'
            : !['available', 'save_only'].includes(p.state)
              ? '不可读'
              : !/\.(pdf|docx|xlsx)$/i.test(p.filename)
                ? '仅文件名'
                : (indexed?.status ?? '索引中')
      return {
        id: p.id,
        filename: p.filename ?? '附件',
        status,
        version: p.digest?.slice(0, 8),
        blocks: status === '已索引' ? indexed!.blocks : []
      }
    })
  }
  const eligible = ` FROM attachments a JOIN blobs b ON b.account_id=a.account_id AND b.id=a.blob_id JOIN messages m ON m.account_id=a.account_id AND m.id=a.message_id JOIN accounts u ON u.id=a.account_id
 WHERE a.kind='attachment' AND a.state IN ('available','save_only') AND u.disconnected=0 AND m.content_state='complete' AND coalesce(json_extract(m.policy_json,'$.review'),'')<>'quarantine' AND NOT coalesce(json_extract(m.policy_json,'$.remoteGone'),0)
 AND (lower(a.filename) LIKE '%.pdf' OR lower(a.filename) LIKE '%.docx' OR lower(a.filename) LIKE '%.xlsx') AND b.verified_at IS NOT NULL
 AND (json_extract(a.extraction_json,'$.digest') IS NOT b.digest OR json_extract(a.extraction_json,'$.search') IS NULL)`
  const pending = core.prepare(
    'SELECT a.id,a.account_id,a.message_id,a.filename,a.mime,b.object_key,b.size_bytes,b.digest,m.revision' +
      eligible +
      ' LIMIT 1'
  )
  const fresh = core.prepare(
    'SELECT 1' +
      eligible +
      ' AND a.account_id=? AND a.id=? AND b.digest=? AND m.revision=? AND a.filename=?'
  )
  let running = false
  async function processNext() {
    if (running) return false
    const r = pending.get() as
      | {
          id: string
          account_id: string
          message_id: string
          filename: string
          mime: string
          object_key: string
          size_bytes: number
          digest: string
          revision: number
        }
      | undefined
    if (!r) return false
    running = true
    try {
      let result = failure('超限')
      if (r.size_bytes <= 12 * 1024 * 1024) {
        try {
          const bytes = await readObject(vault, r.account_id, r.object_key)
          result =
            bytes.length === r.size_bytes && digest(bytes) === r.digest
              ? await extractFile(r.filename, r.mime ?? '', bytes)
              : failure()
        } catch {
          result = failure()
        }
      }
      core.transaction(() => {
        if (!fresh.get(r.account_id, r.id, r.digest, r.revision, r.filename)) return
        core.prepare('UPDATE attachments SET extraction_json=? WHERE account_id=? AND id=?').run(
          JSON.stringify({
            digest: r.digest,
            search: result,
            fragment: result.blocks[0]?.text.slice(0, 1600)
          }),
          r.account_id,
          r.id
        )
        core
          .prepare("INSERT INTO index_changes(account_id,object_key,revision,op) VALUES(?,?,?,'upsert')")
          .run(r.account_id, r.message_id, r.revision)
      })()
      return true
    } finally {
      running = false
    }
  }
  return { parts, processNext }
}
