# AGENTS.md

This file provides guidance to AI coding agents (Codex / Antigravity / Cursor) when working with code in this repository.

**WordPaper**（原「每日壁纸」，当前版本 **`v2.7.15`**）是一款面向电脑桌面的多用户学习壁纸与桌宠伴侣系统：集「单词 / 小说 / 播客」三频道学习、艾宾浩斯 SRS 记忆复习、macOS 实时动态桌面壁纸、派大星桌面小词灵、原生 Magpie / OpenAI 兼容 AI 模型接入以及多设备时间轴云同步于一体。

- **前端零构建**：纯经典浏览器脚本（IIFE 全局对象，无打包器、无 ESM）+ Canvas 渲染 + 2 套官方主题（`Liquid` 浅色 / `暗夜` 墨璃）。
- **后端与存储**：Node.js `>=22.23.2 <23 || >=24 <25`（内置 `node:sqlite`）；唯一第三方 npm 运行依赖为 `pg`（供云端 PostgreSQL 部署模式使用）；服务端数据库为权威真源，`localStorage` 仅作按用户分区的缓存。

---

## 1. 目录与核心模块地图

| 路径 | 职责 |
| :--- | :--- |
| `server.js` | 同源 Web 服务、账号认证/OAuth、状态持久化 API、gzip/ETag 缓存、`/desktop-live-events` 与 companion 反向代理 |
| `companion.js` + `lib/companion/*` | macOS 本机桌面伴侣（`127.0.0.1:8771`）：路由/生命周期总控 + `lib/companion/`（`jxa-{pet,desktop,windows,templates}.js`、`svg-render.js`、`security-http.js`） |
| `index.html` / `login.html` / `connect.html` / `pet-chat.html` / `pet-sentence.html` / `desktop-live-wallpaper.html` | 根目录 HTML 入口（`desktop-live-wallpaper.html` 样式/脚本外置于 `css/desktop-live-wallpaper.css` 与 `js/desktop-live-wallpaper.js`）；另有 `assets/pet-voices.html`（macOS 菜单栏控制面板） |
| `js/` | 25 个前端经典脚本；`index.html` 固定加载顺序：`guest` → `srs-policy` → `learning-activity` → `state-merge` → `store` → `words` → `importer` → `ocr` → `reminders` → `review` → `render` → `engine` → `patrick-shortcuts` → `pet-shortcut-settings` → `model-settings` → `speech-settings` → `local-google` → `media-channels` → `pet-studio` → `app` → `support`（SheetJS 走可选 CDN `defer`） |
| `css/` | 8 份主样式表按固定顺序加载：`styles` → `ui-themes` → `motion` → `liquid-glass` → `library` → `workspace` → `account-glass` → `liquid-icons`；另含 `auth.css`、`pet-voices.css`、`local-google-return.css` |
| `lib/` | 后端核心：`storage.js` / `postgres-storage.js` / `upstream.js` / `updater.js` / `ai-model.js` / `model-routes.js` / `speech*.js` / `device-auth.js` / `local-google-*.js` / `pet-studio.js` / `patrick-*.js` / `mini-*.js` / `wechat-mini.js` / `word-examples.js` |
| `lib/media/` | 三频道后端：`novel-store.js`、`podcast-store.js`、`media-routes.js`、`translator.js`、`vocab-matcher.js`、`shazam-aligner.js` |
| `assets/` | `icon.icns` / `icon-1024.png` / `favicon-{16,32,64,128}.png`、`assets/icons/`（35 枚 Liquid Glass PNG）、`assets/patrick/`（6×4 精灵图）、`assets/pet-voices.html`、`dmg-background.png` |
| `data/` | 12 套内置词库 JSON（2 日语 JLPT + 8 英语分级 + 法语/西语高频词）及 `examples_*.json` 例句库 |
| `scripts/` | 原生壳 `native_app.m`、启动器 `macos-launcher.sh`、Swift 辅助 `shazam-align.swift` / `media-pause.swift`、打包器 `package_app.py` / `dev_deploy_local.sh`、词库与素材构建脚本、全部自动化测试 |
| `.github/workflows/` | `ci.yml`（Node 22/24 + PostgreSQL 17 + Docker + Playwright）与 `release-macos.yml`（`macos-15` 全量门禁 + Universal DMG 签名发版） |

