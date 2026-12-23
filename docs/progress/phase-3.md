# 阶段 3 · 模型、记忆与多语言

最新记录为下方 0.5.0。T3-08 至 T3-14 已按用户指定在本机模拟，正式前置和 G3 保留。仅用于受控验证。

## 0.4.0 · 前次交付

0.4.0，2026-12-23 UTC，Linux x64，基线 0.3.0。第 08 章 T3-01 起，按可执行前置完成 3A 的本地部分。沿用 Gmail 和 163 模拟账号、合成内容与进程内模型替身，无真实模型、密钥、费用、邮件投递或推送。保留 G0、G1、G2 及已有受阻项。

## 验证计划

- C18 检查模型角色、去重、撤销、费用、重加与恢复。C12、C17 检查最小输入、来源权限与注入。C10、C16 检查记忆版本、授权和旧证据。C20 复测独立恢复。阻断时核对实际请求数及库内变化。
- T3-01 前置 T0-02、T0-06、T1-09 已勾选。先验证本地路由和隔离。3.1b–d 等待 T3-03。T3-05 需实测模型，3B 待 T3-08 满足前置后再做。

## 按序记录

- T3-01　通过。`node --test tests/gateway.test.mjs tests/migration.test.mjs tests/daily.test.mjs` 6/6 和 `npm run typecheck` 通过。核心库 v15，预置契约要求的队列、结果、设置与用量表。按五种角色选择，执行参数仅为模型 ID、获准载荷和取消信号。检查同意图复用、旧版本失效、未知能力拒绝、结构错误和撤销。
- T3-02　通过。`node --test tests/ai-policy.test.mjs` 3/3。修正闭包中的可选类型后类型检查通过。按服务、任务、账号、文件夹、项目、联系人、邮件和附件取严。预制附件随版本及内容授权，3.2 待 T3-04 的撤权与注入测试。
- T3-03　通过。`node --test tests/ai-budget.test.mjs` 4/4。接入费用表和账号移除，重跑 gateway、ai-policy、daily、removal 共 14/14 通过。模拟价目按版本计微元，账务日为 UTC。未知价格阻止，超时保守预留。付费任务仅在真实接入另行授权后才能实施。
- 3.1b 3.1c 3.1d　C18 通过。`tests/ai-budget.test.mjs`。单次上限预估 11910 微元，首个调用预留占满当日额度，第二个被拒，首笔结算 300。月、单次、批量初始化、主动保留、未知价格逐项阻止。限流三次均零费用，超时 1 次待核，输出异常按用量结 70，执行中取消保守待核。移除失败回滚匿名合计为零，成功后已用 160 加待核 11910，未调用释放 11910，重新添加当日当月均仍计 12070。
- T3-04　通过。`node --test tests/gateway.test.mjs tests/ai-policy.test.mjs tests/ai-security.test.mjs tests/ai-budget.test.mjs` 13/13，类型检查与构建通过。额外拦截 C12 由待确认、预计改写为已批准、保证的样本。该规则只覆盖已测表达，不能证明模型语义正确。
- 3.2a 3.2b 3.2c 3.2d 3.2e 3.2　通过。`tests/ai-policy.test.mjs` 与 `tests/ai-security.test.mjs`。新账号云请求 0，允许的 Gmail 30 天边界自动及 31 天主动各 1，向量另授权后 1，163 未授权 0。预制片段、原件、图片逐一核对本机各 1、显式授权后模拟云各 1，替换后均 0。本机失败 1、转云 0，真实附件提取待 5.1b。
- 3.3a 3.3b 3.3c 3.3d 3.3　通过。C17 正文获准 6 次，受限账号、文件夹、联系人、附件标记均 0。五种额外命令和伪造证据均拒绝。发件、授权、记忆、缓存变更 0，账号策略外部推送为关闭。两条在途迟到结果丢弃，排队第三条未调用，缓存读也须重新授权。
- T3-05　受阻。真实本机推理和云服务均未接入。恢复前核对 3.1b、3.1c、3.2、3.3 的替身证据，取得真实服务、合成样本和费用授权。3.1a、3.1e、T3-08 及依赖项保留。T3-06 与 T3-07 可独立执行。
- T3-06　通过。`node --test tests/memory.test.mjs` 4/4，`node --test tests/ai-ui.test.mjs` 1/1，`npm run typecheck`、`npm run build` 通过。设置页按邮箱管理，当前会话不入库。版本 1 → 2 → 3 回退，重要记录二次确认，独立密钥与加密副本分别保存，恢复只生成本机待确认项。错钥、改动、跨账号、旧计划、重复导入未覆盖既有内容。C20 快照独立恢复后记忆与费用可读、授权清空、账务待核。
- T3-07 界面初测 P1。写作风格开关由后台保存结果驱动，测试在异步保存返回前断言状态未切换。改为点击后核对保存反馈、实际开关、预览数量及重启后数据，在复测前不放行。
- T3-07　通过，开关原案复测通过。`tests/memory-use.test.mjs` 4/4、`tests/ai-ui.test.mjs` 通过。类型检查与构建通过。禁读不组装记忆，不复用旧结果。禁写、临时模式不新增可信记录、建议或结果缓存。模拟本机与云端输入分开核对。C17 隔离关联邮件后，草稿保留，暂停云端草稿同步，未提交发件转复核，新增尝试 0。
- 3.4a 3.4b　通过。`tests/memory.test.mjs` 与 `tests/memory-use.test.mjs`。八类逐一关闭，每次从 8 条变为 7 条，关闭账号为 0 条。普通个人偏好可保存，重复行为只建议，三次无依据的 R4 已批准均被拒。核实后记录的 R3 依据删除或收紧权限后立即暂停使用。桌面预览 3 条，禁读 0 条，关写作风格 2 条，重启仍关闭。3.4c 依赖 T3-08，当前替身结果不能代替。
- 3.4d　实机待验。`tests/ai-ui.test.mjs` 在同一 Linux 主机同时使用两个独立 Electron 用户目录和加密库。A 端 3 条记忆，模拟用量 600 微元。B 端初始 0 条、0 微元，预览没有修改，手动恢复后 3 条均待确认，确认并删除术语后 B 端 2 条，A 端仍 3 条，两边用量不变。`tests/memory-use.test.mjs` 覆盖独立分析及撤销来源。两台物理电脑未实测，保留待核，届时用同一合成账号在两机复现。
- 追加 C17 复现 P0 风险。仅在隔离替身内构造非仅本机的联系人记忆。来源含验证码，另一封普通来信触发的模拟云请求却携带了关联标记。实际桌面只允许新建仅本机记忆，无真实服务或数据外发。暂停相关放行，撤回 T3-07 与依赖它的勾选，补测 3.2e、3.3b。
- T3-07　修复后重新通过。将整封信的敏感检查前移到共同来源读取函数，正文、附件及关联记忆都受约束。`node --test tests/ai-policy.test.mjs tests/ai-security.test.mjs tests/ai-budget.test.mjs tests/memory-use.test.mjs tests/memory.test.mjs tests/gateway.test.mjs` 22/22，追加 C17 原案本机获得 1 条，模拟云端 0 条，3.2e、3.3b 重验通过。另核对取消缓存读取、超时后相同意图禁止重放、恢复后保留记忆禁用项并清空服务授权。
- 3.4a 3.4b　复测通过。`tests/ai-ui.test.mjs` 两个独立资料目录、`tests/memory-use.test.mjs` 5 项和 `tests/memory.test.mjs` 4 项均通过。原界面测试 P1 与合成数据权限 P0 风险均已修复。
- 3.4d　保留上文的实机复测入口。两套隔离实例均在单机验证，不能证明双机结果。

