// 往来 V1.4 的 preload 边界。类型声明不授予权限。接口的每个入口都要在主进程校验来源并在后端复核对象权限。
// JSON 对象仅承载按 kind 校验的版本化数据。密钥、解密对象路径及原始 HTML 不在返回值中。
export type ID = string
export type Time = number
export type Lang = string // BCP 47
type Json = string | number | boolean | null | Json[] | { [k:string]: Json }
type Data = { [k:string]: Json }
type Account = { accountId:ID }
type Ref = Account & { id:ID }
type Version = Ref & { revision:number }
type Page = { cursor?:string; limit?:number }
type List<T> = { items:T[]; next?:string; incomplete:boolean }
type Failure = { code:'AUTH'|'POLICY'|'LOCKED'|'CONFLICT'|'INPUT'|'UNAVAILABLE'|'STORAGE'|'BUDGET'|'NETWORK'|'UNSUPPORTED'|'NEEDS_REVIEW'|'CANCELLED'; reason:string; action?:string; revision?:number; correlationId:ID }
export type Result<T> = { ok:true; value:T } | { ok:false; error:Failure }
type Call<I,O=void> = (request:I)=>Promise<Result<O>>
type Job = { jobId:ID }
type Confirmation = { approvalId:ID } // 受信界面上的一次明确决定。绑定用途、内容、账号、目标、版本和期限，不能由模型构造
type EventKind = 'sync'|'message'|'draft'|'outbox'|'todo'|'ai'|'index'|'backup'|'lock'
type Change = { kind:EventKind; accountId?:ID; id?:ID; revision?:number; jobId?:ID; state:string; progress?:number }
type ProviderInput = { preset:string; address:string; provider:'imap_smtp'|'graph'; settings:Data; credentialHandle?:ID }
type AccountView = Account & { address:string; label:string; capabilities:string[]; revision:number; state:string }
type Removal = Account & { revision:number; planId:ID; localMessages:number; localFiles:number; pendingChanges:number; localDrafts:number; localArchives:number; unresolvedSends:number; pendingCharges:number; stoppedSends:number; affectedSearches:number }
type RemovalChoice = Account & { planId:ID; action:'disconnect'|'purgeLocal' }
type Evidence = { source:Version; kind:'message'|'attachment'|'sent'|'user'; locator:string; quote?:string }
type Address = { address:string; label?:string }
type Message = Version & { subject:string; from:Address; time:Time; unread:boolean; flagged:boolean; attachmentCount:number; language?:Lang; title?:string }
type Block = { blockId:ID; text:string; language?:Lang }
type Attachment = Ref & { name:string; kind:string; bytes?:number; state:string; risk:string }
type Detail = Message & { to:Address[]; cc:Address[]; replyTo?:Address; threadId?:ID; renderTicket:ID; blocks:Block[]; files:Attachment[]; warnings:string[] }
type Folder = Account & { id:ID; name:string; purpose?:string; unread:number }
type MessageQuery = Page & { accountIds?:ID[]; folderId?:ID; category?:ID; unread?:boolean; starred?:boolean; archived?:boolean }
type MailAction = 'seen'|'unseen'|'star'|'unstar'|'archiveLocal'|'unarchiveLocal'|'restore'
type Envelope = { identityId:ID; to:Address[]; cc:Address[]; bcc:Address[]; subject:string }
type Draft = Version & { mode:'new'|'reply'|'replyAll'|'forward'; source?:Ref; envelope:Envelope; editor:Data; attachments:Ref[]; privateState:Data }
type DraftView = Draft & {
 identities:string[]
 parts:{id:ID;name:string;inline:boolean;bytes:number;mime:string}[]
 original?:{from:string;replyTo?:string;to:string[];cc:string[];subject:string;text:string;missing:string[];inReplyTo?:string;references:string[]}
}
type Risk = { level:'normal'|'notice'|'warning'|'high'; reason:string; field?:string; blocking:boolean }
export type SendState = 'undo'|'offline'|'confirm'|'ready'|'submitting'|'unknown'|'accepted'|'partial'|'failed'|'cancelled'
// Graph 202 只更新任务状态。无逐人证据时结果为 unknown。stoppedAt 存在时原任务永不再提交。
type Send = Version & { subject:string; retryable:boolean; reviewed:boolean; superseded:boolean; detail:string; reviewKey:string; draft:Version; state:SendState; stoppedAt?:Time; copyState:'pending'|'saved'|'failed'|'unknown'|'local'; undoUntil:Time; results:{ address:string; state:'pending'|'accepted'|'failed'|'unknown'|'bounced' }[] }
// 仅使用 Send.results 中的稳定地址键。不可将显示名或消息头作为重试目标。
type SendDecision = { draft:Version; checkId:ID; intentId:ID; followupAt?:Time; onReconnect:'send'|'ask';undoSeconds?:0|5|10|20|30 }
type RetryDecision = Version & { intentId:ID } & (
 | { action:'resume' }
 | { action:'retryFailed'; recipientAddresses:[string,...string[]] }
)
// 事项、时间详情、拆分与推送预览的单一契约见 src/shared/tasks.ts，方法由 TodoCalls 导入。
// anchorVersion 为原选区版本。后台保存实际使用的上下文和权限版本，局部候选按当前锚点重验。
type Selection = { firstBlock:ID; lastBlock:ID; from:number; to:number; anchorVersion:number }
type WriteTask = 'compose'|'polish'|'translate'|'reply'|'pointReply'|'reverse'|'proofread'
// 本次请求只能收紧授权。禁读排除记忆输入，禁写阻止长期记录，临时模式至少禁写。
type MemoryUse = { noRead?:boolean; noWrite?:boolean; temporary?:boolean }
type WriteRequest = MemoryUse & { draft:Version; task:WriteTask; range?:Selection; target?:Lang; instruction?:string; tone?:'faithful'|'professional'|'flexible'; context?:Version[]; modelRef?:ID }
type Scope = { accountIds:ID[]; folderIds?:ID[]; filters?:Data }
type Hit = { source:Version; attachment?:Ref; field:string; snippet:string; locator:string; exact:boolean }
type Profile = { id:ID; label:string; role:string; local:boolean; capabilities:string[] }
type MemoryCategory='identity'|'style'|'term'|'contact'|'project'|'decision'|'progress'|'session'
type MemoryEntry={ category:MemoryCategory; text:string; scope:'global'|'account'|'contact'|'project'|'session'; name:string; localOnly:boolean; until?:Time; source?:Pick<Version,'id'|'revision'> }
type Memory=MemoryEntry & {id:ID;revision:number;origin:'user'|'mail'|'behavior'|'import';state:'pending'|'confirmed'|'rejected'|'expired'|'deleted'|'suspended';at:Time}
type MemoryPrefs={memory:boolean;disabledMemory:MemoryCategory[]}
type Revision=Pick<Version,'id'|'revision'>
type MemoryChange=Account & MemoryUse & ({action:'save';item:MemoryEntry}|{action:'correct';target:Revision;text:string}|{action:'rollback';target:Revision;to:number}|{action:'confirm'|'reject'|'expire'|'delete';target:Revision})
type MemoryTransfer={count:number;skipped:number;planId?:ID}
type Budget={day:number;month:number;single:number;initial:number;manualReserve:number}
type Usage={caps:Budget;day:number;month:number;reviewAt:number|null;rows:{day:string;model:string;kind:string;count:number;cost:number;unknown:number}[]}
type Area = 'general'|'accounts'|'ai'|'memory'|'rules'|'privacy'|'storage'|'about'
type Backup = { id:ID; at:Time; verified:boolean; protected:boolean; coverage:string[] }
type RestoreScope = 'full'|'attachments'|'memory'
type RestoreChoice = { planId:ID; scope:RestoreScope }
type RestorePlan = { planId:ID; snapshotAt:Time; budgetReviewRequired:boolean; conflicts:string[]; coverage:string[]; omittedCache:number; missingRequired:number; canRestore:boolean }
// Main 签发一次性授权。绑定对应决策的全部字段与当前版本，用户改变地址集合后重新确认。
type Approval =
 | ({ purpose:'send' } & SendDecision)
 | ({ purpose:'resend' } & RetryDecision)
 | { purpose:'stopTracking'; send:Version }
 | { purpose:'push'; previewId:ID }
 | ({ purpose:'remove' } & RemovalChoice)
 | { purpose:'removeDraft'; draft:Version }
 | ({ purpose:'restore' } & RestoreChoice)
 | { purpose:'trash'; items:Version[]; intentId:ID }
 | { purpose:'disclose'|'import'|'openLink'|'changePolicy'; target:ID; accountId?:ID; revision?:number }