---

## 2. 常用命令与验证矩阵

```bash
# 开发运行与本机无损热部署
npm start                               # 启动本地开发服务 http://localhost:8770（端口占用直接 fail-fast，不漂移 origin）
./scripts/dev_deploy_local.sh           # 本机 Mac App 无损热更至 ~/Library/Application Support/WordPaper/payload（冻结 CDHash，保留 TCC 权限）
bash scripts/install_macos_service.sh   # 可选：注册 launchd 常驻服务 com.wordpaper.server

# 核心自动化测试（macOS 跑 Playwright 需确保 python3 指向已安装 playwright 的解释器）
npm test                                # 38 套核心单测 + 静态资产 + 记忆本滚动 + 更新器/账号/同步/性能合并回归
node scripts/test_media_channels.js     # 小说/播客解析、逐词卡拉 OK、词书过滤、按词找页/标注笔记、Shazam DAI 跳过与实时壁纸集成
node scripts/test_pet_studio.js         # 桌宠工坊自定义精灵包与动作组合
node scripts/test_patrick_reminders.js  # 桌宠提醒调度与持久化
npm run test:models                     # 模型接口 API + 原生 Magpie + Playwright UI 回归
npm run test:motion                     # 主题 220ms 溶解零滞后 + 16:10 实时壁纸外圈/画布原子同步（Chromium + WebKit）
npm run test:shortcuts                  # 26 项全局快捷键（含小说翻页/翻译）原生 AppKit + 浏览器回归
npm run test:mac                        # 隔离临时 App：启动器自愈/原生窗口生命周期/真实 DMG 挂载安装与 Mode A/B 升级
python3 scripts/e2e.py                  # 全链路 E2E（78 项断言，临时空闲端口/隔离 DB，断言 0 pageerror / console.error）
python3 scripts/render_v3.py            # 真渲染 PNG 像素级断言（字体/色值/背景照片/拖拽锚点/墨璃）

# 词库与素材重建（仅改源数据时使用）
python3 scripts/build_wordlibs.py       # 从 /tmp/ecdict.csv 重建英语分级库
python3 scripts/build_romance_libs.py   # 重建法语/西语库（优先改脚本内 FR_OVERRIDES / ES_OVERRIDES，勿手改 JSON）
python3 scripts/build_examples.py       # 用 macOS DCSCopyTextDefinition 重建 data/examples_*.json
python3 scripts/build_patrick_sheet.py  # 重切 assets/patrick/ 6×4 精灵表（FRAME_MAP 必须与 companion.js PATRICK_FRAME 同步）
```

> **CI / 专项脚本速查**：`npm run test:guest`、`npm run test:browser`、`npm run test:account-browser`、`npm run test:desktop-browser`、`npm run test:review-policy`、`npm run test:learning`、`npm run test:speech`、`npm run test:quiz`、`npm run test:patrick-idle`、`bash scripts/test_cloud_container.sh`；PostgreSQL 迁移测试需设 `WORDPAPER_TEST_DATABASE_URL` 跑 `test_postgres_{backend,migration}.js` 与 `test_mini_wake_sql.js`。

---

## 3. 最高优先级工程红线（改前必读）