## 可核对的边界

| 进程内替身 | 声明的能力 | 主要测试用途 |
|---|---|---|
| device | 本机文本、文件、图像、本地三维向量，接口不保证结构化响应 | 纯本机、故障不转云、记忆范围 |
| standard | 模拟云端文本、文件、结构化响应 | 日常分析与翻译路由、去重、计量、撤权 |
| plus | 模拟云端文本、文件、图像、结构化响应 | 增强与视觉路由、切换后权限 |
| embed | 模拟云端三维向量，独立空间 mock/1 | 单独开启向量化、维度与空间校验 |

以上是 `mock-1` 的能力声明。模型替身只接收指定能力范围的数据，主程序不接受渲染器提交的模型指令、原文或地址来运行检查。桌面「运行模拟检查」只提交固定合成块，模拟用量 40 个输入单位和 10 个输出单位，按 10 和 20 微元计为 600 微元。该测试既无真实费用，也不验证模型输出质量。用户设置的新建记忆始终仅本机，当前工程没有开放真实推理、真实发送或推送入口。

## 构建与交接

- Debian 13 x64，Node 24.22.3，npm 11.19.1，Electron 45.8.2，SQLCipher 4.20.0。解锁 GNOME Keyring，保持 Chromium 沙箱，使用隔离用户目录。真实界面由 Electron 驱动，测试进程模拟原生确认和文件选择结果。没有人工点击、两个物理终端或 Windows、macOS 安装验收。
- `npm run typecheck` 通过。`node --test tests/migration.test.mjs` 2/2。另在独立目录用 0.3.0 的 `tests/write-store.mjs` 创建测试草稿，调用旧版 `daily().take()`，用当前 `restorePoint`、`openCore`、`loadDraft` 读取升级副本。原备份仍为 v14，升级副本 v15，原主题一致，无已连接账号，完整性正常且无外键错误。
- 回退时完全退出，保留 v15 模拟库、密钥、文件和恢复点。0.3.0 只能使用其独立目录或升级前的 v14 健康副本，降级打开 v15 会被拒绝。加密记忆导出仅含当前已确认的有效长期记录，不能取代整体备份。不自动继承旧授权。
- `npm test` 最终 140/140 通过，0 失败、0 跳过，136.4 秒。首次回归的 138 项不累计。强退前完整提交 12500 条，重启首个 UID 12501，恢复后十万条错配 0。双邮箱十轮对账每轮差异 0。回归含阶段 2 每日备份、发件防重投与账号清理。
- `npm run pack` 后运行 `node scripts/check-package.mjs release/linux-unpacked/resources/app.asar`。Linux x64 ZIP 归档检查通过，解压至独立目录后对该目录的 `resources/app.asar` 重跑检查，两次均 15/15 匹配。ZIP SHA-256 为 `d308351c42ea8fdf4bf67178f8f6a40a2b41f93ffe6433d68dab76143064f759`。

