# 阶段 0　技术验证

以 V1.4 第 08 章推进。首项 T0-01 建立最小桌面工程，空白用户目录验证版本显示，启动、类型、测试及打包都须可重复。只使用合成数据。Windows、macOS 安装与数据链统一由 T0-07 实测。

## 构建与证据

2026-12-22 · Relay 0.1.0 · Debian 13 x64（X11）· Node 24.22.3 · npm 11.19.1 · Electron 45.8.2。使用锁文件 `npm ci` 后运行 `npm run typecheck`、`npm test`、`npm run pack`。运行打包回归时令 `RELAY_TEST_BINARY` 指向生成的可执行文件绝对路径，再执行 `node --test tests/*.test.mjs`。测试使用一次性目录，退出后清理，回退时退出验证程序并保留原用户数据。

- T0-01 通过。`tests/desktop.test.mjs` 在空目录核对窗口、实际启动版本 v0.1.0、上下文隔离与渲染器沙箱。源码构建与 Linux 解包程序均通过。云端受限命令环境无法创建 Chromium 用户命名空间，改在支持该能力的执行环境复测通过。0.1 仍需双平台原生安装验收。
- T0-02 通过。`tests/desktop.test.mjs` 核对主窗口经 preload、Main、单个 utilityProcess 读回 notice-0412。另一个同 URL 窗口、跨账号、越域 ID、未知字段和非法输入均被拒。只暴露业务方法，使用严格 DTO 校验出入参。验证用例不代表已接入真实邮件。
- T0-03 通过。`tests/storage.test.mjs` 直接启动两个独立 Electron 进程（Playwright 的启动器会模拟钥匙串）。在隔离的 D-Bus 会话使用 GNOME Keyring 48.0、gnome_libsecret 和 safeStorage，通过私有端口将密钥交给后台。better-sqlite3 13.2.0 + SQLCipher 4.20.0 community + SQLite 3.54.1，OpenSSL 3.5.7。每次打开验证加密、外键、JSON、版本 1 和完整性，合成信 notice-0412 的随机正文摘要重开一致，磁盘无 SQLite 明文头。仅验证专用目录，普通启动不写入合成邮件。
- T0-04 通过。`tests/storage.test.mjs` → `src/worker/storage/search.ts`。独立加密 search.db 使用 Intl.Segmenter（zh-CN、word）和 FTS5 unicode61，写入与查询使用相同规范化。发票、INV-2026-0412 在重启前后均找到 notice-0412。跨账号和缺失前导零的 INV-2026-412 不命中。
- T0-05 通过。Linux x64 的 sqlite-vec 0.1.9 由锁文件固定，构建时固定扩展摘要。`tests/storage.test.mjs` 复跑 1024 维合成向量，首次及重开均返回相同来源 ID，距离 0。隔离 vector.db 后通道关闭、加密全文查询仍成功，未创建替代库。其他平台待实测。
- T0-06 通过。`tests/storage.test.mjs` 覆盖 AES-256-GCM 合成签收单流式写入、校验、同目录原子发布、提交引用及读回。分别移走密钥、替换为另一套系统封装密钥、模拟系统拒绝、强制 basic_text，应用拒绝打开，三库和附件逐字节不变。截断附件验证失败，放回原件后同案复测成功。
- T0-07 受阻，0.1a–d 未确认。`.github/workflows/phase-0.yml` 当时仅配置了手动运行，后续进度见本页原生安装复测。Linux x64 解包程序通过空目录启动、隔离、加密库重开、检索、附件及异常密钥回归。需在 Windows x64、macOS arm64/x64 的原生 CI 和本机分别构建安装，并用 `RELAY_TEST_BINARY` 指向安装的 Relay.exe 或 Relay.app/Contents/MacOS/Relay，运行 `node --test tests/*.test.mjs` 核对原生依赖与重启结果。不得以 Linux 结果确认 0.1。
- T0-08、0.2a–d、0.2 通过。`node --test tests/storage.test.mjs` 使用随机 32 位十六进制合成标记，UTF-8、UTF-16LE 正对照均能检出。实扫核心库、全文库、向量库各 1、写入中的 WAL 各 1、附件发布前临时对象 1、正式对象 1、测试诊断导出 1 和测试用户目录其他缓存等 6 个文件、进程错误输出，明文命中均为 0。SQL 临时排序限内存。仅覆盖已实现区域，附件预览缓存及正式诊断包实现后另测。密钥异常与原库比对见 T0-06。
- T0-09 通过。`tests/desktop.test.mjs` 在后台已领取读取任务时发起重复读取，强制终止该进程。实测事件为实例 1 领取一次 → 退出 → 实例 2 领取一次。界面出现中断提示，点击“重新连接”后重新读到原信。应用进程统计为 1 → 0 → 1。仅限只读任务，不重放写入。
- T0-10、0.4a–c、0.4 通过（C20 阶段 0 范围）。`node --test tests/recovery.test.mjs` 使用真实 SQLCipher 在线导出，固定读快照后在另一连接提交 12 次写入，原库最终版本 15、恢复版本 2。独立 Node 进程使用空目录，自动选取合成包，独立随机恢复凭据经 stdin 输入，无原钥匙串或邮箱登录。阻断并统计 TCP 连接，尝试 0 次。核对正文、草稿、记忆、签收单字节和关联。错误凭据、损坏附件不发布，已有恢复结果保持不变。仅为存储链路实测，系统文件对话框、跨系统迁移和 C20 后续业务留到对应阶段。
- 兼容记录（T0-10，P1 已修复）。首次附加未创建的目标报 SQLITE_CANTOPEN。核对 better-sqlite3 13.2.0 的 database.cpp 打开标志、SQLCipher 4.20.0 的 sqlite3.c 中 attachFunc 与 sqlcipher_exportFunc，以及 electron-better-sqlite3-sqlcipher 0.5.0 的 exportEncryptedCopy 实现。ATTACH 继承打开标志。先建独立密文目标，再以 fileMustExist 重新打开并附加来源，调用双参数 sqlcipher_export，复测原案及磁盘、权限、进程用例 7/7 通过。
- T0-11、0.3a 通过。`node --test tests/submission.test.mjs` 用 127.0.0.1 临时端口、合成收件箱、固定时钟测试。Node 24.22.3、Nodemailer 11.1.0 非池化，SMTP 正常与丢失 DATA 终答各连接 1、DATA 1、服务接受 1。Graph 替身使用 Node http.request 独立连接，无 SDK、中间件、重定向或重试。202 与接受后 504 各 POST 1、接受 1。两类故障均返回 unknown。仅说明当前本地通道。实发前须核对实际协议、运行时和同一发送实现的提交次数，不得拿替身当授权。
- T0-12 受阻。本人选定 Gmail 为常用服务，163 为第二服务。`tests/connection.test.mjs` 用本地 TLS 替身测试 ImapFlow 2.15.1 的 Gmail XOAUTH2 与 163 IMAP ID、EXAMINE、只读 UID、SMTP verify、凭据失效与重新连接，无 MAIL/RCPT/DATA。真实 Gmail 尚缺桌面 OAuth 客户端和本人授权，且未获自有试投地址及单封试投许可。0.3b 未测，恢复时先复核实际通道 0.3a，再核对服务接受和实收。
- T0-13 受阻。`tests/oauth.test.mjs` 使用 oauth4webapi 3.8.9、本机随机回环端口与替身，拒绝错误、重复或重放 state，验证 S256 PKCE、刷新、撤销和撤销后失效。未打开真实授权页面，未复用任何已登录账号。Gmail 需要本人在系统浏览器完成桌面客户端授权。163 需要本人开启 IMAP/SMTP 并在受控本机使用客户端授权码。两者均须补测真实授权、失效及重连。0.3c 未勾选，其他服务未实测。