1. **TCC「完全磁盘访问权限」与 `CDHash` 冻结红线**：
   - `scripts/macos-launcher.sh` 在检测到 `semver(~/Library/Application Support/WordPaper/payload/VERSION) >= semver(bundle/VERSION)` 时从包外 `payload/` 加载全套服务与 `bin/{shazam-align,media-pause}`。
   - **本机开发严禁直接修改 `/Applications/WordPaper.app` 包内文件或对其重跑 `codesign`**——任何包内改动都会改变 ad-hoc `CDHash`，导致 macOS 立即吊销 TCC 授权；统一走 `./scripts/dev_deploy_local.sh`。
   - 所有测试设置非默认 `WORDPAPER_DATA_DIR` 时，`launcher.sh` 与 `lib/updater.js` 会自动把 `payload` 隔离至 `$WORDPAPER_DATA_DIR/payload`，严禁污染宿主机真实目录。
2. **伴侣派生与 TCC 责任进程红线**：
   - 重启 `companion.js` 必须通过 `server.js` 的 `/companion/start`（或 launchd 注入 `WORDPAPER_COMPANION_AUTOSTART=1` 自动派生 + 60s 看门狗）；**严禁在临时终端裸跑 `node companion.js` 或给 companion 单独建 LaunchAgent**，否则责任进程变更会触发 TCC 弹窗并阻塞 System Events AppleEvent 队列（`-1712` 超时）。
   - 自启派生带 `WORDPAPER_COMPANION_SILENT=1` 跳过 `open` 浏览器；整机开关在 `companion-config.json` 的 `"autoStart": false`（热读无需重启）。
3. **无构建经典脚本顺序 & 静态缓存版本号**：
   - 严禁将 `js/*.js` 改为 ESM 或随意调换 `index.html` 中 `<script>` 加载顺序。
   - 修改任意 `js/*.js`、`css/*.css` 或 `assets/favicon-*.png` 后，**必须递增 `index.html`（及对应页面）中的 `?v=` 缓存串**，确保内嵌 `WKWebView` 立即刷新。
4. **新增根目录 HTML 与伴侣路由白名单**：
   - 新增根目录 `.html` 页面必须同步登记到 `server.js`、`companion.js`、`scripts/package_app.py`（`PAYLOAD_FILES`）、`lib/updater.js`（`PAYLOAD_FILES`）、`scripts/dev_deploy_local.sh`、`scripts/package_companion.py` 与 `.dockerignore`。
   - **`companion.js`（`:8771`）无 `/assets/*` 静态路由**：凡由 companion 直接托管的页面（如 `assets/pet-voices.html`），图片必须内联 `data:image/png;base64,...` 防止破图。
5. **`/desktop-live-events` SSE 代理铁律**：
   - `server.js` 的 `proxyToCompanion` 绝不可对 `/desktop-live-events` 启用 `gracefulWhenStopped`（返回 `200 application/json` 会让浏览器 `EventSource` 永久关闭不再重连；伴侣未就绪必须返回 `503`）。首包需写 `2KB` 注释填充 + `TCP_NODELAY` + `setTimeout(0)`，防 WebKit 小包缓冲与 Node 5 分钟默认 `requestTimeout` 断流。
6. **SIGTERM 关停必须走 `hardExit`（ADR 0003）**：
   - 禁止改回裸 `process.exit`（`getaddrinfo` 在受限网络下可永久挂死 libuv 线程池导致 launchd 杀不掉）；`hardExit` 等待最多 3s 后自发 `SIGKILL`。
7. **服务安全边界与零密钥红线**：
   - `server.js` 静态访问仅开放白名单（根 HTML + `css/js/data/assets` 扩展名白名单，拦截 `.icns`/`.json`/目录穿越），源码、`.git`、数据库与伴侣状态绝不暴露。
   - `public` 模式只开放单端口并禁用本机 companion/8771 探测与派生；端口占用必须 fail-fast。
   - 第三方 OAuth 走系统浏览器 + `lib/device-auth.js` 一次性设备码/verifier，严禁把密钥打进 App、写入 URL 或带入导出文件。

---

## 4. 前端渲染、主题动效与 Liquid Glass 图标体系