在解锁的隔离图形会话中，从工程根目录运行以下命令复测，替换为解压版可执行文件路径。

```sh
export RELAY_TEST_BINARY=/path/to/unpacked/relay-mail
node --test --test-concurrency=3 --test-timeout=60000 tests/ai-ui.test.mjs tests/setup.test.mjs tests/workspace.test.mjs tests/find-ui.test.mjs \
  tests/devices-ui.test.mjs tests/inbox-ui.test.mjs tests/body.test.mjs \
  tests/desktop.test.mjs tests/storage.test.mjs tests/channel.test.mjs \
  tests/compose-ui.test.mjs tests/rich.test.mjs tests/drafts-ui.test.mjs \
  tests/parts-ui.test.mjs tests/cloud-ui.test.mjs tests/send-ui.test.mjs \
  tests/sent-ui.test.mjs tests/daily-ui.test.mjs
```

解压版首轮未设单项超时，28/29 通过。1.7b 在 `tests/workspace.test.mjs` 第 49 行拖动侧栏的 `mouse.move` 等待超过 90 秒，主动结束该测试窗口后报页面关闭。相同解压目录单独执行 `node --test --test-timeout=50000 tests/workspace.test.mjs`，1/1 通过，双栏尺寸重启后保留。首次停顿原因未确定，未改动应用、用例或断言。上方复测命令增加单项超时限制。

解压版第二轮 28/29，分栏拖动后立即读到侧栏 255、列表 352 像素，列表低于用例下限 360。暂停确认 1.7b 和 1.7，保留既有记录，核对实际落盘和渲染时序。

- 1.7b 定位。相同解压版连续往返拖动列表 20 次，实际可见宽度交替为 368 和 336。再按事件对照 8 次，拖动中一帧内本机已保存 370，界面分隔条仍显示 365，下一帧一致。352 对应经过 354 的中间位置。原失败未采集逐帧证据，尚不能完全确定当时的原因。诊断时还发现列表同步后正文框可能尚未出现。
- 仅加强 `tests/workspace.test.mjs`。等待每种窗口的正文可见，每次拖动前聚焦窗口，拖动后等待显示值和本机保存值均达到目标，逐项断言实际位移 25 和 32 像素。保留原宽度下限和重启比对。未改产品代码，解压版与前两轮相同。
- 解压版第三轮 29/29 通过，0 失败、0 跳过，90.8 秒。1.7b 约 13 秒，含重启和窄窗。此前 140 项全量回归使用加强前的分栏用例。解压版复测与全量用例重叠，不累计。
- 1.7b、1.7 重新通过。开发构建 `node --test --test-concurrency=1 --test-timeout=60000 tests/find.test.mjs tests/find-ui.test.mjs tests/workspace.test.mjs tests/devices-ui.test.mjs tests/migration.test.mjs tests/setup.test.mjs` 共 9/9 通过，54.9 秒。覆盖 1.7a–c，主动破坏合成索引时产生预期的密文校验错误，重建后原信与命中 ID 正常。
- `node docs/v1.4/checklist.mjs --check-docs` 通过，11 份 Markdown、568 处本地链接。