type OutputPatch = { blockId:ID; replacement:string }
// 模型允许提出的候选。source 必须属于实际提供的版本，quote 必须能回原文。执行策略和状态转换留在程序。
export type ModelCandidate =
 | { kind:'analysis'; title:string; bullets:string[]; category?:string; items:{ type:'request'|'promise'|'waiting'|'possibleCompletion'|'notice'; actor:string; action:string; timeText?:string; uncertain:boolean; evidence:Evidence[] }[] }
 | { kind:'writing'; changes:OutputPatch[]; missing:string[]; differences:string[] }
 | { kind:'timeline'; events:{ when?:string; claim:string; evidence:Evidence[] }[]; people:string[]; conflicts:string[]; unknowns:string[] }
 | { kind:'translation'; pairs:{ blockId:ID; translated:string }[] }
export interface MailApi {
 confirm:Call<Approval,Confirmation>
 subscribe:(kind:EventKind, listener:(event:Change)=>void)=>()=>void
 accounts:{
  list:Call<void,AccountView[]>; presets:Call<void,{ key:string; label:string; verification:string }[]>
  // 通过主进程托管的受限输入或系统授权获取引用。不得经通用配置补丁返回凭据。
  credential:Call<{ kind:'mail'|'model'|'proxy'|'webhook'; target:ID },{ credentialHandle:ID }>
  authorize:Call<{ preset:string; address:string },{ credentialHandle:ID }>
  test:Call<ProviderInput,{ receive:string; send:string; warnings:string[] }>
  save:Call<ProviderInput & { previous?:AccountView },AccountView>
  inspectRemoval:Call<Account,Removal>; remove:Call<RemovalChoice & Confirmation,Job>
  folders:Call<Account,Folder[]>
 }
 sync:{
  run:Call<{ accountId?:ID; folderId?:ID; mode:'refresh'|'resume'|'pause'|'retry' },Job>
  status:Call<{ accountId?:ID },{ accountId:ID; state:string; covered:string[]; failed:number; lastChecked?:Time }[]>
 }
 messages:{
  list:Call<MessageQuery,List<Message>>; detail:Call<Ref,Detail>; thread:Call<Ref & Page,List<Message>>
  related:Call<Scope & Page & { addressOrDomain:string },List<Hit>>
  // 远程移动由后台按最新能力及 UID 世代复核，不安全时返回 UNSUPPORTED。
  change:Call<{ items:Version[]; intentId:ID } & ({ action:MailAction } | ({ action:'trash' } & Confirmation)),{ item:Ref; result:Result<Version> }[]>
  file:Call<{ part:Ref; action:'download'|'preview'|'saveAs'|'keep'|'releaseCache'; approvalId?:ID },Job>
  link:Call<{ message:Version; linkId:ID } & Confirmation>
 }
 composer:{
  contacts:Call<Account & { text:string },Address[]>; snippets:Call<Account,{ id:ID; title:string; trigger:string }[]>
  onFlush:(save:()=>Promise<boolean>)=>()=>void
  create:Call<Account & { mode:Draft['mode']; source?:Ref },DraftView>; list:Call<{accountIds?:ID[]},List<Version & {subject:string;updatedAt:Time}>>
  get:Call<Ref & { revision?:number },DraftView>; save:Call<Draft,Version>; remove:Call<Version & Confirmation>
  // 文件由用户选择、拖放或粘贴。只传受限字节，不接收本机路径。ticket 是本次导入的新部件 ID。
  attach:Call<{ draft:Version; ticket:ID; inline:boolean; name:string; mime:string; bytes:Uint8Array; doc?:Data; replaceId?:ID },DraftView>
  preview:Call<Version,{text:string;html:string}>
  picture:Call<{draft:Version;partId:ID},{mime:'image/png'|'image/jpeg';bytes:Uint8Array}>
  remote:Call<{ draft:Version; action:'sync'|'keepBoth'|'status'|'auto'|'manual' },Job & {state:string;other:string;automatic:boolean}>
  // 正式模型的任务接口保留给后续接入。0.5.0 模拟编辑器通过 ai.suggest 返回待选内容。
  suggest:Call<WriteRequest,Job>; check:Call<{ draft:Version; strict:boolean },{ risks:Risk[]; checkId:ID;detail:string }>
  queue:Call<SendDecision & Confirmation,Send>
 }
 outbox:{
  list:Call<{ accountId?:ID } & Page,List<Send>>; get:Call<Ref,Send>; cancel:Call<Version,Send>
  reconcile:Call<Version,Job>; repairCopy:Call<Version,Job>
  confirm:Call<RetryDecision & Confirmation,Send>
  // 核实仍无结果时，用户单独确认停止追查。原结果和证据保留，不能用作清除授权。
  stopTracking:Call<{ send:Version } & Confirmation,Send>
  // 仅生成草稿，不提交。原任务结果未知时警示重复风险，复核后走 check、confirm、queue。
  redraft:Call<Version,DraftView>
 }
 // 事项操作由共享运行时契约约束。拆分按原证据下标提交，主进程签发并独立确认预览。
 todos:import('../../../src/shared/tasks').TodoCalls
 // 0.5 本地模拟通道使用工程内的运行时契约，按草稿与任务 ID 复核。
 ai:import('../../../src/shared/language').LanguageCalls & {
  // 以下模型任务接口为正式能力契约，模拟能力由 LanguageCalls 描述。
  models:Call<void,Profile[]>; analyze:Call<MemoryUse & { sources:Version[]; language?:Lang },Job>
  translate:Call<MemoryUse & { message:Version; target:Lang; blocks?:ID[] },Job>
  // 局部写作可传入当前已保存版本，仅在来源、上下文和权限复核通过后返回重定位的候选。采用前再次校验。
  result:Call<Job & { currentDraft?:Version },{ state:string; sourceRevisions:Version[]; resolvedRange?:Selection; candidate?:ModelCandidate }>
  cancel:Call<Job>; usage:Call<Account & {start:Time;end:Time},Usage>; limits:Call<Budget,Budget>
  // 只运行固定合成样本，不读取邮箱数据。
  probe:Call<Account,{ok:true;model:string}>
 }
 memory:{
  list:Call<Account,{items:Memory[];prefs:MemoryPrefs;revision:number}>
  preview:Call<Account & MemoryUse & { source?:Revision;session?:ID },Memory[]>
  preferences:Call<Account & {revision:number;prefs:MemoryPrefs},MemoryPrefs>
  // 主进程逐次确认重要决定。文件及恢复密钥由原生选择器处理，渲染器只接收结果和短时恢复计划。
  change:Call<MemoryChange,Memory>
  history:Call<Account & { id:ID },Memory[]>; transfer:Call<Account & {mode:'export'|'restore'},MemoryTransfer>
  apply:Call<Account & {planId:ID},MemoryTransfer>
 }
 search:import('../../../src/shared/search').SearchCalls
 settings:{
  get:Call<{ area:Area; accountId?:ID },{ revision:number; data:Data }>
  update:Call<{ area:Area; accountId?:ID; revision:number; patch:Data; approvalId?:ID },{ revision:number }>
  transfer:Call<{ kind:'export'|'previewImport'|'applyImport'; previewId?:ID; approvalId?:ID },Data>
  security:Call<{ action:'events'|'quarantine'|'report'|'falsePositive'|'lock'; target?:Ref; approvalId?:ID },Data>
 }
 storage:{
  lock:Call<'standard'|'privacy'|'high'|'lock'|'unlock'|'status',{mode:'standard'|'privacy'|'high';locked:boolean}>
  drive:Call<{action:'configure'|'migration';hours:1|6|24|168}|{action:'list'|'take'}|{action:'pin';id:ID;value:boolean},{hours:number;points:{id:ID;at:Time;protected:boolean;files:number;omitted:number;missing:number}[]}>
  // 选择与确认均由 Main 处理，旧快照不能恢复授权。
  recover:Call<{scope:RestoreScope;localId?:ID},Job>
  usage:Call<void,Data>; backups:Call<void,Backup[]>; verify:Call<{ id:ID },Job>
  backup:Call<{ mode:'snapshot'|'migration'; includeVectors:boolean },Job>
  // 空目录、核心库损坏时也可用。Main 托管系统选包与凭据输入，不回传路径、密钥。
  // inspect 绑定来源和范围，planId 短时有效。切换前再次校验，必需对象缺失时拒绝。
  inspect:Call<({ source:'local'; id:ID } | { source:'pick' }) & { scope:RestoreScope },RestorePlan>
  restore:Call<RestoreChoice & Confirmation,Job>
 }
}
declare global { interface Window { readonly mailApi: MailApi } }