- **唯一渲染管线（`js/app.js` / `js/engine.js` / `js/render.js`）**：
  - `app.js` 的 `refresh(manual)` 为唯一渲染入口，任何设置变更统一走 `commit()` → `saveSettings()` + `refresh()`。
  - `words.js` 的 `pickForDate(list, count, dateStr, order)` 基于日期 FNV 哈希 + mulberry32 PRNG，保证「同日同结果」；`engine.js` 按 `rotateMinutes` 切时间桶稳定轮换。
  - 仅保留单词组（`group`）版式，无日期/时钟；只用本地系统字体栈（`hei/song/kai/yuan/heiti`），**禁止引入网络字体**；背景上传自定义照片时解码后的 `Image` 仅运行时注入 `settings.bgImage`（持久化仅存 dataURL）。
  - 可视化拖拽（`bindDrag`/`hitTestBlock`）以 rAF 合帧写回相对分数偏移 `offWords/offReminders` 或 `custom.pos[key]`，换尺寸不漂移；模块排序（`MODULE_DEFAULTS`）与隐藏（`hiddenModules` / `#module-tray`）采用 `position:fixed` 浮动拖拽 + FLIP 占位防 reflow。
- **主题丝滑切换与实时壁纸原子同步（`v2.7.3–v2.7.4`）**：
  - 仅保留 `Liquid`（浅色）与 `暗夜`（墨璃）两套主题；`css/motion.css` 通过 `html.theme-snapshot` 屏蔽整棵 DOM 树及伪元素过渡（仅豁免 `#ui-theme-picker` 胶囊），消除截帧滞后与跳色。
  - `switchUITheme` 在 `transition.ready` 瞬间立即推送实时桌面壁纸（携带 `X-WordPaper-Theme` 帧级主题头，经 `server.js` 双向透传），`desktop-live-wallpaper.html` 双缓冲 `#canvas-frame-a/#canvas-frame-b` 将 100vw×100vh 外圈渐变与 16:9 画布合入同一 GPU 合成层交叉淡入，消除 16:10 屏幕外圈滞后；写盘 `saveSettings()` 与 4K `pet-sync.php` 延后至 `transition.finished` 后执行；派大星通过 `cmd: 'skin'` 原地热切换皮肤不杀进程。
  - **浅色珍珠对比度保护（`v2.7.13`）**：`render.js` 内 `ink()/subInk()` 自动拦截浅色非照片底下的过亮 `inkOverride`，珍珠主题液态词卡带柔和深蓝灰描边防白底白字。
- **Apple Liquid Glass 图标体系与零 Emoji 纪律（`v2.7.13`）**：
  - 主品牌图标（`assets/icon.icns` / `icon-1024.png` / `favicon-*.png`）与 35 枚 3D 液态玻璃功能/词书徽章（`assets/icons/book-*.png`、`feat-*.png`）由 `css/liquid-icons.css` 统一规范尺寸与投影；顶部品牌 `.logo.brand-art` 固定 `38×38px` 零遮挡。
  - 工具栏、弹窗关闭、布局整理（`#u-layout`）、支持心形（`#u-heart`）、菜单栏 7 项（`assets/pet-voices.html`）与聊天抽屉（`pet-chat.html`）均使用 `24×24` 双色半透明填充 SVG（`#u-*` 与兼容别名 `#i-*`）；**`.ic.duotone` 必须保留默认 `width: 15px; height: 15px`**，防止非按钮容器回退成 `300×150px`。
  - **零系统 Emoji 纪律**：新增按钮、标签、弹窗标题、壁纸文字与 JS 动态状态提示严禁使用系统 Emoji；修改按钮状态时（如 `js/support.js`、`js/media-channels.js`、`js/app.js`）必须用 `innerHTML` 保留 `<svg class="ic duotone">` 或 `<img class="wp-ic">`，切忌用 `textContent` 覆盖掉图标。

---

## 5. 数据持久化、多端时间轴合并与账号体系