## 回归

- 首轮并发构建和测试时，DOM 已有版本号，但主窗口尚未收到显示事件，出现一次 `visible: false`（P2，测试时序）。保留可见性和全部沙箱断言，在断言前限时等待窗口 show 事件。已复测开发服务器窗口、源码构建和 Linux 解包程序。
- `npm ci` 在全新目录重建原生模块，`npm run typecheck`、`npm run build` 通过。`npm test` 13/13，使用 `RELAY_TEST_BINARY` 的混合回归 13/13。其中桌面和安全存储使用 Electron 程序，快照、收发及 OAuth 验证使用独立 Node 进程与替身。`npm audit --omit=dev` 未报告生产依赖漏洞。原生编译有第三方 C++ 分支贯穿警告，构建工具链仍含间接依赖的弃用提示。

- 全新目录按同一锁文件重建后回归 13/13。`npm run dist` 生成 Linux x64 ZIP，解压到另一空目录，`app.asar` 逐字节一致。设置 `RELAY_TEST_BINARY` 后执行 `node --test tests/desktop.test.mjs tests/storage.test.mjs`，6/6 通过。包内只包含自编译的 better_sqlite3.node 和已核验的 vec0.so 两种原生扩展。未运行 Windows、macOS 工作流。

### 阶段 0 复核

