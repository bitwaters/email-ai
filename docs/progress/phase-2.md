# 阶段 2 · 编辑器、发件箱与备份

往来 · Relay，Linux x64。基线 0.2.3，独立模拟库和合成邮件，Gmail 为常用服务，163 为第二服务。无真实接入、外发、云端模型或发布。沿用 T0-07、T0-12、T0-13、1.1a、1.4b 受阻，G0、G1 未确认。清单以 08、07 章为准。

- T2-01 开始。以 C01 两版和 C15 准备 2.1a、d 的入口和参与者对照。四种入口复用单栏编辑器，核实账号和别名，拒绝伪造或失效原信，不从密送或正文推断收件人。后续前置未齐前不确认 2.1 子项。
- T2-01 通过。0.3.0。npm run typecheck、npm run build，node --test tests/compose.test.mjs 1/1，Electron 顺序执行 tests/compose-ui.test.mjs、tests/workspace.test.mjs 2/2。C01 核实原信、参与者、身份和引用链，异常 Reply-To 不自动填入。四入口、输入框防快捷键、五种窗口和窄窗通过。原件未下载时转发提示。2.1a/d 等后续本地投递对照。
- T2-02 通过。npm run typecheck、npm run build，Electron 顺序运行 tests/compose-ui.test.mjs、tests/rich.test.mjs 2/2。Tiptap 3.35.3，初始 12 磅，可设常用字体和字号。C15 表格保留编号、8 %、200 箱与 15.00 kW，清除活动内容与冗余样式，外部请求为零。核对链接限制、选区格式、固定片段、撤销重做、表格增删与组合键。发件任务及收件端比对等 2.1b/e。
- T2-03 初测 P1。命令触发窗口关闭，重开未找到最后改动的第三版，编辑器关闭和强退前已成功版本可恢复。保留用例，增加页面卸载时的未保存拦截和版本对照。类型检查另发现界面地址数组与契约不符，统一为 Address 对象。未放行关窗保存。
- T2-03 通过。按 Electron 45.8.2 关闭事件约定同时拦截窗口关闭和页面卸载，等待落盘成功后再退出。npm run typecheck、npm run build，node --test tests/drafts.test.mjs tests/compose.test.mjs 2/2，Electron 顺序执行 tests/compose-ui.test.mjs、tests/drafts-ui.test.mjs 2/2。关窗原案复测读到第三版。约 2 秒停输落盘、强杀后恢复最近已保存版本、切换及关闭即时保存、拒绝旧版本和写入异常通过。2.2a 等 T2-04 与文件一同复验。
- T2-04 通过。npm run typecheck、npm run build，Electron 顺序执行 tests/parts-ui.test.mjs、tests/parts.test.mjs 2/2。C15 文件选择、粘贴截图、替换、缩放、拖放和删除通过。经受限字节接口导入用户选择的数据，不传任意路径。按账号保存验证后的密文对象，草稿版本仅引用相应文件。移走原件后重开并逐字节核对，错误账号及损坏文件不能读取。
- 2.2a 通过。移走源文件后强杀实际 Electron，顺序执行 node --test --test-concurrency=1 tests/parts-ui.test.mjs tests/drafts-ui.test.mjs tests/parts.test.mjs tests/drafts.test.mjs 4/4。C15 重开有原主题、正文 200 箱、替换后的 160 px 图片和独立文件，已移除的拖入文件未复现。
- T2-05 通过。npm run typecheck、npm run build，Electron 及独立模拟端 tests/cloud-ui.test.mjs、tests/cloud.test.mjs 3/3。首次关开关断言早于异步持久化，保存中禁用并等结果再比对，复测通过。
- 2.2b、2.2d 通过。远端与本地各一版，显式保留两版后远端两份可查。断网排队、联网续传、模拟远端写满保留本机。默认手动，逐账号开关，白名单投影核对旧版、隐藏引用、批注、要点与回译均不外传。
- T2-06 通过。npm run typecheck、npm run build，tests/compose-ui.test.mjs、compose.test.mjs、rich.test.mjs 和 receipt.test.mjs 均通过。修正测试误删原单元格和定位到编辑器占位图的问题。
- 2.1a、c、e 通过。四入口和格式工具、Office 数值表格、截图、普通件、预览与纯文本对照，无模型调用。独立 PostalMime 解析两种回环 TLS 实收，核对 UTF-8 双正文、回复链、内嵌图片和普通件字节。仅信封有 Bcc，收件端无密送头。
- T2-07 通过。npm run typecheck、npm run build，tests/check.test.mjs、rich.test.mjs 2/2。实际发送预览使用主进程授权，绑定版本、检查编号、意图、联网策略和跟进时间，30 秒一次有效。单测以确认回调验证取消、篡改、跨账号与风险阻断。入队消费和故障计数随发件箱继续验证。
- T2-08 通过。核心库 13，npm run typecheck 与 node --test tests/freeze.test.mjs tests/migration.test.mjs tests/check.test.mjs 3/3。事务绑定带摘要的附件清单、原版本、意图与逐人集合。双击同任务、跨账号同 ID、同版本新意图、冻结后插入替换和无意图提交均受控。跨任务尝试先由目标触发器阻断，已校准错误类型。
- T2-09 通过。npm run typecheck、npm run build，tests/compose-ui.test.mjs、tests/waiting.test.mjs 4/4，tests/send-ui.test.mjs 1/1。默认五秒，10 封逐封撤销，截止后拒绝。独立 Electron 测试进程中替换一次系统弹窗返回值，核对确认内容、撤销和恢复 v2。10 分钟与 31 分钟、跨日、提醒选择、身份和权限变化分支已测。
- T2-10 通过。npm run build、tests/send-ui.test.mjs 2/2，tests/deliver.test.mjs 3/3。增加 MIME 缓冲类型检查后 npm run typecheck 通过。领取先核实角色和全部地址，持久化每次信封再提交。部分拒绝后仅向选定对象投递，错误子集与首次缺人均被拦。
- 2.1b、d、2.2c 通过。正常实收后模拟输入法组合键，发件箱仍为一项，无新增检查或提交。C01 四组原信、编辑器数据、冻结、收件端原文与 SMTP 信封对照。异常 Reply-To 需主动填入。正常实收后以 SQLite 触发器分别注入保存、冻结写满，均报错，旧版可读，任务、意图、尝试、网络与服务接受均仍各一。2.2a–d 齐备。
- T2-11 通过。npm run typecheck，tests/sent.test.mjs 3/3、tests/deliver.test.mjs 和 tests/migration.test.mjs 4/4。模拟 Gmail 由服务商保存，163 模拟 APPEND，写入失败或应答丢失后核对均为一个副本、一次正文。终答丢失和后续退信保留逐人证据，停止须另行确认，明确另发进入新版本。
- T2-12 通过。npm run typecheck、npm run build，tests/send-ui.test.mjs、resume.test.mjs、sent.test.mjs 顺序 8/8，追加完全退出确认重启 1/1。待办发件存在时关闭窗口隐藏到系统托盘，无未决发件则沿用原窗口行为。
- 2.4a–d 通过。Electron 主窗口隐藏后完成提交，原生退出提示可取消，确认完全退出重开后需复核。强制结束倒计时重开需复核。模拟提交事务被打断后为待核实，长休眠复核、短休眠保留，双设备用同账号两份独立密文库，另一设备尝试数为零。系统对话框以测试进程模拟按钮选择，未做不同桌面托盘图标人工目视。
- T2-13 初测。SQLCipher 4.20.0 的 cipher_status 返回字符串 1，统一转数字后严格判断。另复现导出后同连接不可用 current_locations。核对锁定版本的 sqlcipher_exportFunc、[上游实现](https://github.com/sqlcipher/sqlcipher/blob/master/src/sqlcipher.c)及 [Delta Chat 导入逻辑](https://github.com/deltachat/deltachat-core-rust/blob/main/src/sql.rs)，视图和触发器由目录写入。导出后重开加密副本加载目录，缓存判断先于断开。修正并发测试沿用已删除附件和模拟恢复未重连的问题。tests/daily.test.mjs、recovery.test.mjs 4/4。
- T2-13 通过。npm run typecheck、npm run build，tests/daily-ui.test.mjs、workspace.test.mjs 2/2。默认本机每日，保留最近 3 份已验证恢复点。隐私与安全可手动创建和验证。阶段 2 的独立恢复使用 restorePoint 与隔离进程，换机、完整切换界面及单项恢复见 T6-03–05。
- 2.5a–c 通过。C20 三次快照新增文件数为 1、1、0，第三次删除一项当前草稿引用，旧版对象仍在。固定引用后并发修改，独立子进程仅凭备份和恢复密钥在新目录恢复，网络连接 0。源机发出后恢复旧队列转未知，新增提交 0。错钥、损坏和必需件缺失不切换，模拟重授权后补回缓存。第四次清理仅淘汰最早快照。
- T2-14 通过。npm run typecheck，node --test tests/faults.test.mjs，合成场景及回环协议，覆盖 2.3a–r。复用 tests/freeze.test.mjs、deliver.test.mjs、sent.test.mjs、resume.test.mjs、daily.test.mjs 和 removal.test.mjs。另以 tests/sent-ui.test.mjs 补验 163 异常 Reply-To 先留空、主动选定、密送隔离、确认详情与重开后单一 Sent 正文。

## 2.3　受控服务核验

[41 条采样记录](phase-2-evidence.json)保留任务数、协议提交、接受记录数、信封、模拟副本和附件引用数。表中按步骤计数，自动对照由 `tests/faults.test.mjs` 执行，模拟未实际送达互联网。2.3l 以本机 SMTP 接收后屏蔽指定对象的结果，2.3m 以写回应答前中断事务复现。连接池和 Graph 仅作故障替身。

| 编号 | 验证结果 |
| --- | --- |
| 2.3a、c、e | 10 个任务逐封撤回，0 次提交。双击返回同一任务。冻结后不可更改正文、增删替换文件、串用意图或缺初始意图。 |
| 2.3b、f | 忘带附件、敏感对象、异常回复、重要变更逐案 0 任务、0 提交。等待时更换身份、撤销权限、损坏文件或调整风险策略各 1 任务、0 提交。 |
| 2.3d、g、h | 迟到与跨账号未新增提交，另发创建新版本。10 分钟续发一次，31 分钟或跨日复核前 0 次，确认后各 1 次。 |
| 2.3i、k | SMTP 丢终答、连接池断线、Graph 504 与 202 各 1 次提交、接受 1 次。重启、联网和缺失副本未重发。202 仅请求已接受，逐人仍未知，供 4.2d、4.4b 重放。 |
| 2.3j、n | 两种副本策略各 1 次正文、1 份副本。模拟退信只影响抄送地址，原接受记录保留。 |
| 2.3l、m | 首次漏人、漏密送、加人、重复均 0 次调用。明确失败方单独重试，混合测试三人各尝试 1、1、2 次，后一次只有选中的失败者。中断后未知不能普通继续，旧快照恢复亦不重投。 |
| 2.3o–r | 倒计时或离线断开后提交 0 次。未知阻止清除，取消停止决定、重启、重连均保留记录，明确停止后另行清除。回滚前后 3 条版本引用、两个文件字节和校验值不变，清除后本账号引用为 0，其他账号与独立模拟端不变。 |

补测 SMTP 451 在可控时钟内最多尝试 3 次，550 永久拒绝只尝试 1 次。实际桌面默认非连接池，测试连接池设置 `maxRequeues=0`。单次确认与停止追查使用独立用途，禁止清除授权复用。

## 余项与边界

- T2-15 受阻，2.1f 未测。此次只允许模拟邮箱。Gmail 仍需桌面 OAuth 与获准测试账号，163 需启用对应服务并在本机授权。两端均未连接真实投递适配器，未指定获准自有测试收件地址或实发许可。恢复时先补验阶段 0、1 的相应真实通道和同步证据，复核当前版本防重投，再按 T2-15 逐一核对提交数、原始信头、实收内容、密送、CID、附件与已发送副本。
- 2.1 整组、G0、G1、G2 未确认。G2 还缺本人关闭 AI 后的受控收发体验。当前仅供模拟开发验证，不进入日常试用。继续保留 T0-07、T0-12、T0-13、1.1a、1.4b 的原记录及恢复条件。未开展阶段 3。

## 构建与复测

0.3.0，2026-12-22 UTC。Debian 13 x64，Node 24.22.3，npm 11.19.1，Electron 45.8.2，SQLCipher 4.20.0，Nodemailer 11.1.0。使用隔离桌面、临时用户目录与解锁的 GNOME Keyring。未登录任何真实邮箱、调用真实模型、外发或发布。

- `npm run typecheck` 通过。`npm test` 全量回归 115/115，无跳过，297.0 秒。随后单独增加并执行 `node --test tests/sent-ui.test.mjs` 1/1。当前共 116 个不同用例。实际桌面和模拟协议分开验证，测试选择原生确认按钮的返回值由隔离进程中的测试工具控制，客户端无自动确认开关。
- 兼容性回归中，十万封历史同步强退前已提交 12500 条，重开从 UID 12501 继续，断代理和休眠后从 20001、50001 继续，最终 100000 条，错配 0。两种模拟服务连续十轮逐项比较，每轮 7/7 个位置、5/5 封邮件，无差异或新增重复索引。
- 回退前完全退出，保留当前 v14 模拟库、密钥、受保护文件与恢复点。旧构建 0.2.3 只用独立目录或配套的升级前 v11 健康副本，不允许覆写或降级使用最新库。
- `npm run pack` 生成 Linux x64 解包目录。运行 `node scripts/check-package.mjs release/linux-unpacked/resources/app.asar` 后压缩到 ZIP，校验归档，在空目录解压后对 `resources/app.asar` 重新运行同一检查。两次均为 15/15 个文件与构建产物一致。ZIP 的 SHA-256 为 `ee34ee0222cb3d0fd90651dd194888bd34b447824032363a58ae320afd6a1d6b`。
- 2026-12-23 UTC 补验。`npm run typecheck` 通过。在 SQLCipher 4.20.0 空库执行 `docs/v1.4/contracts/core.sql`，33 张表，`integrity_check` 为 ok，`foreign_key_check` 无异常。运行 `node docs/v1.4/checklist.mjs --check-docs`，11 份 Markdown、567 处本地链接校验通过。
- Linux x64 ZIP 首轮因工作区重启中断，未计作通过。恢复后使用相同归档从头重跑，28/28 通过，0 跳过、0 失败，192.7 秒。含双账号重启、密钥存储、阅读、检索、编辑、模拟收件、托盘、备份与窗口布局回归。这些是对上述用例的打包复验，不重复计入用例总数。

在已解锁系统密钥环的 Linux 图形会话中，从工程根目录运行。将 ZIP 解压到独立目录并替换下面的路径。

```sh
export RELAY_TEST_BINARY=/path/to/unpacked/relay-mail
node --test --test-concurrency=3 tests/workspace.test.mjs tests/find-ui.test.mjs tests/devices-ui.test.mjs \
  tests/inbox-ui.test.mjs tests/body.test.mjs tests/setup.test.mjs \
  tests/desktop.test.mjs tests/storage.test.mjs tests/channel.test.mjs \
  tests/compose-ui.test.mjs tests/rich.test.mjs tests/drafts-ui.test.mjs \
  tests/parts-ui.test.mjs tests/cloud-ui.test.mjs tests/send-ui.test.mjs \
  tests/sent-ui.test.mjs tests/daily-ui.test.mjs
```

## 交接

阶段 2 已完成任务 14/15、验收组 4/5、验收子项 34/35。恢复真实测试后从 T2-15 继续，接着核对 2.1f、2.1 整组和 G2 前提。清单下一独立候选为 T3-01「建立单一模型调用入口」，本次未开工。