- **15 个受管状态命名空间（`STATE_KEYS`）**：
  `settings`、`uiTheme`、`customWords`、`knownWords`、`reminders`、`engine`、`review`、`seeded`、`moduleLayout`、`hiddenModules`、`petMemoryCursor`、`petSyncCursor`、`dragHint`、`dailyPlan`、`learningActivity`。
  - 修改/新增命名空间必须同步更新前端 `js/store.js`、`js/state-merge.js` 与后端 `lib/storage.js` / `lib/postgres-storage.js` 白名单，并补 A/B 隔离测试。
- **性能优化与多端无冲突合并（`v2.7.6`）**：
  - 服务端启用 HTTP gzip、ETag 与 `?keys=` 增量拉取 + SQLite WAL 性能调优；`js/state-merge.js` 对全部 15 个命名空间执行按时间戳的细粒度合并（`review` / `learningActivity` / `dailyPlan` / `customWords` / `knownWords` / `reminders` 等互不覆盖），并将 `petMemoryCursor` / `petSyncCursor` 隔离为纯设备本地状态，彻底消除多设备同时登录时的冲突覆盖风暴（由 `scripts/test_perf_and_merge.js` 锁定）。
- **主账号镜像（卫星模式 `lib/upstream.js`）与多端登录**：
  - 卫星 Mac 持有上游会话与本机影子账号（`mirror$…` 不可本地登录），`upstream.pushState` 在 SQLite 同一事务落盘并串行补推离线队列，companion `writeReviewState` 同步入队；`/api/pair`、`/api/unpair`、`/api/auth/resume` 仅限 local 模式 + 回环 + Origin + 限流。
  - 上游 URL：公网仅允许 `https`；私网（LAN / Tailscale `100.64.0.0/10` / `.local` / `.ts.net` / 回环）允许 `http`。
  - **测试坑**：`test_server.js` / `test_oauth.js` 对 `/api/auth/providers` 做 `deepEqual`，增删字段必须同步更新断言；`test:account-browser` / `test:desktop-browser` 为模拟平台测试。
- **艾宾浩斯 SRS 记忆本（`js/review.js` / `js/srs-policy.js`）**：
  - 8 档间隔 `[20, 60, 540, 1440, 2880, 4320, 8640, 17280]` 分钟；仅桌面小词灵点词建立首轮记录，记忆本按 `remembered | fuzzy | forgot` 三档推进（`<1ms` 乐观点击 + 48 卡分片渲染防卡顿）；支持 `custom` 词库独立分桶。
  - 导入导出：`GET /api/export/progress?format=csv|json` 仅导 `review`（CSV 带 BOM，验 BOM 须读 `arrayBuffer`）；`POST /api/import/progress` 支持 `dryRun`（`dryRun` 必须照常计算合并统计）。

---

## 6. 三频道内容学习、原生 Magpie 与实时动态桌面壁纸

- **前端多频道与弹窗/样式架构（`js/media-{core,novel,podcast,channels}.js` / `js/modal-manager.js` / `css/*.css`）**：零构建经典 IIFE 顺序加载（严禁 ESM）；全站 13 处弹窗由 `window.ModalManager` 统一纳管；8 份主样式表统一遵循 `@layer base, theme, layout, components, icons, overrides;` 与 `--z-*` 语义层级（严禁滥用 `!important`，上限受 `test_modal_manager.js` / `e2e.py` 守卫）。
- **小说频道（`lib/media/novel-store.js` / `js/media-novel.js` / `js/render.js`）**：
  - 支持 Apple Books 扫描及本地 EPUB/TXT 导入；内置 1:1「词书实时捕捉」自定义（显示/隐藏、右侧/左侧/底部位置、正在记忆/未背过/已记住 3 态 SRS 过滤、过滤初中基础词）。
  - **按词找页 & 四色标注笔记（`v2.7.9`）**：`findWordPages()` 自动展开英语词形变化并同步检索中英双语全文；支持 `amber/blue/green/pink` 4 色页内与壁纸高亮标注、CRUD（`/api/media/novels/:id/notes`，带 CSRF 校验）及 Markdown 导出。
  - **双语排布与零截断自适应（`v2.7.7 / v2.7.10`）**：全 6 端支持 `original-top` ⇄ `target-top` 双语上下顺序互换；透明实时 AI 翻译进度/模型/计时/重试；`desktop-live-wallpaper.html` 的 `fitNovelCard()` 采用 8 步二分搜索自适应缩放、`js/render.js` 走单路径 `layoutBlocks()`，杜绝长双语页底部译文裁切。
  - **桌面直接翻页与派大星捧书形态（`v2.7.7–v2.7.8`）**：`companion.js` 经 `/pet-novel-page.php` 直调 `novel-store.turnPage`（配 `mtimeMs` 缓存 + `remoteContentVer`）实现无浏览器延迟翻页；小说激活时派大星切为像素捧书静态阅读形态（`drawNovelPatrickScene`，零乱跑），支持 26 项全局快捷键（含 `novelPrev` / `novelNext` / `novelTranslate`）。
