import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Languages, Sparkles, Check, X, Copy, SlidersHorizontal } from 'lucide-react'
import type { DraftView, Version } from '../../shared/writing'
import type { Options, Write, Proposal, TermView } from '../../shared/language'
import { questions } from '../../shared/intent'
import { languageOf } from '../../shared/parallel'
import { compare } from '../../shared/proof'
import { langs, models, useOptions } from './languages'
import './assist.css'

type View = 'draft' | 'compare' | 'candidate'
type Task = Write['task']
export type Guard = { active: boolean; cancel: () => void; strict: boolean }
export type Support = {
  flush: (force?: boolean) => Promise<boolean>
  privateEdit: (patch: DraftView['privateState']) => void
  guard: MutableRefObject<Guard | undefined>
}
const api = window.mailApi.ai
const version = ({ accountId, id, revision }: DraftView): Version => ({ accountId, id, revision })
const titles = {
  compose: '要点成文',
  translate: '翻译',
  polish: '润色',
  reply: '拟回复',
  pointReply: '逐项回复',
  reverse: '回译',
  revise: '修订译文',
  proofread: '校对'
}
type Anchor = { from: number; to: number }
export function useAssistance(
  ed: Editor | undefined,
  draft: MutableRefObject<DraftView>,
  support: Support
) {
  const d = draft.current
  const opts = useOptions(d.accountId)
  const [task, setTask] = useState<Task>()
  const [view, setView] = useState<View>('draft')
  const [result, update] = useState<Proposal>()
  const [texts, edit] = useState<string[]>([])
  const [direction, direct] = useState('')
  const [instruction, type] = useState(String(d.privateState.points ?? ''))
  const [answers, fill] = useState<string[]>([])
  const [message, say] = useState('')
  const [model, select] = useState<Options['model']>()
  const [target, choose] = useState<Options['target']>()
  const [tone, expression] = useState<Write['tone']>('professional')
  const [flags, setFlags] = useState({ noRead: false, noWrite: false, temporary: false })
  const [terms, setTerms] = useState<TermView['items']>([])
  const [choice, pick] = useState('')
  const [extra, expand] = useState(false)
  const [running, wait] = useState(false)
  const [copying, copied] = useState(false)
  const current = useRef<Write>(undefined)
  const preparing = useRef<Task>(undefined)
  const seq = useRef(0)
  const saved = useRef({ from: 1, to: 1, top: 0 })
  const range = useRef<Anchor>(undefined)
  const page = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const restoring = useRef(false)
  // ProseMirror's focus observer will otherwise scroll back to the previous caret.
  function restoreView(editor: Editor, top: number) {
    restoring.current = true
    editor.view.focus()
    if (page.current) page.current.scrollTop = top
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        restoring.current = false
      })
    )
  }
  const local = !!range.current
  const enabled = opts?.enabled
  const original = d.original?.text
  const prompts = original ? questions(original) : []
  const translate = enabled && opts.translation
  const writing = enabled && opts.writing
  const selection = ed && !ed.isDestroyed && !ed.state.selection.empty
  const busy = !!task || running
  const list = task === 'pointReply' ? answers.filter(Boolean).join('\n') : instruction
  function release() {
    seq.current++
    preparing.current = undefined
    if (current.current) void api.release({ draft: current.current.draft, jobId: current.current.jobId })
    current.current = undefined
  }
  function reset(reason = '', restore = true) {
    release()
    setTask(undefined)
    update(undefined)
    edit([])
    setView('draft')
    say(reason)
    wait(false)
    expand(false)
    copied(false)
    range.current = undefined
    if (restore)
      requestAnimationFrame(() => {
        if (!ed || ed.isDestroyed) return
        const { top, from, to } = saved.current
        if (to <= ed.state.doc.content.size) ed.commands.setTextSelection({ from, to })
        restoreView(ed, top)
      })
  }
  support.guard.current = { active: busy, strict: opts?.strict === true, cancel: () => reset() }
  useEffect(() => {
    type(String(d.privateState.points ?? ''))
    direct('')
    fill(Array.isArray(d.privateState.answers) ? d.privateState.answers.map(String) : [])
    pick('')
    select(undefined)
    choose(undefined)
    setFlags({ noRead: false, noWrite: false, temporary: false })
    reset('', false)
    return () => release()
  }, [d.id])
  useEffect(() => {
    if (!enabled) return
    let alive = true
    void api.terms({ accountId: d.accountId, action: 'list' }).then((r) => {
      if (alive && r.ok) setTerms(r.value.items)
    })
    return () => {
      alive = false
    }
  }, [enabled, d.accountId])
  useEffect(() => {
    if (!ed) return
    const cancel = () => {
      if (current.current || preparing.current) reset('授权或术语已更改，请重新生成', false)
    }
    window.addEventListener('relay:language', cancel)
    window.addEventListener('relay:terms', cancel)
    const track = ({ transaction: tr }: { transaction: Editor['state']['tr'] }) => {
      const active = current.current?.task ?? preparing.current
      if (!tr.docChanged || !active) return
      const a = range.current
      if (!a) {
        reset(
          active === 'reverse' ? '正文已更改，旧回译已失效' : '正文已更改，请重新生成',
          false
        )
        return
      }
      const before = tr.before.textBetween(a.from, a.to, '\n')
      const left = tr.mapping.mapResult(a.from, 1),
        right = tr.mapping.mapResult(a.to, -1)
      if (
        left.deleted ||
        right.deleted ||
        right.pos <= left.pos ||
        tr.doc.textBetween(left.pos, right.pos, '\n') !== before
      ) {
        reset('选区已更改，旧建议已失效', false)
        return
      }
      range.current = { from: left.pos, to: right.pos }
      saved.current = { ...saved.current, ...range.current }
    }
    ed.on('transaction', track)
    return () => {
      ed.off('transaction', track)
      window.removeEventListener('relay:language', cancel)
      window.removeEventListener('relay:terms', cancel)
    }
  }, [ed])
  useLayoutEffect(() => {
    if (!panel.current || !page.current || !range.current || !ed || ed.isDestroyed) return
    const root = ed.view.dom
    const position = ed.state.doc.resolve(Math.min(range.current.to, ed.state.doc.content.size))
    const index = Math.min(position.index(0), root.childElementCount - 1)
    const block = root.children[index] as HTMLElement | undefined
    if (!block) return
    const el = panel.current,
      container = page.current
    const style = document.createElement('style')
    document.head.append(style)
    function positionPanel() {
      el.style.top =
        block!.getBoundingClientRect().bottom -
        container.getBoundingClientRect().top +
        container.scrollTop +
        5 +
        'px'
      style.textContent =
        '.rich-host .tiptap > :nth-child(' +
        (index + 1) +
        '){margin-bottom:' +
        (el.offsetHeight + 12) +
        'px}'
    }
    positionPanel()
    const obs = new ResizeObserver(positionPanel)
    obs.observe(el)
    obs.observe(container)
    return () => {
      obs.disconnect()
      style.remove()
    }
  })
  useLayoutEffect(() => {
    if (!busy || !page.current) return
    // A selection suggestion is shown beside the editable draft. If the user
    // resumed typing, keep both their caret and scroll position when it arrives.
    if (result && range.current && ed && !ed.isDestroyed && ed.view.hasFocus()) return
    if (view === 'draft' && ed && result) restoreView(ed, saved.current.top)
    else {
      if (result) area.current?.focus({ preventScroll: true })
      page.current.scrollTop = saved.current.top
    }
  }, [view, result])
  function begin(kind: Task) {
    if (!ed || busy) return
    const { from, to } = ed.state.selection
    saved.current = { from, to, top: page.current?.scrollTop ?? 0 }
    range.current = from !== to ? { from, to } : undefined
    setTask(kind)
    say('')
    setView('draft')
    if (kind === 'translate' || kind === 'reverse' || kind === 'proofread' || kind === 'polish')
      void generate(kind)
    else setView('candidate')
  }
  async function generate(
    kind: Task,
    override?: {
      instruction?: string
      target?: Options['target']
      model?: Options['model']
      range?: Anchor
    }
  ) {
    if (!ed || !opts || ed.isDestroyed) return
    const notes =
      override?.instruction ??
      (kind === 'polish'
        ? direction
        : ['compose', 'reply', 'pointReply'].includes(kind)
          ? list
          : undefined)
    if ((kind === 'compose' || kind === 'pointReply') && !notes?.trim()) {
      say('请先填写要点或答复')
      return
    }
    release()
    const id = seq.current
    update(undefined)
    edit([])
    setTask(kind)
    setView('draft')
    say('')
    wait(true)
    copied(false)
    expand(false)
    if (override?.range) range.current = override.range
    // Saving can span several edits. Map the original selection through those
    // edits before pairing it with the revision that actually reaches disk.
    preparing.current = kind
    if (!(await support.flush(true))) {
      if (id === seq.current) reset('草稿保存失败，未调用模型')
      return
    }
    if (id !== seq.current) return
    preparing.current = undefined
    const job: Write = {
      jobId: crypto.randomUUID(),
      draft: version(draft.current),
      task: kind,
      modelRef: override?.model ?? model ?? opts.model,
      target:
        kind === 'reverse'
          ? opts.native
          : (override?.target ??
            target ??
            (kind === 'translate' || kind === 'revise' ? opts.target : opts.native)),
      tone,
      range: range.current,
      instruction: notes,
      choices: choice ? [choice] : [],
      ...flags
    }
    current.current = job
    const r = await api.suggest(job)
    if (seq.current !== id) return
    if (!r.ok) {
      reset(
        r.error.code === 'CONFLICT'
          ? '版本或术语有冲突，请在选项中指定译法后重试'
          : r.error.code === 'BUDGET'
            ? r.error.reason
            : '生成未完成，原稿已保留，可继续手写'
      )
      return
    }
    const result = r.value
    wait(false)
    update(result)
    edit(result.changes.map((c) => c.replacement))
    setView('candidate')
  }
  async function accept() {
    const job = current.current
    if (!result || !job || !ed || running) return
    if (job.task === 'polish' && (job.instruction ?? '') !== direction) {
      say('修改要求已变化，请先按要求重拟')
      return
    }
    wait(true)
    if (!(await support.flush(true))) {
      wait(false)
      say('请先保存当前草稿')
      return
    }
    const snapshot = draft.current
    const out = await api.locate({ draft: version(snapshot), jobId: job.jobId, edits: texts })
    if (current.current !== job || ed.isDestroyed) return
    wait(false)
    if (!out.ok) {
      if (out.error.code === 'UNSUPPORTED' || out.error.code === 'INPUT') {
        say('请检查固定片段、链接或空白段落')
        return
      }
      reset('建议已失效，请按当前正文和权限重新生成', false)
      return
    }
    if (snapshot !== draft.current) {
      say('正文有新修改，请重新核对')
      return
    }
    const patches = out.value.changes
    const tr = closeHistory(ed.state.tr)
    for (const p of [...patches].reverse()) {
      if (
        p.to > tr.doc.content.size ||
        tr.doc.textBetween(p.from, p.to) !== p.original ||
        (range.current && (p.from < range.current.from || p.to > range.current.to))
      ) {
        reset('选区已更改，未采用建议', false)
        return
      }
      if (p.original !== p.replacement) {
        const start = tr.doc.resolve(p.from)
        const marks = start.nodeAfter?.isText ? start.nodeAfter.marks : start.marks()
        tr.replaceWith(p.from, p.to, ed.schema.text(p.replacement, marks))
      }
    }
    const before = ed.state.doc.textContent
    reset('', false)
    if (tr.docChanged) {
      ed.view.dispatch(tr)
      ed.view.dispatch(closeHistory(ed.state.tr))
      support.privateEdit({ proofSource: before || job.instruction || '', proofKind: job.task })
    }
    restoreView(ed, saved.current.top)
  }
  const settings = (
    <div className="assist-extra">
      <label>
        本次模型
        <select
          aria-label="本次模型"
          value={model ?? opts?.model}
          onChange={(e) => {
            const m = e.target.value as Options['model']
            select(m)
            if (task && current.current)
              void generate(task, { model: m, instruction: current.current.instruction })
          }}
        >
          {models}
        </select>
      </label>
      {task !== 'translate' && task !== 'reverse' && (
        <label>
          表达
          <select
            aria-label="表达模式"
            value={tone}
            onChange={(e) => {
              expression(e.target.value as Write['tone'])
              if (result) reset('表达已更改，请重新生成')
            }}
          >
            <option value="faithful">忠实表达</option>
            <option value="professional">专业成文</option>
            <option value="flexible">灵活润色</option>
          </select>
        </label>
      )}
      {terms.length > 0 && (
        <select
          aria-label="本次指定术语"
          value={choice}
          onChange={(e) => {
            pick(e.target.value)
            if (result) reset('术语已更改，请重新生成')
          }}
        >
          <option value="">按术语范围匹配</option>
          {terms.map((t) => (
            <option key={t.id} value={t.id}>
              {t.word} → {t.value} {t.name}
            </option>
          ))}
        </select>
      )}
      {(['noRead', 'noWrite', 'temporary'] as const).map((k) => (
        <label key={k}>
          <input
            type="checkbox"
            checked={flags[k]}
            onChange={(e) => {
              setFlags({ ...flags, [k]: e.target.checked })
              if (current.current) reset('本次限制已更改，请重新生成')
            }}
          />
          {{ noRead: '禁读记忆', noWrite: '禁写记忆', temporary: '临时模式' }[k]}
        </label>
      ))}
      {task === 'polish' && (
        <>
          <input
            aria-label="本次修改要求"
            placeholder="仅本次的修改要求"
            value={direction}
            onChange={(e) => direct(e.target.value)}
          />
          <button onClick={() => generate('polish', { instruction: direction })}>按要求重拟</button>
        </>
      )}
      {result && (
        <span>
          使用记忆 {result.memory.length} 条 {result.memory.join(' · ')}
        </span>
      )}
    </div>
  )
  const gear = (
    <button aria-label="本次模型与记忆" aria-pressed={extra} onClick={() => expand(!extra)}>
      <SlidersHorizontal />
    </button>
  )
  const buttons = enabled && (translate || writing) && !busy && (
    <>
      {translate && (
        <button
          className="assist-button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => begin('translate')}
        >
          <Languages />
          {selection ? '翻译选区' : '翻译'}
        </button>
      )}
      {writing && (
        <button
          className="assist-button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() =>
            begin(selection ? 'polish' : ed?.isEmpty ? (original ? 'reply' : 'compose') : 'polish')
          }
        >
          <Sparkles />
          {selection ? '润色选区' : 'AI 写作'}
        </button>
      )}
      {gear}
    </>
  )
  const canEdit = task !== 'reverse' && task !== 'proofread'
  const mode = task && (
    <select
      aria-label="写作方式"
      value={task}
      onChange={(e) => {
        const next = e.target.value as Task
        release()
        update(undefined)
        setTask(next)
        wait(false)
        setView('candidate')
        say('')
        if (['polish', 'translate', 'reverse', 'proofread'].includes(next)) void generate(next)
      }}
    >
      {(
        [
          'translate',
          'polish',
          'compose',
          'reply',
          'pointReply',
          'reverse',
          'proofread',
          'revise'
        ] as const
      )
        .filter((t) => {
          if (t === 'revise') return task === 'revise'
          if (['translate', 'reverse'].includes(t)) return translate
          if (t === 'pointReply' && (!original || !prompts.length)) return false
          return writing && (t !== 'reply' || original)
        })
        .map((v) => (
          <option key={v} value={v}>
            {titles[v]}
          </option>
        ))}
    </select>
  )
  const controls = busy && (
    <div className="suggest-tools" role="toolbar" aria-label="原位建议">
      {mode}
      {task !== 'reverse' && task !== 'proofread' && (
        <select
          aria-label="建议目标语言"
          value={target ?? (task === 'translate' || task === 'revise' ? opts?.target : opts?.native)}
          onChange={(e) => {
            const next = e.target.value as Options['target']
            choose(next)
            if (task && current.current)
              void generate(task, { target: next, instruction: current.current.instruction })
          }}
        >
          {langs}
        </select>
      )}
      {result && !local && (
        <>
          <button aria-pressed={view === 'draft'} onClick={() => setView('draft')}>
            原稿
          </button>
          <button aria-pressed={view === 'candidate'} onClick={() => setView('candidate')}>
            {task === 'translate' ? '译文' : '建议'}
          </button>
          <button aria-pressed={view === 'compare'} onClick={() => setView('compare')}>
            逐段对照
          </button>
        </>
      )}
      {running && <span role="status">正在生成…</span>}
      <span className="spacer" />
      {gear}
      {result && (
        <button
          aria-label="复制建议"
          onClick={async () => {
            const job = current.current
            if (!job || !(await support.flush(true))) return
            const saved = await api.locate({
              draft: version(draft.current),
              jobId: job.jobId,
              edits: texts,
              copy: true
            })
            if (current.current !== job) return
            if (saved.ok) copied(true)
            else reset('无法复制，请重新生成')
          }}
        >
          <Copy />
          {copying ? '已复制' : '复制'}
        </button>
      )}
      <button onClick={() => reset()} aria-label="取消建议">
        <X />
        取消
      </button>
      {result && canEdit && (
        <button className="take" onClick={accept} disabled={running}>
          <Check />
          采用
        </button>
      )}
    </div>
  )
  const idleMenu = enabled && (translate || writing) && !busy && extra && (
    <div>
      {settings}
      <div className="suggest-tools">
        {translate && <button onClick={() => begin('reverse')}>独立回译</button>}
        {writing && (
          <>
            <button onClick={() => begin('compose')}>按要点重拟</button>
            {original && <button onClick={() => begin('reply')}>拟回复</button>}
            {!!prompts.length && <button onClick={() => begin('pointReply')}>逐项回复</button>}
            <button onClick={() => begin('proofread')}>校对正文</button>
          </>
        )}
      </div>
    </div>
  )
  const header = (
    <>
      {controls}
      {busy && extra && settings}
      {idleMenu}
      {message && (
        <div className="assist-notice" role="status">
          {message}
          <button onClick={() => say('')}>关闭提示</button>
        </div>
      )}
    </>
  )
  const visible = !!task && view !== 'draft'
  const content = visible && (
    <div ref={panel} className={local ? 'assist-panel near' : 'assist-panel'} data-view={view}>
      {!result && !running && task && (
        <>
          <div className="assist-note">仅本机 · 要点不随邮件发出</div>
          {task === 'pointReply' ? (
            prompts.map((q, i) => (
              <label key={i} className="question">
                {q}
                <input
                  aria-label={'答复 ' + (i + 1)}
                  placeholder="输入意见，留空则待补"
                  value={answers[i] ?? ''}
                  onChange={(e) => {
                    const a = prompts.map((_, j) => (j === i ? e.target.value : (answers[j] ?? '')))
                    fill(a)
                    support.privateEdit({ answers: a })
                  }}
                />
              </label>
            ))
          ) : (
            <textarea
              autoFocus
              aria-label="私有要点"
              className="note-input"
              placeholder={
                task === 'reply' ? '输入答复意见，留空只确认收到' : '输入希望写进邮件的要点，每行一条'
              }
              value={instruction}
              onChange={(e) => {
                type(e.target.value)
                support.privateEdit({ points: e.target.value })
              }}
            />
          )}
          <button className="take" onClick={() => generate(task)}>
            生成草稿建议
          </button>
        </>
      )}
      {result && (
        <>
          {result.changes.map((p, i) => (
            <div key={p.blockId} className="suggest-row">
              {view === 'compare' && <p dir="auto">{p.original || '（空白）'}</p>}
              <textarea
                dir="auto"
                spellCheck
                ref={i === 0 ? area : null}
                aria-label={(task === 'reverse' ? '回译' : '建议') + '段落 ' + (i + 1)}
                value={texts[i] ?? ''}
                readOnly={task === 'proofread'}
                onChange={(e) => {
                  const value = e.target.value
                  edit((prev) => prev.map((t, j) => (i === j ? value : t)))
                  copied(false)
                }}
              />
              {task === 'reverse' && texts[i] !== p.replacement && (
                <button
                  className="take"
                  onClick={() =>
                    generate('revise', {
                      instruction: texts[i],
                      target:
                        languageOf(p.original) === 'fr'
                          ? 'fr'
                          : languageOf(p.original) === 'en'
                            ? 'en'
                            : opts?.target,
                      range: { from: p.from, to: p.to }
                    })
                  }
                >
                  仅重拟这一段
                </button>
              )}
              {canEdit &&
                p.original &&
                compare(p.original, texts[i] ?? '').map((msg) => <small key={msg}>{msg}</small>)}
            </div>
          ))}
          {result.missing.map((m) => (
            <small key={m}>待补 · {m}</small>
          ))}
          {result.differences
            .filter((m) => task === 'proofread' || m.includes('附件'))
            .map((m) => (
              <small key={m}>{m}</small>
            ))}
          {!!d.parts.some((p) => p.inline) && <small>仅改动文字，保留正文图片和附件。</small>}
          <div className="assist-note">
            {result.model === 'device' ? '模拟甲' : '模拟乙'} ·{' '}
            {task === 'reverse'
              ? '只使用当前外语稿，修改后请重新回译'
              : task === 'proofread'
                ? '仅检查已覆盖的规则，请人工核对原意'
                : '未采用 · 可直接修改，未覆盖的内容保留原文'}
          </div>
        </>
      )}
    </div>
  )
  return { buttons, header, content, page, hide: visible && !local, busy, restoring }
}
