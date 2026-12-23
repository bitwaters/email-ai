import { useAssistance, type Support } from './assist'
import { Image } from '@tiptap/extension-image'
import type { MutableRefObject } from 'react'
import { Editor, Extension, type JSONContent } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { TableKit } from '@tiptap/extension-table'
import { TextStyleKit } from '@tiptap/extension-text-style'
import { TextAlign } from '@tiptap/extension-text-align'
import { Highlight } from '@tiptap/extension-highlight'
import DOMPurify from 'dompurify'
import { useRef, useState, useEffect } from 'react'
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Undo2,
  Redo2,
  Link2,
  Table2,
  List,
  ListOrdered,
  Quote,
  RemoveFormatting,
  Ellipsis,
  Highlighter,
  Baseline,
  Minus,
  IndentDecrease,
  IndentIncrease
} from 'lucide-react'
import type { DraftView } from '../../shared/writing'
import { families, points, validLink } from '../../shared/format'
import './rich.css'

const extra = Extension.create({
  name: 'mailLayout',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          indent: {
            default: 0,
            parseHTML: () => 0,
            renderHTML: (a) => (a.indent ? { style: 'margin-left:' + a.indent * 20 + 'px' } : {})
          },
          spacing: {
            default: null,
            parseHTML: () => null,
            renderHTML: (a) => (a.spacing ? { style: 'line-height:' + a.spacing } : {})
          }
        }
      },
      {
        types: ['tableCell', 'tableHeader'],
        attributes: {
          bg: {
            default: null,
            parseHTML: (e) => e.style.backgroundColor || null,
            renderHTML: (a) => (a.bg ? { style: 'background-color:' + a.bg } : {})
          },
          border: {
            default: '1px solid #b9b9b9',
            parseHTML: () => null,
            renderHTML: (a) => ({ style: 'border:' + a.border })
          }
        }
      }
    ]
  }
})
function clean(input: string) {
  const tree = DOMPurify.sanitize(input, {
    RETURN_DOM: true,
    ALLOWED_TAGS:
      'p h1 h2 h3 br div span b strong i em s u ol ul li blockquote hr a table thead tbody tfoot tr th td'.split(
        ' '
      ),
    ALLOWED_ATTR: ['style', 'rowspan', 'colspan', 'href'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false
  })
  if (!tree) return ''
  for (const el of tree.querySelectorAll<HTMLElement>('*')) {
    if (el.hasAttribute('href') && !validLink(el.getAttribute('href')!)) el.removeAttribute('href')
    for (const n of ['colspan', 'rowspan'])
      if (el.hasAttribute(n) && !(Number(el.getAttribute(n)) >= 1 && Number(el.getAttribute(n)) <= 100))
        el.removeAttribute(n)
    if (!el.hasAttribute('style')) continue
    const style = el.style,
      allowed = [
        'font-weight',
        'font-style',
        'text-decoration',
        'font-size',
        'font-family',
        'color',
        'background-color',
        'text-align'
      ]
    const values = allowed.map((k) => [k, style.getPropertyValue(k)] as const)
    el.removeAttribute('style')
    for (const [k, v] of values)
      if (v && v.length <= 64 && !/url|var\(|expression|[<>\\;]/i.test(v)) el.style.setProperty(k, v)
  }
  return tree.innerHTML
}
const snippets = [
  '您好，来信已收到，谢谢。',
  '请查收附件，如有问题请随时联系。',
  '请核对以下内容，并告知是否需要调整。',
  '谢谢！'
]
type Props = {
  support: Support
  instance: MutableRefObject<Editor | undefined>
  draft: MutableRefObject<DraftView>
  upload: (files: File[], inline: boolean, replaceId?: string) => void
  value: DraftView['editor']
  onEdit: (patch: Partial<DraftView['editor']>) => void
  onCheck: () => void
}
export function Rich({ value, onEdit, onCheck, draft, instance, upload, support }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const listeners = useRef({ onEdit, onCheck, upload })
  listeners.current = { onEdit, onCheck, upload }
  const replace = useRef<HTMLInputElement>(null)
  const [ed, mount] = useState<Editor>()
  const assist = useAssistance(ed, draft, support)
  const [, render] = useState(0)
  const [panel, open] = useState('')
  const [href, link] = useState('')
  const [warning, warn] = useState('')
  function toggle(p: string) {
    open(panel === p ? '' : p)
    warn('')
  }
  function linkDialog(editor: Editor) {
    link(editor.getAttributes('link').href ?? '')
    open('link')
    warn('')
  }
  useEffect(() => {
    const Picture = Image.extend({
      parseHTML() {
        return []
      },
      addNodeView() {
        return ({ node }) => {
          const dom = document.createElement('img')
          const { accountId, id, revision } = draft.current
          const partId = /^cid:([a-f0-9-]{36})@relay.local$/.exec(node.attrs.src)?.[1]
          dom.alt = node.attrs.alt || '本机图片'
          dom.width = Math.max(32, Math.min(1400, Number(node.attrs.width) || 480))
          let url = '',
            disposed = false
          if (partId)
            void window.mailApi.composer
              .picture({ draft: { accountId, id, revision }, partId })
              .then((r) => {
                if (disposed) return
                if (!r.ok) {
                  dom.alt = '图片不可用，请检查本机文件'
                  return
                }
                url = URL.createObjectURL(
                  new Blob([Uint8Array.from(r.value.bytes)], { type: r.value.mime })
                )
                dom.src = url
              })
          return {
            dom,
            destroy: () => {
              disposed = true
              if (url) URL.revokeObjectURL(url)
            }
          }
        }
      }
    })
    const editor = new Editor({
      element: box.current!,
      content: value.doc as JSONContent,
      extensions: [
        Picture,
        StarterKit.configure({
          heading: { levels: [1, 2, 3] },
          code: false,
          codeBlock: false,
          link: { openOnClick: false, autolink: false, linkOnPaste: false, isAllowedUri: validLink }
        }),
        TextStyleKit,
        Highlight.configure({ multicolor: true }),
        TableKit.configure({ table: { resizable: true, lastColumnResizable: true } }),
        TextAlign.configure({ types: ['paragraph', 'heading'] }),
        extra
      ],
      editorProps: {
        handleScrollToSelection: () => assist.restoring.current,
        attributes: {
          'aria-label': '邮件正文',
          role: 'textbox',
          'aria-multiline': 'true',
          spellcheck: 'true'
        },
        transformPastedHTML: clean,
        handlePaste(_view, event) {
          const files = Array.from(event.clipboardData?.files ?? [])
          if (!files.length) return false
          listeners.current.upload(files, true)
          return true
        },
        handleDrop(view, event, _slice, moved) {
          const files = Array.from(event.dataTransfer?.files ?? [])
          if (!files.length || moved) return false
          const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (pos) editor.commands.setTextSelection(pos.pos)
          listeners.current.upload(files, true)
          return true
        },
        handleKeyDown(view, e) {
          if (e.isComposing || view.composing || e.keyCode === 229) return false
          if (!e.ctrlKey && !e.metaKey) return false
          if (e.key.toLowerCase() === 'k') {
            e.preventDefault()
            linkDialog(editor)
            return true
          }
          if (e.key === 'Enter') {
            e.preventDefault()
            listeners.current.onCheck()
            return true
          }
          return false
        }
      },
      onTransaction() {
        render((i) => i + 1)
      },
      onUpdate: ({ editor }) =>
        listeners.current.onEdit({ doc: editor.getJSON() as DraftView['editor']['doc'] })
    })
    instance.current = editor
    mount(editor)
    return () => {
      instance.current = undefined
      editor.destroy()
    }
  }, [])
  const active = ed?.getAttributes('textStyle') ?? {}
  const chain = () => ed!.chain().focus()
  const button = (name: string, icon: React.ReactNode, act: () => void, pressed?: boolean) => (
    <button
      key={name}
      aria-label={name}
      title={name}
      type="button"
      aria-pressed={pressed}
      onMouseDown={(e) => e.preventDefault()}
      onClick={act}
    >
      {icon}
    </button>
  )
  function indent(plus: boolean) {
    if (ed?.isActive('listItem'))
      return plus ? chain().sinkListItem('listItem').run() : chain().liftListItem('listItem').run()
    const type = ed?.isActive('heading') ? 'heading' : 'paragraph'
    const n = Number(ed!.getAttributes(type).indent || 0)
    chain()
      .updateAttributes(type, { indent: Math.min(8, Math.max(0, n + (plus ? 1 : -1))) })
      .run()
  }
  function setLink() {
    if (href && !validLink(href)) return warn('请填写有效的 HTTP 或 HTTPS 地址')
    if (!href) chain().extendMarkRange('link').unsetLink().run()
    else if (ed!.state.selection.empty && !ed!.isActive('link'))
      chain()
        .insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] })
        .run()
    else chain().extendMarkRange('link').setLink({ href }).run()
    open('')
  }
  return (
    <>
      {ed && (
        <div
          className="format"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && panel) {
              e.preventDefault()
              open('')
              ed.commands.focus()
            }
          }}
        >
          <div
            style={assist.busy ? { display: 'none' } : undefined}
            role="toolbar"
            aria-label="正文格式"
          >
            {button('撤销', <Undo2 />, () => chain().undo().run())}
            {button('重做', <Redo2 />, () => chain().redo().run())}
            <i />
            <select
              aria-label="字体"
              value={active.fontFamily || value.font}
              onChange={(e) => chain().setFontFamily(e.target.value).run()}
            >
              {families.map((f) => (
                <option key={f} value={f}>
                  {f === 'sans-serif' ? '系统字体' : f}
                </option>
              ))}
            </select>
            <select
              aria-label="字号"
              value={active.fontSize || value.size}
              onChange={(e) => chain().setFontSize(e.target.value).run()}
            >
              {points.map((n) => (
                <option key={n} value={n + 'pt'}>
                  {n} 磅
                </option>
              ))}
            </select>
            <i />
            {button('粗体', <Bold />, () => chain().toggleBold().run(), ed.isActive('bold'))}
            {button('斜体', <Italic />, () => chain().toggleItalic().run(), ed.isActive('italic'))}
            {button(
              '下划线',
              <Underline />,
              () => chain().toggleUnderline().run(),
              ed.isActive('underline')
            )}
            <label title="文字颜色">
              <Baseline />
              <input
                aria-label="文字颜色"
                type="color"
                defaultValue="#005bab"
                onChange={(e) => chain().setColor(e.target.value).run()}
              />
            </label>
            {button(
              '高亮',
              <Highlighter />,
              () => chain().toggleHighlight({ color: '#ffed95' }).run(),
              ed.isActive('highlight')
            )}
            <i />
            {button(
              '项目符号',
              <List />,
              () => chain().toggleBulletList().run(),
              ed.isActive('bulletList')
            )}
            {button(
              '编号列表',
              <ListOrdered />,
              () => chain().toggleOrderedList().run(),
              ed.isActive('orderedList')
            )}
            {button('插入链接', <Link2 />, () => linkDialog(ed), ed.isActive('link'))}
            {button(
              '表格',
              <Table2 />,
              () => {
                if (!ed.isActive('table'))
                  chain().insertTable({ rows: 3, cols: 3, withHeaderRow: false }).run()
                toggle('table')
              },
              panel === 'table'
            )}
            {button('更多格式', <Ellipsis />, () => toggle('more'), panel === 'more')}
            <button className="insert-phrase" onClick={() => toggle('phrase')}>
              固定片段
            </button>
            {assist.buttons}
          </div>
          {assist.header}
          {ed.isActive('image') && (
            <div className="tool-panel">
              <label>
                图片宽度{' '}
                <input
                  type="range"
                  min="48"
                  max="800"
                  step="8"
                  aria-label="图片宽度"
                  value={Number(ed.getAttributes('image').width) || 480}
                  onChange={(e) =>
                    ed.commands.updateAttributes('image', {
                      width: Number(e.target.value),
                      height: null
                    })
                  }
                />
              </label>
              <button onClick={() => replace.current?.click()}>替换图片</button>
              <input
                type="file"
                hidden
                ref={replace}
                aria-label="选择替换图片"
                accept="image/png,image/jpeg"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? [])
                  e.target.value = ''
                  if (files.length)
                    upload(files, true, String(ed.getAttributes('image').src).slice(4).split('@')[0])
                }}
              />
              <button onClick={() => chain().deleteSelection().run()}>删除图片</button>
            </div>
          )}
          {panel && (
            <div className="tool-panel">
              {panel === 'link' && (
                <>
                  <input
                    autoFocus
                    aria-label="链接地址"
                    value={href}
                    placeholder="https://"
                    onChange={(e) => link(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) setLink()
                    }}
                  />
                  <button onClick={setLink}>应用链接</button>
                  <span role="status">{warning}</span>
                </>
              )}
              {panel === 'phrase' &&
                snippets.map((s) => (
                  <button
                    key={s}
                    onClick={() => {
                      chain().insertContent({ type: 'text', text: s }).run()
                      open('')
                    }}
                  >
                    {s}
                  </button>
                ))}
              {panel === 'table' && (
                <>
                  {button('加行', '加行', () => chain().addRowAfter().run())}
                  {button('删行', '删行', () => chain().deleteRow().run())}
                  {button('加列', '加列', () => chain().addColumnAfter().run())}
                  {button('删列', '删列', () => chain().deleteColumn().run())}
                  {button('合并或拆分', '合并 / 拆分', () => chain().mergeOrSplit().run())}
                  <select
                    aria-label="边框"
                    defaultValue=""
                    onChange={(e) => chain().setCellAttribute('border', e.target.value).run()}
                  >
                    <option value="" disabled>
                      边框
                    </option>
                    <option value="none">无边框</option>
                    <option value="1px solid #b9b9b9">细线</option>
                    <option value="2px solid #595754">粗线</option>
                  </select>
                  <label>
                    底色
                    <input
                      type="color"
                      aria-label="单元格底色"
                      defaultValue="#deefff"
                      onChange={(e) => chain().setCellAttribute('bg', e.target.value).run()}
                    />
                  </label>
                  {button('删除表格', '删除表格', () => {
                    chain().deleteTable().run()
                    open('')
                  })}
                </>
              )}
              {panel === 'more' && (
                <>
                  {button(
                    '删除线',
                    <Strikethrough />,
                    () => chain().toggleStrike().run(),
                    ed.isActive('strike')
                  )}
                  {button('清除格式', <RemoveFormatting />, () =>
                    chain().unsetAllMarks().clearNodes().run()
                  )}
                  {button('引用', <Quote />, () => chain().toggleBlockquote().run())}
                  {button('分隔线', <Minus />, () => chain().setHorizontalRule().run())}
                  {button('减少缩进', <IndentDecrease />, () => indent(false))}
                  {button('增加缩进', <IndentIncrease />, () => indent(true))}
                  <select
                    aria-label="对齐"
                    defaultValue=""
                    onChange={(e) => chain().setTextAlign(e.target.value).run()}
                  >
                    <option value="" disabled>
                      对齐
                    </option>
                    {['左对齐', '居中', '右对齐', '两端对齐'].map((t, i) => (
                      <option key={t} value={['left', 'center', 'right', 'justify'][i]}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="行距"
                    defaultValue=""
                    onChange={(e) =>
                      chain().updateAttributes('paragraph', { spacing: e.target.value }).run()
                    }
                  >
                    <option value="" disabled>
                      行距
                    </option>
                    {['1', '1.25', '1.5', '1.75', '2'].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => {
                      const font = families.find((f) => f === active.fontFamily) ?? value.font
                      const size =
                        points.map((p) => p + 'pt').find((n) => n === active.fontSize) ?? value.size
                      localStorage.setItem('composeDefaults', JSON.stringify({ font, size }))
                      onEdit({ font, size })
                      open('')
                    }}
                  >
                    将当前字体字号设为默认
                  </button>
                </>
              )}
              <button
                onClick={() => {
                  open('')
                  ed.commands.focus()
                }}
              >
                收起
              </button>
            </div>
          )}
        </div>
      )}
      <div
        ref={assist.page}
        className="compose-page"
        style={{ fontFamily: value.font, fontSize: value.size }}
      >
        <div ref={box} hidden={assist.hide} className="rich-host" />
        {assist.content}
      </div>
    </>
  )
}