## 0.4.0 交接时状态

阶段 3 已完成 T3-01 至 T3-04、T3-06、T3-07。任务 6/14，验收组 2/9，子项 14/49。3.1、3.4 和 G3 未通过，后续依赖项目尚未开始。G0 至 G2 和已有受阻项保持原记录。

- 本阶段恢复入口为 T3-05。实测前需明确允许的本地及云服务、合成样本和预算，验证接口与实际用量后再继续 T3-08、3.4c 及 3B。T3-13 另需 T2-15 和 2.1f。3.4d 等两台物理电脑具备条件后补验。未进入日常试用。
- 清单返回的跨阶段独立候选为 T6-01「模拟数据故障」。本次范围为阶段 3 的本地工作，未启动阶段 6。

## 0.5.0 · 按用户指定使用模拟模型继续

从 T3-08 到 T3-14 逐项做本机模拟验证。C16 核对账号、版本及记忆，C01、C07、C09、C19 核对阅读与分析，C05、C06、C11、C12、C18 核对术语、错误与费用，C09、C15 核对编辑、恢复和防误发。沿用合成邮箱，不联系真实服务。前一节为 0.4.0 收工时状态。本轮按用户明确指定推进模拟分支。T3-05、T2-15、2.1f、3.4d 等正式前置保留，模拟记录不能解锁 G3 或正式试用。

- T3-08 模拟。`node --test tests/continuity.test.mjs` 2/2，C16 账号 A 的技术澄清单和称呼随手改传入本机乙，账号 B 的私有译法及未授权私有字段为零。相同输入命中一次缓存，切换指令、语气、术语版本分别重新调用。禁读无记忆，禁写与临时模式无新增缓存。换模型取消旧请求，撤销授权后不能采用。3.4c、3.5a–d 保留真实接口补验，实际向量空间另按 5.2c。
- T3-09 模拟。`node --test tests/parallel.test.mjs tests/continuity.test.mjs tests/ai-policy.test.mjs` 6/6，类型检查通过。3.6a–c 中、英、法和阿拉伯语按段标识。重复打开累计一次翻译，关闭自动后仅手动一次，禁用后新增零次。原始链接仍由主进程持有，表格、方向和编号保留。模拟词库未覆盖或对齐失败时保留原文。
- T3-10 模拟。`node --test tests/glossary.test.mjs tests/parallel.test.mjs tests/continuity.test.mjs` 5/5。导入预览忽略越权字段，敏感行未入库。初测其他账号尝试确认会错误消耗本账号预览，改为先校验账号和版本再消耗。畸形占位符注入测试首次命中已有缓存，改用临时请求确保实际调用。逐项复测通过。编号、正负号、单位、条件及承诺变化均产生差异。
- T3-11 模拟。`node --test tests/anchor.test.mjs tests/continuity.test.mjs tests/ai-budget.test.mjs` 8/8。两段选区前插入内容后从位置 1 移至 5，实际引用版本、选区变化及重复锚点均拒绝，断网替身失败后原稿保留。生成中及待选时检查发件均被阻止。
- 桌面初测：等待设置保存反馈后校验开关。通用剪贴板权限禁止导致复制失败，改由主进程只复制核对过的候选，未扩大页面权限。将 R3 标明在提示中以便识别遗漏。选区测试原快捷键组合得到折叠光标，改用原生选区并先确认实际选中文字。`tests/assist-ui.test.mjs` 两个案例分别复测通过，覆盖 C09 采用撤销、C15 生成中与待选时强退并重开、要点、逐项回复和零入队。
- T3-12 模拟。`node --test tests/proof.test.mjs tests/anchor.test.mjs tests/check.test.mjs` 5/5。3.8 用 C01、C05、C06、C09、C11、C12 校验数字、币种、含税、条件、批准、责任、漏答和虚构附件。修改后重新校验。回译输入只含 blocks、maxOutput、structured、target、task，原文修改后旧回译失效，局部再拟只返回一个候选。
- 3.9a 首次 1440×900 切换时发现原稿首行纵坐标从 308 变成 275。收紧有模拟工具时的格式栏间距后，在 1440×900、1366×768、1280×800、1152×720、1024×768 逐项复测，正文宽度 837 像素，切换前后首行、滚动和焦点符合预期。
- 3.9c 与含记忆备份复验。`node --test tests/ai-projection.test.mjs tests/daily.test.mjs` 首批 4/4。采用、取消、仅复制三条路径逐项比较模拟云草稿、本机收件人视图、双正文和文件。生成前获得的检查凭据在待选时也不能入队。2.5 增量备份后从独立目录恢复记忆 v2 及附件，旧投递任务无重放。
- T3-13 仅本机模拟。通过 3.9c 本地对照后，`node --test tests/ai-projection.test.mjs` 2/2。Gmail 与 163 的 TLS 回环替身各走三条路径，合计 6 封。使用 PostalMime 解析每封，逐一核对最终纯文本与 HTML、原签名、引用、超链接、内嵌图和普通附件字节。每条路径只有一个模拟信封，未发现私有字段。证据可通过设置 `RELAY_RECEIPTS` 为已有的本地目录输出六份合成 .eml。T2-15、2.1f 未完成，T3-13 和 3.9b 不能正式确认。
- T3-14 模拟。`node --test tests/brief.test.mjs` 2/2。C01 仅一次合并分析，短标题、分类、两条摘要与三个行动候选均有原文对照，未建待办。C07 无行动、无长摘要。C09 未将 R3 指示写成审批。首测低估位置触发器的版本变化，按库内值核验，旧版本被拒。Gmail 多标签及归档后 revision 由 1 到 3，重启后任务、调用、用量记录与缓存行各 1，修改正文后新增 1 次，收紧文件夹权限后新增 0 次。`tests/brief-ui.test.mjs` 原文、双语、译文、左右对照和关闭恢复通过。

