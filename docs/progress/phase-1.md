# 阶段 1 · 收信、同步与本地搜索

往来 · Relay 0.2.3 开发版，Debian 13 Linux x64，Node 24.22.3、Electron 45.8.2、GNOME Keyring。只使用独立模拟库和合成数据，Gmail 为常用服务，163 为第二服务。没有登录真实邮箱、对外发信、改动真实邮件或调用 AI。

| 清单 | 已完成 | 保留待验 |
|---|---|---|
| [开发任务](../v1.4/08-tasks.md#p1) | T1-01 至 T1-16，16/16 | 真实接入与跨端另验 |
| [验收](../v1.4/07-delivery.md#s1) | 1.2、1.3、1.5、1.6、1.7，整组 5/7，子项 28/30 | 1.1a、1.4b 受阻，1.1 和 1.4 暂不勾选 |
| 阶段确认 | G0、G1 均未确认 | [阶段 0](phase-0.md) 的 T0-07、T0-12、T0-13 继续保留 |

## 0.2.0　接入、同步与故障恢复

- T1-01 初测 P1，故意拒绝解锁后等待 10 秒没有反馈。后台进程尚未启动完毕就收到了终止请求。调整为收到 spawn 再解锁，拒绝时保持锁定并及时反馈。原案复测返回 LOCKED，通过。

- T1-01 通过。Node 24.22.3、Electron 45.8.2、GNOME Keyring。运行 npm run typecheck、npm run build、node --test tests/setup*.test.mjs tests/connection.test.mjs tests/desktop.test.mjs，7 项通过。另复跑 tests/setup.test.mjs 通过，改配置、未测试、重复添加、授权重放均被拒绝，双账号在加密库重启后保留。支持模拟 TLS 和 STARTTLS，不接收真实密码。
- T1-02、1.1d 通过（仅模拟）。node --test tests/setup*.test.mjs tests/connection.test.mjs，6 项通过。Gmail 模拟 OAuth、英文特殊目录、标签与 MOVE。163 模拟授权码、ID、中文目录与 UIDPLUS。两者保留独立设置，刷新不更换目录 ID。无标记、重复或不可选目录不提供远程目标。两种代理均接入本机 CONNECT 替身，每次两条隧道。故障时只有代理请求，邮件端零连接，界面提示失败。零发信命令。实际系统代理、外部 OAuth 与第三方网络未测。
- 1.1a 受阻，依用户要求仅用模拟邮箱。恢复真实授权条件后按第 07 章用全新本机资料和获准的两个账号补验。1.1 整组与 G1 保留未确认。
- T1-03 通过。C19 的身份部分与会话回归见 node --test tests/identity.test.mjs，2 项通过。SQLCipher 中复用稳定 ID，分开正文、位置、线程。两个 Gmail 标签共用一份正文、附件元数据与索引事件。重复头、同主题、不同账号和不确定候选未误并。Graph 只测合成不可变标识。
- T1-04 与 1.2a、1.2b、1.2 通过（合成服务器清单）。node --test tests/pages.test.mjs tests/identity.test.mjs，5 项通过。十轮逐条比对，逐轮均为 7/7 位置、5/5 消息、5 条列表记录、5 条索引变更，差异全零。缺 UID 4、解析失败 UID 2 仍可保存 UID 3，重启后失败计数 2 → 2 → 1 → 0，才报告完成。断点触发器强制失败后六表均为 0，原页重拉成功。逐条证据由测试断言及每轮输出提供，尚未开放真实收信或写回。
- T1-05 通过。node --test tests/sync.test.mjs，4 项通过。定时轮询按上次结束时间调度，增量能力失效后回退全量核对。IMAP UIDVALIDITY 12 → 13，同 UID 的不同正文保留旧信、新建新信。Graph 仅做协议替身单测，按目录重启续取原链接、失效后冻结旧映射并复用不可变身份。无证据空页、循环链接不能报告完成。
- T1-06 初测 P1，十万封 SQLCipher 回填在并行运行其他测试时超过首轮 300 秒测试上限，未作通过判定。改用按时间排序的 UUIDv7 作为本地消息和会话 ID，核心库页缓存上限 32 MiB（按需使用）。保持密文、内存保护、样本量和逐条断言，复测超时上限 600 秒，增加数据库完整性检查和同轮断代理、休眠。
- T1-06、1.3a–d 和 1.3 复测通过。tests/history.test.mjs 首次复测 235.7 秒。npm test 共 33 项全部通过，其中同轮十万封测试 193.2 秒。在第 12620 封写入时强杀独立进程，重开后只有 12500 封，首个补取 UID 12501。断代理和休眠恢复分别从 20001、50001 继续。结束消息、位置、索引事件、列表各 100000，逐一核对正文与远端标识，错配 0，外键和完整性检查通过。tests/runner.test.mjs 另测代理退避 1、4、16 秒后停止，遵守限流指示，过期授权仅尝试一次，另一个账号继续写入。tests/sync.test.mjs 和 tests/pages.test.mjs 复核失效令牌、旧世代冻结与缺页不误删。tests/migration.test.mjs 单独通过，升级失败完整回滚。均为本机模拟。

2026-12-22 Debian 13 Linux x64，npm run pack 后对 ZIP 在另一目录解压。首次回归遇运行环境重连，重跑 RELAY_TEST_BINARY 指向解压程序的 node --test tests/desktop.test.mjs tests/setup.test.mjs tests/storage.test.mjs tests/channel.test.mjs，9/9 通过。全量与故障测试使用 Node + SQLCipher。只读同步组件已独立验证，当时尚未接通阅读工作台。模拟代理只代理本机请求。未验证 Windows、macOS 或真实邮箱。

可退回 0.1.0 仅运行技术验证，保留模拟目录与系统密钥，不将新版库交给旧程序降级写入。该构建完成 T1-01 至 T1-06，1.1d、1.2、1.3 有证据。

## 0.2.1　正文隔离

- 1.6a 初测 P1，同一旧沙箱文档内重新引用已解码图片可复用 Chromium 的文档缓存。没有外部请求或跨账号读取。整改为切换凭据时通知主页面销毁旧 iframe，按凭据新建独立文档，另查新文档访问旧图片。复验前不开放真实 HTML。
- 打包复测 P1。构建与打包重叠，app.asar 中 out/renderer/index.html 含 CSS 尾段，桌面程序未显示版本。该次输出作废。改为等待所有写入完成后依次执行类型、构建、打包和 app.asar 逐文件核验，再复跑安装包测试。
- T1-07、1.6a 复测通过。npm run typecheck、npm run pack、node scripts/check-package.mjs release/linux-unpacked/resources/app.asar，主程序及全部 12 个文件一致。Linux x64 打包回归 RELAY_TEST_BINARY 指向解包程序，node --test tests/body.test.mjs tests/setup.test.mjs tests/desktop.test.mjs tests/channel.test.mjs tests/storage.test.mjs，12/12 通过。ZIP 校验通过。DOMPurify 允许列表、脚本禁用的沙箱与 CSP 生效，仅加载当前正文和一张受控 PNG，外部请求 0。新文档不能复用旧图，跨账号、未校验图片、伪造链接确认均被拒。仅合成测试，未真实打开外链。

## 0.2.2　模拟收件、阅读、同步与保留

- T1-08、1.6b–d、1.6 通过（合成）。npm run typecheck、npm run build 和 node --test tests/body.test.mjs tests/security.test.mjs tests/setup.test.mjs tests/migration.test.mjs，8/8。C05、C17 中异常发件人、Reply-To、EORI、银行资料变化均有提示。误报仅处理所选邮件，不能放开危险附件。签名不符、双扩展、归档内宏、4 层嵌套、1001 项归档均拒绝预览。强退隔离线程后不调用外部程序，其他账号仍能入库，原附件仅可受控保存。安全事件不含正文、文件名、地址。仅预览 ≤1 MiB 的 UTF-8 纯文本，其他附件按风险受控另存，应用内文件处理上限 50 MiB，不宣称进行病毒扫描。核心库 v6 增加安全事件表，升级失败回滚测试通过。
- T1-09、1.1c 通过。npm run typecheck 和 npm run build 通过。node --test tests/inbox.test.mjs 两项通过，近期 7 封可见时更早 2 封尚未下载，163 独立完成，缺口按失败日期重试，授权过期停止。node --test tests/inbox-ui.test.mjs tests/setup.test.mjs tests/body.test.mjs 在 Electron 沙箱 5/5 通过，--relay-test-gap 仅注入合成故障，补齐后共 16 封，阅读选择不变，保留隔离和误报入口。按需附件未下载状态可见，
- T1-10、1.4a/c 通过（模拟）。npm run typecheck、npm run build。node --test tests/devices.test.mjs tests/inbox.test.mjs tests/migration.test.mjs tests/pages.test.mjs tests/sync.test.mjs 12/12。核心库 v7 仅增加模拟事件和位置修订触发器。C03 两个独立库收到同一模拟服务的已读、星标、移动及手机回复。核对原信 ID、会话、收件人、PDF 名称，重放两轮无重复。C19 双标签共一份正文、附件清单和索引输入，无 AI 调用。node --test --test-concurrency=1 tests/devices-ui.test.mjs tests/inbox-ui.test.mjs 在 Electron 中 2/2。自动预览及切走不标已读，主动打开持续可见 2 秒生效，可设 5 秒或关闭，支持手动标未读。未用真实手机、网页或真实邮箱。
- T1-11 通过（模拟）。核心库 v8 按契约增加 pending_operations。node --test tests/offline.test.mjs 3/3 通过，核验重启已满足意图零重放、同意图异操作拒绝、同标记被另一端反复切换后不覆盖、移动后旧位置不写、独立标记合并、账号互不阻塞。tests/devices、inbox、migration 共 5 项通过。npm run typecheck、npm run build 通过，Electron 顺序运行 tests/devices-ui.test.mjs、tests/inbox-ui.test.mjs 2/2，暂停后待同步提示和继续同步均可复现。仅处理读星写入及外部模拟移动引起的冲突，回收与还原由 T1-13 实现。
- T1-12、1.1b、1.4d 通过（模拟）。核心库 v9 增加备份固定与对象清理记录。npm run typecheck、npm run build，node --test tests/inbox.test.mjs tests/retention.test.mjs tests/sync.test.mjs 12/12。近期 7 封后注入新信优先显示，旧信补齐后共 10 封。节省空间保留老信元数据，按需补齐正文。标准附件默认未下载，完整归档自动保存 8 份模拟原件和对应附件。两台模拟电脑独立归档，远端变更数为零。明确远删后普通副本、个人存档、固定、草稿、备份、本地归档分支逐项对照。无空间、写入中断均未报告已保存。Electron 顺序运行 tests/inbox-ui、devices-ui、setup 三项通过，附带清缓存、固定、隔离预览及归档验证。
- 整体回归至 T1-12，npm test 55/55，约 129 秒。十万封强退恢复 111.6 秒，最终 100000 条，错配零。
- T1-13 模拟分支通过。npm run typecheck、npm run build，node --test tests/relocation.test.mjs tests/offline.test.mjs tests/devices.test.mjs 9/9。初测确认超时用例因测试时钟 API 用法有误中断（测试问题，未放行），改用可调时间后全案复测通过。未连接真实服务或改动外部资料。
- 1.5e 模拟通过。node --test --test-name-pattern='1.5e' tests/relocation.test.mjs，2/2。Gmail 仅 UID MOVE 9，163 仅 UID COPY 7 → 核实副本 → UID STORE 7 → UID EXPUNGE 7。B 保持另一端的待删标记。无安全能力及复制拒绝零写入，复制、标记或 MOVE 后掉线不重放。目标证据不符不清除。均为持久化模拟服务命令记录，未测厂商服务器。
- 1.4b 受阻。仅模拟端的读星、移动、回复和原信关联验证通过。恢复条件为获得自有测试邮箱和可操作测试信的明确许可，再对照手机、网页及两台电脑验证两个方向。当前用户指定仅用模拟邮箱，不执行真实移动、标记或发送。
- 1.4e 模拟通过。1.5e 后运行 node --test --test-name-pattern='1.4e|1.5d|移动后保留|反复切换|重启先核对' tests/relocation.test.mjs tests/offline.test.mjs 共 5/5。移动目标或标记改变、权限或世代失效时均不覆盖，已完成意图零附加写入。同步详情可见冲突。
- 1.5d 模拟通过。上述 5 项复测含二次确认与还原，取消、串账号、替换 ID 或修订号、过期和重放均拒绝，还原后同一本地 ID。打包界面 tests/inbox-ui.test.mjs 发起伪造确认也被主进程拒绝。确认决定使用测试回调，未人工点选系统原生对话框。

Linux x64，npm run pack 与 node scripts/check-package.mjs release/linux-unpacked/resources/app.asar，14 个文件一致。设置 RELAY_TEST_BINARY 为解包的 relay-mail 路径后，运行 node --test --test-concurrency=1 tests/inbox-ui.test.mjs tests/devices-ui.test.mjs tests/body.test.mjs tests/setup.test.mjs tests/desktop.test.mjs tests/storage.test.mjs tests/channel.test.mjs 共 14/14。ZIP 完整性验证通过。仅使用本地合成测试，未发布。需回退时保留 v9 模拟库与密钥，0.2.1 仅用于独立测试资料或其升级前的配套副本，不降级写入新版库。

## 0.2.3　离线查找、工作台与账号管理

- T1-14 初测。文件名与主题同含“发票”时来源定位错误，改为完整文件名优先。区分全字段分词命中和限定正文的测试条件。另发现 C19 清除搜索后列表选择已恢复、正文空白（P1），重现为选择早于列表行恢复。改为依赖实际可读行的账号及 ID 加载。下列复测均保留原场景。
- T1-14 通过。npm run typecheck、npm run build 和 node --test tests/find.test.mjs 3/3，断网按账号、联系人、主题、正文、附件名、编号定位，保留 R03、带符号量值，隔离后旧命中不可见。Electron 执行 node --test tests/find-ui.test.mjs 1/1，Gmail 下全局搜索 412 命中 163 王敏，复核账户与 ID、返回位置和原文。故意破坏隔离测试目录中的 search.db，SQLCipher 拒绝错误页，核心库可读，单独重建后命中一致。
- T1-15 通过。npm run typecheck、npm run build，Electron 中运行 node --test tests/workspace.test.mjs。1440×900、1366×768、1280×800、1152×720、1024×768 的主栏与工具条均无横向溢出。740×600 按层级切换，Esc 返回保留滚动位置。两个分栏拖动后重启宽度不变。跨账号批量已读与本地归档、分类保存与重开、输入焦点和 J/K 导航已测。核心库 v10 增加本地规则，设置按已实现功能分栏。
- 1.7a–c、1.7 通过。node --test --test-concurrency=1 tests/find.test.mjs tests/find-ui.test.mjs tests/workspace.test.mjs tests/devices-ui.test.mjs tests/migration.test.mjs tests/setup.test.mjs 共 8/8，含 C19 实际 ID 与重建前后逐项比较。测试中预期出现损坏索引的错误页诊断。
- T1-16 通过。核心库 v11 增加保存搜索及账号清理触发器。npm run typecheck、npm run build 通过，node --test tests/removal.test.mjs tests/migration.test.mjs 7/7，桌面顺序运行 tests/setup.test.mjs、tests/find-ui.test.mjs 2/2。预览统计草稿、归档、邮件、文件、待同步操作、保存搜索及待核项目，系统确认绑定账号、计划和动作。取消、过期、伪造、重放、同数量下草稿版本或筛选改变均不放行。预览后新增草稿、移动仍待核对时拒绝清除。断开后仍能阅读和搜索，旧授权不可重连，新授权复用原 ID。清除后重加使用新 ID。原生确认通过决策回调单测，Electron 实测预览和伪造请求拒绝。
- 1.5a–c、f–h 通过。T1-16 完成后运行 node --test --test-concurrency=1 tests/retention.test.mjs tests/relocation.test.mjs tests/removal.test.mjs，15/15。1.5a–c 复核三种下载范围、两种保留策略、两台设备各自归档和未下载附件状态。1.5f–g 复核无安全能力时零写入且仍能本机归档，未知结果两次对账仅一次复制或移动。1.5h 使用 163 一份合成草稿及附件引用、一封归档、待同步记录和跨账号筛选。提交前故障回滚后保留断开及原引用，提交后故障保留清理记录，重开密文库续做两次，旧账号、文件、索引和筛选均不可访问。Gmail 本机列表、同名草稿和无关搜索保留，模拟服务独立库前后逐条相同，新增命令零。
- 1.5 整组通过（模拟）。上述 15 项含 1.5d/e 复测，A 的位置按能力从原目录移到回收站再还原，B 的位置和另一端待删除标记不变，三个关联任务与八个子项均有证据。

## 0.2.3　回归与交接

2026-12-22。在已解锁的临时桌面用户目录执行 `npm run typecheck`、`npm test`，全量 70/70 通过，无跳过，171.6 秒。十轮每轮 7/7 个位置和 5/5 封消息，逐条差异 0。十万封强退与恢复 138.2 秒，从 12501、20001、50001 依次继续，最终错配 0。C05、C17 风险样本及 C19 命中 ID、清空搜索后的选择与滚动位置复测通过。Gmail 和 163 的跨端操作使用模拟设备。Graph 仅为协议故障替身。

顺序完成 `npm run pack` 和 `node scripts/check-package.mjs release/linux-unpacked/resources/app.asar`。Linux x64 ZIP 完整性检查通过，另目录解压后对 app.asar 再运行相同检查，两次均与 14 个构建文件逐一相同。未发布。设置 `RELAY_TEST_BINARY` 为新解压目录中 `relay-mail` 的绝对路径后运行以下命令。

```sh
node --test --test-concurrency=1 tests/workspace.test.mjs tests/find-ui.test.mjs tests/devices-ui.test.mjs tests/inbox-ui.test.mjs tests/body.test.mjs tests/setup.test.mjs tests/desktop.test.mjs tests/storage.test.mjs tests/channel.test.mjs
```

解压版回归 16/16，无跳过。两轮测试的[脱敏结果](phase-1-results.txt)保留十轮差异、掉线断点、安全移动命令和隔离请求核对。Linux 包仅供本机受控验证，未人工点击原生清除或回收确认框。模拟账号预览中的发件与费用数为 0，本阶段尚无发件箱及费用台账。2.3r、3.1d 和 5.4d 须在相应前置完成后复测。

**回退**　退出客户端后保留 v11 模拟资料和原系统密钥。0.2.2 只使用独立测试目录或与其配套的升级前副本。禁止直接降级写入 v11 或覆盖唯一副本。

**待补验**　按条件恢复 T0-07（Windows、macOS 原生安装）、T0-12（核对 0.3a 的现行版本和提交计数，取得自有收件地址与试投许可）、T0-13（双服务授权）。随后用获准自有邮箱补 1.1a、1.4b。真实写回前先逐条对账，范围仅限获准测试信。资料不齐时不勾选 1.1、1.4、G0 或 G1。

**下一编号**　阶段 1 范围内仅余上述补验。清单给出的独立开发候选为 T2-01「统一编辑器入口」，本轮未开始阶段 2。