- **播客频道（`lib/media/podcast-store.js` / `shazam-aligner.js` / `scripts/{media-pause,shazam-align}.swift`）**：
  - 只读读取 Apple Podcasts `MTLibrary.sqlite`（兼容 WAL），跨桶匹配 `.ttml` 并支持 RSS `<podcast:transcript>` 兜底与 `podcasts://` 深链。
  - **丝滑接管（`v2.7.2`）**：双架构 `bin/media-pause` 仅用公开框架 `CoreAudio` + `IOKit` + `NSRunningApplication` 毫秒级检测 `com.apple.podcasts` 音频流，优雅收起并退出 `Podcasts.app`（彻底弃用 macOS 15.4+/26/27 失效的私有 `MRMediaRemoteSendCommand`），回读刷入 WAL 的精确 `ZPLAYHEAD` 续播；支持 `#chk-podcast-auto-takeover` 与 `#chk-podcast-auto-pretranslate`。
  - **逐词卡拉 OK & 动态广告无缝跳过（`v2.7.5`）**：基于 TTML 词级时间戳做词边界事件驱动高亮；常驻轻量 `bin/shazam-align`（`ShazamKit`，`±0.02s`）结合 302 CDN 钉选实现动态插播广告自动识别与一键无缝跳回正片（`btn-podcast-skip-ad` / `chk-podcast-auto-skip-ad`）。
  - 播客播放时派大星切为坐姿像素耳机形态（`drawPodcastPatrickScene`，Slot `17`）并挂起抽查（`quizBusyReason() === 'podcast-listening'`）；播客侧栏 3 项开关使用独立圆角堆叠组 `.podcast-toggles-row` + `.podcast-rate-row` 防止窄栏挤压。
- **原生 Magpie 模型接口（`lib/ai-model.js` / `lib/model-routes.js` / `js/model-settings.js`）**：
  - 原生 `protocol: 'magpie'`：自动探测 `~/.config/magpie/settings.json`、`caller-keys.json`、`127.0.0.1:3425` 与 `companion/magpie.json`；裸地址自动补 `/v1`；`POST /api/account/model/models` 拉取模型并置顶 `auto/*`；脱敏透传 Magpie 错误；`mirroring` 主账号下私网/Magpie 自动保存为设备级覆盖（`scope: 'device'`），不往云端转发私网地址。
- **实时动态桌面壁纸（`desktop-live-wallpaper.html`）**：
  - 底层单 `WKWebView`（`kCGDesktopIconWindowLevel - 1`）统一承载单词 / 小说 / 播客三频道，5K 屏内存 ~210 MB、闲置 0% CPU；禁用高开销 SVG 折射滤镜与多层全屏合成。

---

## 7. 桌面伴侣（`companion.js`）与 JXA 必避深坑