### 0.5.0 追加复测与证据索引

- C16 复核。原断言要求保留 RFI，和用户确认的“RFI 译作技术澄清单”冲突。现校验模型甲按术语成文，乙的实际输入含最新手改、称呼和修正后的术语。两个模拟向量配置使用 local/1 和 local/2，原始记忆相同。T3-05 接入后尚需复测真实模型。
- 3.7e 原桌面测试在一次 DOM 批改后未得到候选。改为在生成过程中按 Enter、Ctrl+Home 以及 Ctrl+End 逐笔输入前文和末段，先断言三段原文，再核验采用及一次撤销均保留首尾手改。工作线程另用延迟返回的模型验证重定位和过期拒绝。
- 3.9a 用 30 段长信复测，首轮原文返回位置为 370 像素，期望 180。仅延迟复位未解决。拦截测试窗口的滚动写入后定位到 ProseMirror 的焦点观察器。现只在恢复原焦点的短时窗口阻止自动追随旧光标，正文和译文均复测为 180，切到模拟乙并取消后原稿完整。
- 3.8a/d 增加只改计税口径、只改星期的反例。原规则把“不含税”也匹配为“含税”，且未覆盖每个星期。调整后两项均有提示，中、英、法同义样本无误报。阅读遇到同级术语冲突时不调用，手动选择只影响本次，其他账号的术语变更不再清除当前账号译文。`node --test tests/parallel.test.mjs tests/proof.test.mjs` 4/4 通过。
- 0.5.0 仍按 v15 加密核心库运行，未引入新服务、迁移或第三方模型。只验证模拟甲和模拟乙的上下文、授权、界面与样例。翻译和写作按有限短语与规则返回，不能推断通用语言质量。固定片段沿用本机引用，测试仅用合成占位符。回译本轮手动触发。未接真实服务，未测两台物理电脑、Windows、macOS、真实投递与实际向量重建。

| 模拟子项 | 主证据（均在 `tests/` 下） |
| --- | --- |
| 3.4c、3.5a–d | `continuity.test.mjs`、`memory-use.test.mjs`、`anchor.test.mjs` |
| 3.6a–c | `parallel.test.mjs`、`brief-ui.test.mjs` |
| 3.6d–i | `brief.test.mjs`、`brief-ui.test.mjs` |
| 3.7a–i | `assist-ui.test.mjs`、`anchor.test.mjs`、`ai-projection.test.mjs`、`compose-ui.test.mjs` |
| 3.8a–f | `glossary.test.mjs`、`parallel.test.mjs`、`proof.test.mjs`、`assist-ui.test.mjs` |
| 3.9a | `assist-ui.test.mjs` 五档尺寸和长信 |
| 3.9b、3.9c | `ai-projection.test.mjs`。3.9b 的本机替身只证明合成消息在回环链路的内容，不能证明服务商实收 |

