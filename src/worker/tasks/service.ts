import type { DB } from '../ai/gateway.ts'
import { board, configure } from './board.ts'
import { pushService } from './push.ts'
import { changeTask, createTask } from './manual.ts'
import type { Operation } from '../../shared/accounts.ts'
type TaskOp = Extract<Operation, { kind: `todos:${string}` }>
export function isTask(op: Operation): op is TaskOp {
  return op.kind.startsWith('todos:')
}
export function taskService(db: DB, partial: (a: string) => boolean) {
  const push = pushService(db)
  return async (op: TaskOp, ticket: string, confirmed: boolean) => {
    switch (op.kind) {
      case 'todos:digest':
        return board(db, Date.now(), partial)
      case 'todos:list': {
        const { status, needsReview, commitment, accountId } = op.input
        return board(db).items.filter(
          (i) =>
            (!status || i.status === status) &&
            (!accountId || accountId === i.accountId) &&
            (needsReview === undefined || needsReview === i.needsReview) &&
            (commitment === undefined || commitment === i.commitment)
        )
      }
      case 'todos:configure':
        return configure(db, op.input)
      case 'todos:create':
        return createTask(db, op.input)
      case 'todos:change':
        return changeTask(db, op.input)
      case 'todos:previewPush':
        return push.preview(ticket, op.input.localDay)
      case 'todos:push':
        return push.send(op.input.previewId, confirmed)
      case 'todos:cancel':
        return push.cancel(op.input.previewId)
    }
  }
}