- **双形态与语音**：`CFG.petMode` 支持 `card`（SVG → `sips` → PNG 透明可拉伸词卡）与 `patrick`（6×4 精灵图状态机 + 桌宠工坊 `lib/pet-studio.js` 自定义形象/动作）。本地 TTS（`say` / Edge TTS / AI TTS）经 `ttsPrewarm` 缓存于 `RUNTIME_ROOT/tts-cache/`，**必须经过 `displayedSpeechTexts()` 屏幕可见守卫**（防幽灵单词朗读）且抽查期间只放行当前考词。
- **抽查与浮窗**：出题优先级为「到期复习（抢占）→ 桌面新词 → 其它到期词」；**`srsDueWords` 的 `stage/due` 在 `item` 上而非 `item.word`**（透传需 `Object.assign({}, item.word, {stage, due})`）。`pet-chat.html` 与 `pet-sentence.html`（含造句错题集 `state.sentenceNotes`）均走 WKWebView JXA 浮窗（原生 `NSTextField` 在 launchd 下无法输入中文，已证伪）。
- **macOS / JXA 避坑全清单（改动 `companion.js` 必查）**：
  1. `ObjC.registerSubclass` 返回值不可用，必须 `$类名.alloc`；JXA 无 `setTimeout`（用 tick 时间戳），无 `setFrame`（用 `setFrameDisplay`）；窗口必须 `orderFrontRegardless` 才上屏。
  2. **绝不在绘制期改窗口**：所有子窗（含悬停状态气泡 `bubbleWin`）须启动时预创建，避免 `drawRect:` 内创建/显隐触发 AppKit `SIGTRAP`；气泡必须独立于 190×206 的派大星主窗绘制否则被裁切。
  3. **防 `objc_retain` 重入 SIGSEGV**：单窗口内合并为单 `NSTimer` 且开头判 `if (!win.isVisible) return;`；动效一律用 `win.animator.xxx` 交给 ObjC 插值；`$.getppid()` 启动缓存一次；唤醒瞬间 `NSScreen.mainScreen` 可能为 `nil` 须判空兜底，伴侣侧对连续异常退出做指数退避。
  4. **输入法切换**：`TISGetInputSourceProperty` 返回 `CFTypeRef`，必须经 `ObjC.castRefToObject()` 后才能 `unwrap` / `TISSelectInputSource`；造句窗先 spawn 窗口再并行切英文输入法。
  5. **临时文件与生命周期**：所有 `/tmp` 渲染产物必须带 `process.pid` 防并发覆盖；所有派生子窗必须在 `stopPetAll()` 统一销毁防幽灵窗；关闭窗口勿无条件写阻塞时间戳。
  6. **macOS 26 `NSGlassEffectView` 吞点击**：自定义交互视图（`DWPodSubView`、`DWNovelDockView`）必须作为兄弟视图 `addSubview` 叠在 `NSGlassEffectView` **上方**，宿主窗用 `DWPatrickWindow`（`NSPanel` + `NSWindowStyleMaskNonactivatingPanel`）。
  7. **Apple Silicon `NSTextAlignment` 枚举错位**：ARM64 运行时 ABI（`Center=1, Right=2`）与静态 bridgesupport（`Center=2, Right=1`）相反；JXA 自绘文字一律用 `ns.sizeWithAttributes(attrs)` 测宽后调 `ns.drawAtPointWithAttributes(pt, attrs)`（注意无 `drawAtPoint:` 单参桥，无 `NSMutableAttributedString.alloc.initWithString`）。

---

## 8. 改功能时的多文件触点速查

| 变更目标 | 必须同步修改的触点 |
| :--- | :--- |
| 新增壁纸配色 | `js/app.js` `THEMES`（`renderThemeSwatches` 自动生成色卡） |
| 新增壁纸尺寸 | `js/app.js` `SIZES`（`fillSizeSelect` 自动填充） |
| 新增字体风格 | `js/render.js` `FONT_STACKS` + `index.html` `#sel-fontstyle` `<option>` |
| 新增内置词库 | `scripts/build_wordlibs.py`（或 `build_romance_libs.py`）→ `data/words_<id>.json` + `js/app.js` `LIBRARIES` + `assets/icons/book-<icon>.png` + 更新 `e2e.py` 卡片数断言 |
| 新增 UI / 功能图标 | 24×24 矢量加入 `index.html` SVG sprite（`<symbol id="u-…">`）配 `.ic.duotone`；3D 液态玻璃图标放 `assets/icons/<name>.png` 配 `.wp-ic`；若菜单栏使用须同步 `assets/pet-voices.html` |
| 修改提醒呈现 | `js/render.js` `drawReminders` 与 `remindersHeight` 必须同步修改（防吸底错位） |
| 修改前端脚本/样式 | 同步递增 `index.html`（及对应子页）中的 `?v=` 查询参数 |