- T0-07 补充安装证据。`tests/storage.test.mjs` 直接核验运行平台、进程架构、打包状态、Electron 与实际加载的 SQLite、SQLCipher、sqlite-vec 版本，分别记录首次与重启的全文、精确及向量来源。日志只保留合成 ID、摘要和技术字段。工作流中检查 macOS 模块的构建机路径依赖与 Windows 包内 OpenSSL，Windows 安装验证进程排除构建机的 PATH。Linux x64 本机重开及停用向量复测通过。双平台工作流未执行，0.1 状态不变。
- T0-12、0.3a 补测。`tests/channel.test.mjs` 在 Electron 45.8.2 的 utilityProcess（内置 Node 24.24.0）运行，和构建机 Node 24.22.3 的测试分开记录。仅连接回环替身，用 Nodemailer 11.1.0 与 ImapFlow 2.15.1 进行 TLS、XOAUTH2、单次 SMTP 投递和只读 IMAP 核对。五案各 MAIL 1、RCPT 1、DATA 1、接受 1。正常有实收、丢终答有实收、丢终答无结果、丢终答多结果、正常但 ID 不符分别返回 accepted/received、unknown/received、unknown/absent、unknown/multiple、accepted/unverified。Graph 替身接受后 504，POST 1、接受 1、unknown。无真实投递，0.3b 仍未测。
- T0-13 补测。`tests/connection.test.mjs` 验证 Gmail 与 163 遇到不可信证书时，替身未收到任何协议命令。`tests/oauth.test.mjs` 模拟拒绝授权和重复 code，令牌请求 0 次，回环端口关闭。0.3c 仍需真实授权记录。
- 本轮回归通过 `npm run typecheck`、`npm test`（17/17）、`npm run pack`。将 Linux x64 解包目录封为 ZIP 后在另一空目录解压，设置 `RELAY_TEST_BINARY` 指向解压出的 relay-mail，`node --test tests/*.test.mjs` 17/17。窗口、存储和通道测试使用指定 Electron 程序，其他用例为 Node 进程。本轮尚无可靠的 Windows、macOS 或真实邮箱证据，任务和验收勾选未变。

## T0-07 原生安装复测 · Relay 0.8.0

2026-12-23（执行机 UTC）。范围为第 07 章 0.1a–d，前置 T0-04、T0-06 已完成。0.1 未另列第 06 章场景。只用合成邮件 `notice-0412`、附件和 1024 维合成向量。本次不做真实收发、模型调用、升级试用或版本发布。

