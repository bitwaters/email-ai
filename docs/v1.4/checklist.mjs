// 只读 Markdown。不更新进度、不执行测试、不授予真实操作权限。
import { readFileSync, existsSync, readdirSync } from 'node:fs'
const file = name => new URL(name, import.meta.url)
const read = name => readFileSync(file(name), 'utf8').replaceAll('\r\n','\n')
function check(ok, problem) {
  if (!ok) { console.error('请检查清单：' + problem); process.exit(1) }
}

const byId = new Map()
const done = id => byId.get(id).done
const ids = list => list.map(r => r.id)
function rows(name) {
  return read(name).split(/\r?\n/).filter(s => /^\s*- \[/.test(s)).map(s => {
    const m = s.match(/^\s*- \[([ xX])\] \*\*(T\d-\d\d|G\d|\d\.\d[a-z]?)(?: [^*]+)?\*\*/)
    check(m, s)
    const [,mark,id] = m
    const row = { id, phase: +id.match(/\d/)[0], text:s.split(/〔受阻〕|〔进行中〕|〔模拟通过〕/)[0].trimEnd(),
      done:mark!==' ', simulated:s.includes('〔模拟通过〕'), blocked:s.includes('〔受阻〕'), active:s.includes('〔进行中〕') }
    check(!byId.has(id), '重复编号 ' + id)
    check(+row.active + +row.blocked + +row.done + +row.simulated <= 1, id + ' 状态冲突')
    check(!row.simulated || /^(?:T\d-\d\d|\d\.\d[a-z])$/.test(id), id + ' 不能以模拟代替整组或阶段确认')
    byId.set(id,row)
    return row
  })
}
const tasks = rows('08-tasks.md')
const tests = rows('07-delivery.md')
const groups = tests.filter(r => /^\d\.\d$/.test(r.id))
const steps = tests.filter(r => /[a-z]$/.test(r.id))
const gates = tests.filter(r => r.id.startsWith('G'))
const cases = [...read('06-cases.md').matchAll(/^\| (C\d\d) \|.*\| ([^|]+) \|$/gm)]
check(tasks.length===84 && groups.length===38 && steps.length===187 && gates.length===7 && cases.length===20,
  '任务、验收、阶段或场景数量不符')

// 只从明确的链接和前置字段提取关系，正文中提到的编号不是前置。
function groupLinks(source, text) {
  return text.split('、').map(link => {
    const m = link.match(/^\[(\d)\.(\d)\]\(07-delivery\.md#v\1\2\)$/)
    check(m, source+' 的验收链接错误 '+link)
    return m[1]+'.'+m[2]
  })
}
const seen = new Set()
for (const t of tasks) {
  const m = t.text.match(/ · 前置 (\S+) · 验收 (\S+)<br>$/)
  check(m && /^T/.test(t.id), t.id+' 缺前置或验收编号')
  t.deps = m[1]==='—' ? [] : m[1].split('、')
  check(t.deps.every(id => !id.startsWith('T') || seen.has(id)), t.id+' 开发前置缺失或顺序错误')
  t.groups = groupLinks(t.id,m[2])
  seen.add(t.id)
}
const scenarios = cases.map(([,id,refs],i) => {
  check(id==='C'+String(i+1).padStart(2,'0'), '场景编号不连续 '+id)
  return {id, groups:groupLinks(id,refs)}
})
function verifyLinks(g, linked, sources) {
  const expected = sources.filter(r => r.groups.includes(g.id))
  check(new Set(linked).size===linked.length,g.id+' 关联重复')
  for (const id of new Set([...linked,...ids(expected)])) {
    check(linked.includes(id) && expected.some(r => r.id===id), id+' 与 '+g.id+' 关联不一致')
  }
}
for (const r of [...tasks,...scenarios]) {
  check(r.groups.every(id => byId.has(id)) && new Set(r.groups).size===r.groups.length,r.id+' 验收组缺失或重复')
}
for (const g of groups) {
  const refs = [...g.text.matchAll(/\[(T\d-\d\d|C\d\d)\]\(([^)]+)\)/g)]
  const taskIds = [], caseIds = []
  for (const [,id,url] of refs) {
    const task = id.startsWith('T')
    check(url===(task?'08-tasks.md#':'06-cases.md#')+id.toLowerCase(),g.id+' 链接指向错误 '+id)
    if (task) taskIds.push(id)
    else caseIds.push(id)
  }
  verifyLinks(g,taskIds,tasks)
  verifyLinks(g,caseIds,scenarios)
  const children = steps.filter(s => s.id.startsWith(g.id))
  check(taskIds.length && children.length, g.id+' 缺少任务或子项')
  g.deps = [...taskIds,...ids(children)]
  for (const [i,s] of children.entries()) {
    check(s.id===g.id+String.fromCharCode(97+i),g.id+' 子项不连续')
    // 显式前置替换整组任务，避免同组实测受阻时跳过本地验证。
    const fields = s.text.split(' · 前置 ')
    check(fields.length<=2 && !fields[0].includes(' · 前置'),s.id+' 前置格式错误')
    s.deps = fields[1]?.split('、') ?? taskIds
    check(s.deps.every(id => !id.startsWith('T') || taskIds.includes(id)),s.id+' 前置任务未列入组标题')
  }
}
for (let n=0;n<7;n++) {
  const gate = byId.get('G'+n)
  check(gate && tasks.some(r=>r.phase===n) && groups.some(r=>r.phase===n),'阶段 '+n+' 缺项')
  gate.deps = ids([...tasks,...groups].filter(r => r.phase===n))
  if (n) gate.deps.push('G'+(n-1))
}

// 任务可以依赖已通过的验收。用同一组前置检查循环、勾选、进行中和下一步。
const visited = new Set(), visiting = new Set()
function visit(r) {
  if (visited.has(r.id)) return
  check(!visiting.has(r.id),r.id+' 存在循环依赖')
  check(r.deps,r.id+' 缺少所属验收组或阶段')
  visiting.add(r.id)
  for (const id of r.deps) {
    const dep = byId.get(id)
    check(dep && dep.phase<=r.phase, r.id+' 前置缺失或跨到后续阶段 '+id)
    visit(dep)
  }
  visiting.delete(r.id)
  visited.add(r.id)
  if (r.done || r.active) {
    const missing = r.deps.filter(id => !done(id))
    check(!missing.length,r.id+' 不能提前确认或开始，尚缺前置 '+missing.join('、'))
    if (r.id.startsWith('G')) check(existsSync(file('../progress/phase-'+r.phase+'.md')),r.id+' 尚缺阶段记录')
  }
}
for (const row of byId.values()) visit(row)
// 文档交付前复核入口、章节、阶段和本地链接。普通进度查询仍只需要清单及回归场景。
if (process.argv.includes('--check-docs')) {
  // 标号与链接无误时，仍可能把验收安排在实现之前。按实际依赖链检查关键能力。
  const upstream = new Map()
  function requires(id) {
    if (!upstream.has(id)) {
      const row = byId.get(id)
      check(row, '缺少关键项 '+id)
      const all = new Set(row.deps)
      for (const dep of row.deps) for (const key of requires(dep)) all.add(key)
      upstream.set(id,all)
    }
    return upstream.get(id)
  }
  const prerequisites = {
    'T0-12':['0.3a','T0-10'], 'T1-09':['1.6a'], 'T1-10':['1.2'], '1.4b':['1.5e'],
    '1.5e':['T1-13'], '1.4e':['1.5e'], '1.5d':['1.5e'], '2.1b':['T2-10'], '2.2a':['T2-04'], '2.2c':['T2-10'],
    'T2-15':['0.3a','2.2c','2.3','2.4','2.5','T2-14'],
    'T3-05':['3.1b','3.1c','3.2','3.3'], '3.1d':['T3-03','T1-16'],
    '3.1e':['T2-10','1.7a','T3-05'], '3.6g':['1.4c'], '3.9c':['2.2d','3.7i','T3-12'],
    'T3-13':['2.1f','3.7','3.8','3.9a','3.9c'], 'T4-03':['T1-10','T2-11'],
    '4.2d':['2.3k','2.3n'], '4.4b':['4.2d'], '5.3c':['4.3d'],
    'T6-10':['G5','6.1','6.2','6.3','6.4','6.5d']
  }
  for (const [id,keys] of Object.entries(prerequisites))
    for (const key of keys) check(requires(id).has(key),id+' 缺少关键前置 '+key)
  for (const [id,key] of [['1.6a','T1-08'],['2.2a','T2-05'],['2.2c','T2-05'],['3.1d','T3-05']])
    check(!requires(id).has(key),id+' 应能在 '+key+' 受阻时独立完成')
  const root = '../../README.md', plan = '08-tasks.md', delivery = '07-delivery.md'
  const names = [root,'../../AGENTS.md',...readdirSync(file('.')).filter(n=>n.endsWith('.md'))]
  const docs = new Map(names.map(n=>[file(n).href,read(n)]))
  const text = n => docs.get(file(n).href)
  const phases = [...text(plan).matchAll(/^## (阶段 (\d)　(.+))$/gm)]
  const title = tasks[0].text.match(/　\*\*(.+?)\*\* · 前置/)?.[1]
  check(phases.length===gates.length && tasks[0].id==='T0-01' && title && !tasks[0].deps.length,'缺少阶段或首项任务')
  const first = '首次开发从阶段 0「'+phases[0][3]+'」的 T0-01「'+title+'」开始。'
  for (const name of [root,'../../AGENTS.md','01-architecture.md',plan]) {
    const start = text(name)?.match(/\[(首次开发[^\]]+)\]\(([^)]+)\)/)
    check(start && start[1]===first && new URL(start[2],file(name)).href===file(plan).href+'#t0-01',name+' 首次开发入口应为 '+first)
  }
  for (const [index,[,label,n]] of phases.entries()) {
    const ts = tasks.filter(r=>r.phase===index)
    check(+n===index && ts.every((r,i)=>r.id==='T'+n+'-'+String(i+1).padStart(2,'0')),label+' 的任务编号错误')
    check(text(plan).includes('['+label+'](#p'+n+') | '+ts.length+' | [T'+n+'-01](#t'+n+'-01) | [G'+n+'](07-delivery.md#g'+n+')') &&
      text(plan).includes('<a id="p'+n+'"></a>\n\n## '+label+'\n') &&
      text(root).includes('['+label+'](docs/v1.4/08-tasks.md#p'+n+') · [验收](docs/v1.4/07-delivery.md#s'+n+')') &&
      text(delivery).includes('['+label+'](#s'+n+')') &&
      text(delivery).includes('<a id="s'+n+'"></a>\n\n### '+label+'\n'),label+' 的名称、任务数或导航不一致')
  }
  for (const r of [...tasks,...scenarios]) {
    const task = r.id.startsWith('T')
    const entry = task ? '**'+r.id+'**' : '| '+r.id+' | '
    const source = text(task ? plan : '06-cases.md')
    check(source.includes(entry+'<a id="'+r.id.toLowerCase()+'"></a>'),r.id+' 锚点不在对应条目')
  }
  const anchorOf = id => /^\d/.test(id)?'v'+id.replace('.',''):id.toLowerCase()
  for (const r of [...groups,...gates]) {
    const prefix = '<a id="'+anchorOf(r.id)+'"></a>\n\n'
    check(text(delivery).includes(prefix+r.text.split('**')[0]+'**'+r.id+' '),r.id+' 验收锚点错位')
  }
  for (const [,id,anchor] of text(delivery).matchAll(/\*\*(\d\.\d[a-z])\*\*<a id="([^"]+)">/g))
    check(anchor===anchorOf(id),id+' 子项锚点错位')
  let count = 0
  for (const name of names) {
    const source = text(name)
    const chapter = name.match(/^(\d\d)-/)
    if (chapter) check(source.startsWith('# '+chapter[1]+'　'),name+' 章节号与文件名不符')
    check(!/Phase\s*\d|阶段\s*\d+\.\d|首次从\s*T/i.test(source),name+' 阶段和任务或验收编号混用')
    const anchors = [...source.matchAll(/<a id="([^"]+)">/g)].map(m=>m[1])
    check(new Set(anchors).size===anchors.length,name+' 锚点重复')
    for (const [,num,unit] of source.matchAll(/(\d+) (个开发任务|组验收|个验收子项|组回归场景)/g)) {
      const size = {'个开发任务':tasks,'组验收':groups,'个验收子项':steps,'组回归场景':scenarios}[unit].length
      check(+num===size,name+' 数量不符，应为 '+size+' '+unit)
    }
    for (const [id] of source.matchAll(/\b(?:T\d+-\d+|G\d+|C\d\d)\b/g))
      check(byId.has(id)||scenarios.some(s=>s.id===id),name+' 引用未知编号 '+id)
    for (const [,label,href] of source.matchAll(/\[([^\]\n]*)\]\(([^)\n]+)\)/g)) {
      if (/^https?:\/\//.test(href)) continue
      const target = new URL(href,file(name))
      const fragment = target.hash.slice(1)
      target.hash = ''
      check(existsSync(target) && (!fragment || docs.get(target.href)?.includes('<a id="'+fragment+'">')),name+' 本地链接失效 '+href)
      const ref = label.match(/^(?:场景 |验收组 )?(T\d-\d\d|C\d\d|G\d|\d\.\d[a-z]?)(?: 阶段确认)?$/)
      const phase = label.match(/^阶段 (\d)(?:\s|$)/)
      const chapterRef = label.match(/^第 (\d\d) 章/)
      if (ref) check(fragment===anchorOf(ref[1]),name+' 编号与链接不符 '+label+' → '+href)
      if (phase) check(fragment===(target.href===file(plan).href?'p':'s')+phase[1],name+' 阶段链接错位 '+href)
      if (chapterRef) check(target.pathname.split('/').pop().startsWith(chapterRef[1]+'-'),name+' 章节链接错位 '+href)
      count++
    }
  }
  console.log('文档校验通过　'+names.length+' 份 Markdown　'+count+' 处本地链接　'+phases.length+' 个阶段')
}

const active = tasks.filter(r=>r.active)
check(active.length<=1 && !tests.some(r=>r.active),'只在一个开发任务上标记进行中')
const ready = r => !r.done && !r.blocked && r.deps.every(done)
const ratio = list => list.filter(r=>r.done).length+'/'+list.length
let next = active[0]
for (let n=0;n<7;n++) {
  const at = r => r.phase===n
  const ts = tasks.filter(at), gs = groups.filter(at), gate = byId.get('G'+n)
  console.log('阶段 '+n+'　任务 '+ratio(ts)+'　验收 '+ratio(gs)+'　子项 '+ratio(steps.filter(at))+'　'+(gate.done?'已确认':'未确认'))
  const simulatedTasks = ts.filter(r=>r.simulated).length
  const simulatedSteps = steps.filter(r=>at(r) && r.simulated).length
  if (simulatedTasks || simulatedSteps)
    console.log('　　　　另有 '+simulatedTasks+' 项任务、'+simulatedSteps+' 个子项仅模拟通过，不计入正式进度，不解除前置。')
  next ??= tests.find(r => at(r) && ready(r)) ?? ts.find(ready)
}
const blocked = [...byId.values()].filter(r=>r.blocked)
if (blocked.length) console.log('受阻　'+ids(blocked).join('、')+'　请查看阶段记录中的恢复条件。')
if (next) {
  if (next.phase && !done('G'+(next.phase-1))) console.log('前序阶段未通过。以下仅为独立候选，核实阻塞影响与安全前提后再做。')
  const source = seen.has(next.id) ? '08-tasks.md' : '07-delivery.md'
  console.log('下一步　'+source+'　'+next.text.replace(/<a id="[^"]+"><\/a>/g,'').replace(/^.*?\] /,'').replaceAll('**','').replace(/<br>|\]\([^)]+\)|\[/g,''))
  console.log('交接记录　docs/progress/phase-'+next.phase+'.md')
} else {
  console.log(gates.every(r=>r.done) ? '全部阶段已记录通过。开源发布须另行授权。' : '没有可直接推进的项，请优先核对受阻项。')
}