---

## 9. 版本、Bundle 代码签名、双模式更新与 CI/CD 契约

- **版本与清单单一真源**：仓库根 `VERSION` 为唯一构建版本源，通过 `python3 scripts/bump_version.py --check` 强校验 `VERSION` / `package.json` / `package-lock.json` / `README.md` / `AGENTS.md` / `CLAUDE.md` 一致性（升级用 `python3 scripts/bump_version.py <X.Y.Z> [--bump-assets <stamp>]`）；发布与静态路由载荷清单统一收口至 `lib/payload-manifest.json`（供 `lib/updater.js`、`server.js`、`companion.js`、`scripts/package_app.py`、`scripts/package_companion.py`、`scripts/dev_deploy_local.sh` 共享）；正式 Release 标签严格匹配 `/^companion-v(\d+\.\d+\.\d+)$/`（如 `companion-v2.7.13`），且 `draft: false, prerelease: false`。
- **Bundle 级代码签名（`scripts/package_app.py`）**：全部 `Resources/`（含官方 SHA-256 校验的 `bin/node-*`）就位后，先单独签名 `MacOS/launcher.sh` 与 Universal `Resources/bin/{shazam-align,media-pause}`（Swift 辅助编译缓存键基于源码 SHA-256），记录 `nativePreSignSha256` 至 `RELEASE_SHA256.json`，再对 `WordPaper.app` 执行**非 `--deep`** 的 Bundle 级签名（`--sign - --identifier cc.cd.wordpaper.companion` 或 `WORDPAPER_CODESIGN_IDENTITY`，**严禁 `--deep`** 以免破坏 Node 官方签名与 V8 JIT 权限），并生成包外 `.wordpaper-bundle-sha256.json`。
- **双模式应用内自更新（`lib/updater.js`）**：
  - **Mode A（包外 `payload/` 无损热更）**：当前 `.app` 签名合法且 `nativePreSignSha256` / `launcher.sh` / `Info.plist`（除版本号外）未变时自动触发，100% 冻结 `.app` `CDHash` 与 macOS TCC「完全磁盘访问权限」。
  - **Mode B（完整 Bundle 更新）**：底层原生壳变更或旧包未签名时触发，采用 `ditto` 保留 `com.apple.cs.*` xattr 签名并执行 `codesign --verify --strict` 校验（中途失败无损回滚）。
  - `macos-launcher.sh` 启动时具备对存量未签名 `.app` 的一次性 ad-hoc Bundle 签名自愈能力。
- **CI/CD 自动化（`.github/workflows/`）**：
  - `ci.yml`：Push/PR 跑全量语法检查、Node 22/24 `npm test`、三频道/桌宠/微信/Playwright 浏览器回归、PostgreSQL 17 迁移测试及 Docker 镜像构建验证。
  - `release-macos.yml`：推送 `companion-v*` 标签触发，在 `macos-15` 校验版本契约、跑全量门禁、拉取/缓存双架构 `speech-dist` 与 `node-dist`、执行 `package_app.py` 生成 `WordPaper-macOS-{AppleSilicon,Intel,Slim}.dmg` + `SHA256SUMS.txt`，经 `lipo -archs`、`codesign --verify --strict`、`WORDPAPER_SELFTEST=1`、真机 DMG 挂载及 `test_package_update.py` 验收后自动发布至正式 GitHub Release。