| 原生目标 | 安装包 | GitHub Actions | 本机 |
|---|---|---|---|
| Windows x64 | NSIS EXE | [windows-2025](https://github.com/bitwaters/email-ai/actions/runs/51424234642/job/158900336941) 安装专项 6/6，含专项共 214/214 | 待在干净测试用户下安装 |
| macOS arm64 | DMG | [macos-26](https://github.com/bitwaters/email-ai/actions/runs/51424234642/job/158900336582) 安装专项 6/6，含专项共 214/214 | 待在 Apple Silicon 原生环境安装 |
| macOS x64 | DMG | [macos-15-intel](https://github.com/bitwaters/email-ai/actions/runs/51424234642/job/158916892337) 安装专项 6/6，含专项共 214/214 | 待在 Intel Mac 安装 |

**验收进度。** [第九轮 GitHub Actions](https://github.com/bitwaters/email-ai/actions/runs/51424234642) 已成功，三个目标均使用提交 [fa2739a](https://github.com/bitwaters/email-ai/commit/fa2739a11d9cba68773d28a1b2fb592e1f4312b8)。每个目标的 214 项包括安装专项 6 项、工作台 1 项和其余回归 207 项，其中含独立 Node 进程和本地替身。未跳过、未取消。独立本机验收尚缺三套环境，T0-07 仍受阻，0.1a–d 暂不勾选。

[原生验证记录](phase-0-native.json) 按作业编号保存结果。`ci` 列出提交、运行链接、失败步骤、测试组计数和归档摘要。`installedProbes` 仅收录已通过安装专项且有归档的原始脱敏报告。核对归档 SHA-256、源码提交、工作流编号、目标架构及锁文件后再收录。专项通过但随后回归失败的报告保留 `regression: failed`。未取得运行器的作业没有验证结果。

- 0.1a 三个 CI 目标在干净目录安装并启动 Relay 0.8.0，逐项比对 16 个打包文件。还要在独立的 Windows 和两种架构的 Mac 上分别出包安装。
- 0.1b 三个目标均实测 Electron 45.8.2、SQLCipher 4.20.0 community、SQLite 3.54.1、FTS5、sqlite-vec 0.1.9，外键与 JSON 检查通过。Windows 随包提供 libcrypto-3-x64.dll，macOS 静态链接 libcrypto。各平台的安装包和模块摘要见对应报告。
- 0.1c、0.1d 各目标在同一测试用户目录启动四次。首次写入、重启、移走向量库、放回向量库后，正文摘要一致，全文和精确查询均返回 `notice-0412`。向量查询依次为距离 0、0、不可用、0，命中时来源均与原信一致。
- Linux x64 对照。第六轮为 212/212。第八轮新增了保存期间的选区定位和 Windows 系统状态防护用例。对同版源码运行 `npm run typecheck`、`npm run dist`、`npm run verify:native -- linux-x64 --full`，安装专项 6/6、工作台 1/1、其余 207/207，未跳过。记录在 `linuxControl`，不计入上述本机实测。

**复现。** 在每台干净的测试机用同一份源码、Node 24.22.3 和 npm 11.19.1。仅使用一次性测试用户，Windows 静默安装会写入该用户的卸载信息。不要在已有 Relay 数据或已安装正式程序的账号上运行。

- Windows 需要 Visual Studio C++ 构建工具、Python 和 vcpkg。PowerShell 先执行 `vcpkg install openssl:x64-windows`，将 `$env:OPENSSL_ROOT_DIR` 设为 vcpkg 的 `installed\x64-windows` 绝对路径，把其 `bin` 放在 PATH 首位，再设置 `$env:CSC_IDENTITY_AUTO_DISCOVERY="false"`。
- macOS 需要 Xcode 命令行工具、Python、Homebrew 和 `brew install openssl@3`。运行 `export CSC_IDENTITY_AUTO_DISCOVERY=false`，使用本机架构的 Node 和可用的系统钥匙串。不要用 Rosetta、模拟钥匙串或关闭沙箱来填补证据。
- 依次执行 `npm ci`、`npm run typecheck`、`node docs/v1.4/checklist.mjs --check-docs`、`npm run dist`。最后按平台运行 `npm run verify:native -- win32-x64 --full`、`npm run verify:native -- darwin-arm64 --full` 或 `npm run verify:native -- darwin-x64 --full`。CI 对同版提交手动触发 `.github/workflows/phase-0.yml`，三组独立运行。

**判定和证据。** `scripts/verify-native.mjs` 核对平台，安装到全新临时目录。Windows 从 EXE 安装并在 better_sqlite3.node 同目录验证随包的 OpenSSL 3 DLL，存储探针启动时去掉构建机 PATH。macOS 只读挂载 DMG 并复制应用，检查模块没有依赖构建机的非系统动态库。逐项比对已安装的 app.asar 与 out，校验解包的原生模块与向量扩展。保留每次的 `release/verification-*.json`、安装包哈希、运行结果和对应 CI 运行编号。CI 仅归档脱敏 JSON，保留 14 天。

- 0.1a 由 `tests/desktop.test.mjs` 核验空目录、窗口版本、已打包状态和沙箱。0.1b 由 `src/worker/storage/database.ts` 在每次打开核心、全文及向量库时检查加密、外键与 JSON 函数，任一检查失败就拒绝该连接。原生模块以 app.asar.unpacked 形式随包交付。
- 0.1c、0.1d 由 `tests/storage.test.mjs` 在首次写入、退出重开、移走向量库、放回再开四次进程间核对同一摘要及全文、精确查询来源。向量正常时距离为 0，移走时向量结果为空且全文可查。缺少扩展或恢复失败保留验收缺口。安装专项通过后再跑其余回归，记录中的 `regression` 仅在其余测试全部成功后写成 `passed`。
- 回退时先退出程序，Windows 通过测试用户的卸载入口移除本次应用，macOS 移除本次临时副本。保留脱敏证据并回收一次性环境，不触碰原用户资料。

**公开推送前的 Linux 记录。** `Relay-0.8.0-T0-07-evidence.zip` 仅含下列 Linux 对照和静态检查。后续原生 CI 结果见下文。

- `linux-control.json` 和 `regression.json`。Debian 13 x64、Electron 45.8.2、临时 GNOME 密钥环。执行 `npm run dist` 和 `npm run verify:native -- linux-x64 --full`。新 ZIP 的 SHA-256 为 `cb5b54f503c866a3f2cdf9df87f73886f777f91ddc66ebaabfbb6b07c45c23d7`。最终单轮 210/210，未跳过。桌面和存储 6/6，工作台 1/1，其余 203/203。其余回归包括 Node 及本地替身测试。四次均命中同一封合成邮件，向量结果依次为距离 0、0、不可用、0。SQLite 3.54.1、SQLCipher 4.20.0、sqlite-vec 0.1.9。
- 干净目录 `npm ci --prefer-offline --no-audit` 重建原生模块并通过 `npm run typecheck`。首次下载 Electron 失败，按 npm 包中 checksums.json 验证缓存 ZIP 后设置 `electron_config_cache` 重试 `npm run build`，16 个文件与已打包内容一致。单独改变构建内容或保留旧文件时校验均拒绝。Linux 指定三种其他目标也全部拒绝。
- `platforms-static.json`。按目标分别执行 `npm ci --ignore-scripts --os=目标系统 --cpu=架构`，每组 6 个平台依赖版本匹配锁文件。核对 sqlite-vec 的 npm 完整性、二进制架构及依赖。Git 启用自动换行转换的独立检出中，锁文件和 4 份固定样本哈希一致。使用 actionlint 1.7.12 检查工作流通过。以上均不替代原生编译、系统密钥存储或安装验证。

**失败记录和修正。** 同一组用例多次运行，按单轮计数。首轮 Linux 回归 210/210。以下两轮均为 209/210，已按失败留存，不能把两轮结果相加。

- `linux-workspace-failure.json`。1.7b 调整侧栏后等待显示值和保存值一致超过 10 秒，未获得当时的焦点与指针事件，原因未定。为避免其他窗口干扰，`scripts/regression.mjs` 单独执行工作台，再执行其他回归。保留拖动像素、持久化、重启和超时要求，失败时记录焦点和两个宽度值。隔离后原用例通过。
- `linux-memory-failure.json`。3A 在“使用范围已更新”出现后仍读到旧的写作风格开关值，独立桌面复现。原界面写入后先提示成功再异步读回设置。已在 `src/renderer/src/ai.tsx` 清除上一次提示，读回成功后同时更新开关和提示，读回失败显示错误。未放宽 `tests/ai-ui.test.mjs` 的断言。原用例在源码构建和重新打包的程序中分别通过。此项只用模拟模型，不作为真实服务证据。

### GitHub Actions 原生验证

2026-12-23，经用户授权将 328 个项目文件首次推送至公开仓库 [bitwaters/email-ai](https://github.com/bitwaters/email-ai) 的 main 分支。未包含用户数据、凭据、本地安装包和构建缓存。CI 与本机分别留证，CI 的通过结果不单独解除 T0-07。

- [首轮运行 51399831460](https://github.com/bitwaters/email-ai/actions/runs/51399831460) 对应 [aa07d29](https://github.com/bitwaters/email-ai/commit/aa07d29ba911f50ade353286e02d5dc05b80f413)，手动启动 Windows x64、macOS arm64、macOS x64 三项任务。
- P1 验证脚本误判。首轮 arm64 DMG 在空目录安装后，16 个应用文件与构建结果一致。检查动态库时将 `dist/vec0.dylib` 当作外部依赖。按 [Apple otool 说明](https://github.com/apple-oss-distributions/cctools/blob/main/man/otool-classic.1#L72-L79) 和锁定的两个架构的二进制头核实，此行是 LC_ID_DYLIB，实际加载项是 /usr/lib/libSystem.B.dylib。改为独立读取库标识后只跳过匹配的首行，.node 的每一项仍需校验。`node --test tests/native-package.test.mjs` 验证合法标识、标识错配、缺失依赖、重复项和外部 OpenSSL 路径。第二轮 arm64 原生复测通过此检查。
- P1 首轮 Windows x64。NSIS 安装和 16 个构建文件核对成功，桌面用例 3/3，存储 0/3。首次存储探针返回 1，现有记录无法区分加载、打开和写入阶段。新增诊断仅允许固定步骤、错误码和预设文件存在性，不输出路径、原始异常或正文。
- [第二轮运行 51400723909](https://github.com/bitwaters/email-ai/actions/runs/51400723909) 对应 [78dbdc7](https://github.com/bitwaters/email-ai/commit/78dbdc7fd120d355d8e89ad166b3aeaddb430718)。arm64 安装专项 6/6，工作台 1.7b 重启后显示宽度为 224 和 358，符合 1024 像素视口的布局上限。原测试在 1280 像素下保存，重启后直接读取默认窗口。改为在同一尺寸复测实际宽度并直接断言两个保存值，仍要求重启后保留调整结果。
- 首轮 Intel Mac 生成并安装 x64 DMG，16 个应用文件核对成功，同样在库标识检查处停止。
- [第三轮运行 51402747003](https://github.com/bitwaters/email-ai/actions/runs/51402747003) 对应 [d95fa1c](https://github.com/bitwaters/email-ai/commit/d95fa1c4c2f89a2938fb9693e00728b4a1f1d13f)，补充 Windows 脱敏诊断和等视口测试。
- Windows 加载排查。按 [libuv 的 Windows 实现](https://github.com/nodejs/node/blob/v24.24.0/deps/uv/src/win/dl.c#L42)、[微软的 DLL 搜索顺序](https://learn.microsoft.com/windows/win32/dlls/dynamic-link-library-search-order) 和 [Electron 的解包路径](https://github.com/electron/electron/blob/v45.8.2/shell/common/asar/archive.cc#L458-L460)，将 libcrypto 从程序根目录移到解包后的 better_sqlite3.node 旁。核对安装 DLL 哈希且保留清理 PATH 的验证条件。第四轮 Windows 在清理 PATH 后安装专项 6/6，原装载失败消失。
- 第三轮在原布局下三次返回 `open ERR_DLOPEN_FAILED`，仅产生受系统保护的密钥，没有核心库。第二轮 Intel Mac 与第三轮两项 macOS 作业因未分配到运行器而取消，均没有测试结果。
- [第四轮运行 51403335279](https://github.com/bitwaters/email-ai/actions/runs/51403335279) 对应 [32a9295](https://github.com/bitwaters/email-ai/commit/32a9295675a846e361263aa50c48c49cf20b9575)。arm64 安装专项 6/6、工作台 1/1，其余 203/205。P1 测试输入问题。3.7e 和 T2-02 的 C15 分别在移动光标和格式校验时失败，原脚本在 macOS 使用了 Windows 的跳转与全选快捷键。改用平台对应的全选、链接、文首、文末和行尾按键，保留段落内容、局部撤销、字号、链接及表格断言。Linux 安装版复测 `tests/assist-ui.test.mjs`、`tests/parts-ui.test.mjs`、`tests/rich.test.mjs` 共 7/7。
- 第四轮三个目标均通过安装专项 6/6。Intel Mac 的两项编辑器测试与 arm64 失败位置一致。Windows 首次接入后，1.7b 等待“添加邮箱”超时，当次没有记录窗口宽度。Linux 用 1008 像素内容区复现侧栏自动折叠，展开后可见该操作。在 1280 像素下启动通用桌面用例，1.7b 显式使用 1008 像素展开侧栏并添加第二个模拟账号，保留五种尺寸和 740 像素窄窗验收。两个测试组独立执行，任一失败都令作业失败。
- [第五轮运行 51406137006](https://github.com/bitwaters/email-ai/actions/runs/51406137006) 对应 [5bb64e8](https://github.com/bitwaters/email-ai/commit/5bb64e8fc8083c2d2cf018b1d6da847d4cd50996)，复测编辑器快捷键。
- [第六轮运行 51406586583](https://github.com/bitwaters/email-ai/actions/runs/51406586583) 对应 [03aa22c](https://github.com/bitwaters/email-ai/commit/03aa22c1d9c567f4bc0cb230f1ad0fcc843545b1)，补测窄窗接入和宽窗回归。第四至第六轮之间仅修改测试、回归脚本和阶段记录，应用及打包配置相同。
- 第五、第六轮 Intel Mac 均为 212/212，两个编辑器用例通过。两轮 arm64 均因运行器不足取消。第五轮 Windows 仍在旧的“添加邮箱”步骤超时。第六轮 Windows 安装专项 6/6、1.7b 通过，后续回归有 8 项失败，在 45 分钟上限被取消，没有生成完整汇总。
- P1 第六轮 Windows 回归。5 个模拟发件用例均涉及数据库重开，另有两次强退恢复和一次局部采纳失败。原日志没有保留异常详情。Node 24 最小复现确认清理钩子按注册顺序执行，首个抛错会中断后续清理。将测试目录移除延至文件测试进程退出，给重开的库、索引和回环服务器留出关闭顺序。强退用例在 Windows 上只终止自己启动的 Electron 进程树。改用 TAP 逐例输出错误，保留 45 分钟作业上限及原场景断言。Linux 发件、检索、备份和重放复测 20/20。
- [第七轮运行 51416212019](https://github.com/bitwaters/email-ai/actions/runs/51416212019) 对应 [d7bae04](https://github.com/bitwaters/email-ai/commit/d7bae041ed385f2672a9800342698b9ba5efff0f)。用保留计时器的最小用例核实，Node 的单项超时不覆盖断言完成后进程未退出的情况。后续改用 `scripts/test-deadline.mjs`，在每个回归测试文件内设置不阻止退出的 12 分钟计时器。短时对照中故障文件以非零状态退出，下一文件继续通过，整组失败。发件故障、重放和数据保护复测 18/18。
- P1 局部建议抢焦点。第七轮 Linux 安装回归 211/212，3.7e 在输入时出现空段落和遗漏追加文字。在原安装版增加焦点断言后复现，选区翻译结果返回时焦点落到建议框。修改 `src/renderer/src/assist.tsx`，仅当原稿仍有输入焦点且收到局部建议时，保持光标和滚动位置。原程序的焦点断言失败，新打包程序通过同一断言、采纳和单次撤销。原文未引用段落的修改均保留。
- P1 选区与保存版本不一致。仅修复焦点后，Linux 在草稿保存期间前插文字，3.7e 仍有一次只翻译了部分原句。新增同一浏览器任务内发起翻译并前插“复核说明”的确定性用例，旧版候选误含前缀且截掉句尾。原实现仅在保存完成后跟踪选区。现从发起保存时就跟踪编辑、权限和术语变化，按最新保存的版本与对应范围请求建议。全文编辑或原选区改变时仍使旧请求失效。没有调整模型延迟或改写预期译文。
- P1 首次接入后立即缩窗时，Linux 1.7b 等待侧栏折叠超时。窗口可能在首次渲染与媒体查询注册之间跨过 1024 像素。注册后立即读取一次实际宽度。测试先核对宽窗展开，再核对缩窗折叠和通过侧栏添加第二个模拟邮箱。源码构建执行 `node --test --test-concurrency=1 --test-name-pattern='3.7e|1.7b' tests/assist-ui.test.mjs tests/workspace.test.mjs`，三项通过。
- 第七轮 Intel Mac 212/212。Windows 205/212，5 个发件故障用例全部恢复通过，测试进程正常退出。剩余失败为 4 次强退后列表未出现、2 次接入或同步等待超时、1 次选区编辑缺失原文。保留全部强退、草稿、附件、防重投断言。选区测试现在先验证光标已折叠在首段开头，再按回车。
- Windows 首启强退涉及资料可用性风险。核对 [Electron #55978](https://github.com/electron/electron/issues/55978) 和 [45.8.2 启动实现](https://github.com/electron/electron/blob/v45.8.2/shell/browser/electron_browser_main_parts.cc#L794-L798)。系统密钥保护可用时，Chromium 仍可能尚未保存新用户的 Local State。首次创建用户库和启用整库恢复副本前，等待本应用的系统封装密钥记录就绪。等待上限 18 秒，异常拒绝继续，不清库、不生成替代密钥、不输出密钥。安装测试单独等候首次打开资料，原界面操作超时和强退时点不变。缺失、损坏、延迟写入和已就绪的合成状态均已覆盖。
- 第五至第七轮 macos-15 均因托管 arm64 运行器容量不足被取消，未执行安装。按 [GitHub 标准运行器清单](https://github.com/actions/runner-images#available-images) 改用 macos-26 验证原生 arm64，保留 macos-15-intel 和 windows-2025。每次仍校验进程架构、原生模块和安装结果。
- [第八轮运行 51419773690](https://github.com/bitwaters/email-ai/actions/runs/51419773690) 对应 [340489c](https://github.com/bitwaters/email-ai/commit/340489c7d504f49ac8e8e86a4f0cd37b39115640)，复测首次开启、强退恢复、窄窗、选区编辑、采纳及撤销。
- 第八轮三个目标安装专项均为 6/6。Intel Mac 214/214，Apple Silicon 213/214，Windows 212/214。Windows 的草稿、建议、附件、倒计时四次强退后均恢复，另两次接入等待也通过。新增保存期间编辑的 3.7e 用例在三台机器都通过。
- P1 剩余回归。Windows 主动拒绝解锁的测试被启动助手提前拦下。仅在明确传入拒绝开关时由用例自行检查可见提示和 LOCKED 返回码。原 3.7e 用例在 Apple Silicon 等待首段光标超时，Windows 按回车后缺少原文。改为直接定位首段文字开头，确认选区已折叠，用键盘输入前文、核对原句未被覆盖后再按回车分段。仍须检查生成期间的两处手改、原句完整性、焦点、采用和撤销。Linux 安装程序复测两条 3.7e 和首次接入 3/3。
- [第九轮运行 51424234642](https://github.com/bitwaters/email-ai/actions/runs/51424234642) 对应 [fa2739a](https://github.com/bitwaters/email-ai/commit/fa2739a11d9cba68773d28a1b2fb592e1f4312b8)。与第八轮相比只改动测试及阶段记录。Linux 使用同一份 ZIP 重新安装，214/214，`linuxControl` 保存本轮结果。
- 第九轮 Windows x64、Apple Silicon 均为 214/214。四条强退恢复、首次接入与拒绝解锁、两条 3.7e 均通过。Intel Mac 首次未分配到托管运行器，单独重跑该任务。重跑保留的另外两个平台结果按第一次运行的作业编号记录，各计一次。
- [Intel Mac 第二次调度](https://github.com/bitwaters/email-ai/actions/runs/51424234642/attempts/2) 在相同提交上通过 214/214。三份归档的安装包 SHA-256 前 12 位分别为 Windows x64 `85bd8008baa7`、macOS arm64 `ae014c6b5e4c`、macOS x64 `aacd31cbe9d8`。完整摘要见各作业 `installer.sha256`。这是安装验证，不包括升级、试用、签名、公证或对外发行。

## 交接

第 08 章完成 T0-01 至 T0-06、T0-08 至 T0-11。第 07 章确认 0.2、0.3a 和 0.4。G0 未通过。下一项仍为 T0-07，0.1a–d 保持未勾选。当前工作区运行 Linux，用户确认暂时没有 Windows x64、Apple Silicon 和 Intel Mac 独立测试环境。原生 CI 和本机验证完成后再推进 T0-12、T0-13，分别补 0.3b、0.3c。Gmail 为常用邮箱，163 为第二服务。试投须另行确认自有测试账号、收件地址和发送许可。没有真实登录、试投、发布正式安装包或改动真实用户数据。