### 0.5.0 复现

2026-12-23 UTC，Debian 13 x64，Node 24.22.3，npm 11.19.1，Electron 45.8.2，SQLCipher 4.20.0。在已解锁 GNOME Keyring 的隔离图形会话运行。测试用 Chromium 沙箱、独立资料目录和自动化键盘鼠标。无真实服务调用和费用。先按 README 准备依赖，再在工程根目录顺序执行。

```sh
npm run typecheck
npm test
npm run pack
node scripts/check-package.mjs release/linux-unpacked/resources/app.asar
# 将 RELAY_TEST_BINARY 指向另一目录中从 ZIP 解出的可执行文件
export RELAY_TEST_BINARY=/path/to/unpacked/relay-mail
export RELAY_RECEIPTS="$(mktemp -d)"
export RELAY_ASSIST_SCREENSHOT="$RELAY_RECEIPTS/editor.png"
export RELAY_BRIEF_SCREENSHOT="$RELAY_RECEIPTS/reading.png"
npm test
node scripts/check-package.mjs "$(dirname "$RELAY_TEST_BINARY")/resources/app.asar"
node docs/v1.4/checklist.mjs --check-docs
```

- 开发构建首轮 `npm test` 159/159，零失败、零跳过。追加阅读冲突用例、含税及星期边界后再次执行 `npm run typecheck` 通过。`npm run pack` 只构建 Linux x64 测试包。ZIP 完整性校验通过，打包目录和独立解压目录的 app.asar 各 15/15 文件与构建输出相同。ZIP SHA-256 为 `ee938625f89d508cf71372069bdad82098506749b4748fb27a378b49c0744c0c`。
- 两份清单与 0.4.0 逐行比较，除模拟标记外，任务、前置、验收条件和勾选状态均相同。在临时副本分别尝试提前勾选 T3-08、T3-13、3.5a、3.9b，均被依赖检查拒绝。正式清单 `--check-docs` 通过，11 份 Markdown、570 处本地链接。
- 需要回退时完全退出，保留 0.5.0 模拟库及相应密钥、附件和恢复点。回到 0.4.0 时使用原来的健康副本或单独的测试目录。未确认的发件任务和费用不得因恢复而自动再执行。
- 最终版全量回归 `npm test` 160/160，0 失败、0 跳过、0 取消，166.6 秒。桌面用例通过 `RELAY_TEST_BINARY` 运行 ZIP 解压后的 0.5.0，可执行文件报告 `packaged=true`。其余单元、协议及数据用例运行同版源码。包括十万封历史异常退出恢复、双服务模拟发件、预算与记忆、阅读、编辑器和校对。构建目录重建后再次核对解压版 app.asar 仍为 15/15 匹配。

### 0.5.0 本轮交接

- **模拟完成**　T3-08 至 T3-14 共 7 项。3.4c、3.5a–d、3.6a–i、3.7a–i、3.8a–f、3.9a–c 共 32 个子项已按模拟范围核对。证据包 `Relay-0.5.0-evidence.zip` 含测试标题与统计、编辑器及阅读截图、6 封仅在本机回环接收的合成邮件和校验值。
- **正式进度**　任务 6/14，验收组 2/9，子项 14/49。T3-05 仍受阻，3.1a、3.1e 等待该任务，3.4d 等待双机。G3 未确认，未进入日常使用。T0-07、T0-12、T0-13、1.1a、1.4b、T2-15 保留原记录和恢复条件。
- **恢复入口**　阶段 3 下一正式任务是 T3-05。待明确真实本地和云端模型、合成输入及费用许可后再实测，并按原依赖复验模拟项。T3-13 须另等 T2-15、2.1f、3.7、3.8、3.9a、3.9c 通过，并获得实际试投许可。Gmail 为常用服务，163 为第二服务。当前两者均仅使用模拟邮箱。清单推荐的跨阶段独立候选 T6-01 不在本轮范围，尚未启动。阶段 4 未启动，行动候选未转为待办。
