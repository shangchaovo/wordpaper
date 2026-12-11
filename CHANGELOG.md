# 更新日志

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 与语义化版本。
`VERSION` 文件是唯一版本源。

## [2.7.15] - 2026-12-10

### 第 4 波结构升级：巨石解耦、统一弹窗管理、外置桌面壁纸与 CSS Cascade Layers

- **后端桌面伴侣巨石拆分（`companion.js` → `lib/companion/*`）**：
  - `companion.js` 由 **10,627 行压减至 5,711 行（-46.3%）**，拆分出 6 个独立模块：`lib/companion/jxa-pet.js`、`jxa-desktop.js`、`jxa-windows.js`、`jxa-templates.js`、`svg-render.js` 与 `security-http.js`（全部位于 `lib/`，原生兼容老版本 Mode A 自动热更）。
  - 新增 `scripts/test_companion_jxa.js`（纳入 `npm test`），以 `vm.Script` + `new Function` 对全部 14 处 JXA 模板产出做真实语法校验；修复 `scripts/test_companion_learning.js` 413 校验在 Linux Node 22 下的偶发 `write EPIPE` 竞态。
- **前端多频道拆模块与实时桌面壁纸代码外置（`js/media-*.js` / `desktop-live-wallpaper.*`）**：
  - 遵循零构建经典浏览器 IIFE 架构，将 `js/media-channels.js` 由 **4,858 行压减至 258 行（-94.7%）**，拆为顺序加载的 `js/media-core.js`、`js/media-novel.js`、`js/media-podcast.js` 与精简总控 `js/media-channels.js`，100% 保留 `window.MediaChannels` API；顺手将 `SILENT_WAV` 改为缓存一次的 `Blob` URL，保持严格 `media-src 'self' blob:` CSP 零放宽与 E2E 零报错。
  - 将 `desktop-live-wallpaper.html`（**2,027 → 137 行，-93.2%**）内联样式与脚本外置为 `css/desktop-live-wallpaper.css` 与 `js/desktop-live-wallpaper.js`（走 `:8771` 带 ETag/304 静态路由并纳入 CI `node --check js/*.js` 静态检查）。
- **统一弹窗基础设施、CSS Cascade Layers 与交互收尾（`js/modal-manager.js` / `css/*.css`）**：
  - 新增 `js/modal-manager.js` 统一纳管全站 13 处弹窗（8 个自定义 overlay + 5 个原生 `<dialog>`），提供层级栈、`Esc` 关闭、遮罩关闭、`Tab`/`Shift+Tab` 焦点陷阱、焦点自动回位与背景滚动锁，配套新增 `scripts/test_modal_manager.js` 及 10 项 E2E 实机断言（E2E 增至 94/94）。
  - 8 份主样式表统一引入 `@layer base, theme, layout, components, icons, overrides;` 与 `:root` 语义 `--z-*` 层级表，**全站 `!important` 由 121 处清减至 11 处（-90.9%）**，经 `darkliquid` 与 `pearl` 双主题实机截图与动画回归全绿验收。
  - 播客频道禁用顶栏「换一组」避免误刷单词，进入 `#support-view` 自动隐藏底部壁纸操作栏。
- **100% Mode A 无损热更新**：`scripts/native_app.m`、`scripts/macos-launcher.sh`、`scripts/*.swift`、`scripts/package_app.py` 零改动，全部 13 个新增/拆分运行时模块位于现有 `PAYLOAD_DIRS`（`lib/`、`js/`、`css/`），应用内一键升级自动同步并 100% 冻结 `.app` `CDHash` 与完全磁盘访问权限。

## [2.7.14] - 2026-12-10

### 第 3 波工程减债：单一真源收敛、并发测试提速 9.4× 与原生 Node 24 CI/CD 升级

- **预设与载荷清单双单一真源（`js/shared-presets.js` / `lib/payload-manifest.json`）**：
  - 新增 UMD 共享预设模块 `js/shared-presets.js`，前后端（`js/app.js`、`js/render.js`、`companion.js`）共用 `THEMES`、`FONT_STACKS`、`SVG_FONT_STACKS` 与 `SIZES`，修正 `companion.js` 中 `pearl` 主题色值漂移与缺失 `heiti` 字体，合并 `js/app.js` 重复的 `escapeHTML` 定义。
  - 在 `lib/` 内建立 `lib/payload-manifest.json`（确保旧版 Mode A 热更自动同步），统一驱动 `server.js`、`companion.js`、`lib/updater.js`、`scripts/package_app.py`、`scripts/package_companion.py`（补齐原遗漏 `VERSION`）、`scripts/dev_deploy_local.sh` 与测试校验；`server.js` 同步复用 `js/srs-policy.js` 的 `INTERVALS_MIN` 消除硬编码。
  - 修复 `scripts/deploy-pages.sh` 误传服务端 `lib/` 源码至 Cloudflare Pages 的问题；删除废弃的 `scripts/macos-launcher.orig.sh` 与旧版 `launchd/com.daily-wallpaper.server.plist`；刷新 `README.md` 与 `docs/MODEL-API.md`（补原生 Magpie 说明），并将 `CLAUDE.md` 精简为指向 `AGENTS.md` 的 20 行单指针入口。
- **并发测试提速 9.4×、一键版本校验与跨环境治理（`scripts/run_tests.js` / `scripts/bump_version.py` / `scripts/requirements-dev.txt`）**：
  - 新增零依赖并发测试执行器 `scripts/run_tests.js`，`npm test` 自动执行 39 套纯 Node 与轻量 Python 套件耗时由 ~48s 压至 **~5.1s**（将 Playwright 记忆本滚动拆入 `npm run test:memory-scroll` 并纳入 CI/Release 必跑，无 Playwright 环境开箱绿跑）；同步修复 `companion.js` `413` 响应改为优雅半关闭 `sock.end()` 消除高并发 `EPIPE` 竞态。
  - 新增 `scripts/bump_version.py`（`--check` 10 项版本一致性校验 + 一键发版同步）与 `scripts/requirements-dev.txt`；`test_native_update.py` 增加 `launchctl managername == Aqua` 前置守卫；`install_macos_service.sh` 改为 `Node >= 22.23.2` + `node:sqlite` 能力探测兼容 Homebrew Node 25/26；`.node-version` 与 `Dockerfile` 统一升级至 Node 24 LTS。
- **CI/CD 原生 Node 24 Actions 与 Playwright 缓存（`.github/workflows/{ci,release-macos}.yml`）**：
  - 全量升级官方 Actions 至原生 Node 24 版本（`checkout@v7`、`setup-node@v7`、`setup-python@v7`、`cache@v6`），清零 Node 20 弃用告警；接入 Playwright 浏览器缓存、`bump_version.py --check`、`npm run test:memory-scroll` 与 `e2e.py` 门禁。
- **100% Mode A 无损热更新**：`scripts/native_app.m`、`scripts/macos-launcher.sh`、`scripts/*.swift` 零改动，`lib/payload-manifest.json` 与 `js/shared-presets.js` 随既有 `lib/`/`js/` 目录自动同步，100% 冻结 `.app` `CDHash` 与完全磁盘访问权限。

## [2.7.13] - 2026-12-10

### 第 2 波体验修疵与后台性能降耗：暗夜对比度止血、派大星空转降频与缓存/事件委托优化

- **暗夜主题 3 处 P0 可读性修复与窄屏/弹窗/无障碍打磨（`css/*` / `index.html` / `js/app.js`）**：
  - 修复暗夜模式下记忆本搜索框白底白字（补齐深蓝底亮字 + `:focus-within` 蓝环）与「模糊」按钮亮米色刺眼问题；修复「下载 Mac 桌面伴侣」卡片 `.dl-opt` 白字浅灰底；将 `#mini-account` 微信小程序卡片改为竖向 Flex 布局，彻底消除单字竖排挤压。
  - 补齐暗夜 `url`/`password`/`email` 输入框底色与弹窗 `.btn.primary` 配色统一；修复 `1280×800` 顶栏错位与第二行工具文字过早隐藏；`.toast` 上移至 `bottom: 132px` 并补 `aria-live="polite"` 不再遮挡 `#pet-dock`；修复查词弹窗第 3 行腰斩、双语下拉文案截断、快捷键底栏透明压字与桌宠输入框贴边；为 4 个自定义弹窗补齐 `Escape`/遮罩关闭与回焦，补全缺失 `aria-label` 与 `type="button"`；移除静态面板常驻 `will-change: transform`。
- **派大星 JXA 空转降耗、ObjC 类泄漏根治与热路径减负（`companion.js` / `lib/patrick-*-native.js` / `server.js` / `lib/review-policy-store.js` / `desktop-live-wallpaper.html`）**：
  - `lib/patrick-keyboard-native.js` 将快捷键帮助窗改为预注册单例 `DWPatrickKeysView` 复用，永久消除动态注册 ObjC 类的原生内存泄漏；`idlePosition` 增加坐标缓存防无意义重绘，超过 20s 稳态空闲自动降频至 `1.0s` / 指令轮询 `2.5s` 并合并 `/pet-patrick.json` 心跳、`ownerTimer` 退化为 `8s` 兜底。
  - `server.js` 为全部静态资源（HTML/JS/CSS/PNG/SVG）启用弱 `ETag` + `304 Not Modified` 协商缓存；`lib/review-policy-store.js` 30s 维护改为只读 `nextDeadline` 快路径（无到期变更时 0 次 `BEGIN IMMEDIATE` 写锁）；`companion.js` 复用持久 SQLite 连接并缓存 `loadWords()`/`srsIndex`；实时壁纸新增 `bgVer` 跳过重复回传自定义背景照片且 SSE 在线时兜底轮询放宽至 `60s`。
- **小说/播客/TTS 缓存有界化、字幕事件委托与全应用零 Emoji 闭环（`lib/media/*` / `lib/speech.js` / `js/media-channels.js`）**：
  - `novel-store.js` 的 `docCache` 改为上限 3 本 LRU，`turnPage`/`saveFast` 改写约 50B 的 `<id>.progress.json` sidecar（告别每次翻页同步重写 3 MB 整书 JSON）；`vocab-matcher.js` 缓存词库小写 `Map`；`shazam-aligner.js` 缓存限制 32 条并过期淘汰；`lib/speech.js` 为 `tts-cache/` 增加异步非阻塞 30 天 / 100 MB LRU 清理。
  - 播客长字幕列表改为单容器事件委托 + `DocumentFragment` + `content-visibility: auto` + O(1) 活跃句缓存；清零 `js/media-channels.js` 与 `js/app.js` 全部剩余运行态 Emoji，并通过 `setButtonLabel()` 保护液态玻璃 `.wp-ic` 图标不被状态文本覆盖。
- **100% Mode A 无损热更新**：`scripts/native_app.m`、`scripts/macos-launcher.sh`、`scripts/*.swift` 零改动，应用内「一键更新」自动冻结 `.app` `CDHash` 与完全磁盘访问权限。

## [2.7.12] - 2026-12-10

### 第 1 波安全加固：本机回环信任边界、媒体鉴权/SSRF 防护、原型链防护与 `apple-now` 防放大

- **本机服务与伴侣 `Host` 校验防 DNS Rebinding（`server.js` / `companion.js`）**：
  - `server.js`（local/public）与 `companion.js`（`:8771`）入口强制校验 `Host` 白名单（不匹配返回 `421`），`expectedOrigin` 不再回显未校验的请求 `Host`；`/api/auth/resume`、`/api/update/*`、`/api/pair`、`/api/unpair`、`/api/quit` 额外强制回环 `Host`。
- **`:8771` 导出代理与写端点全面收口（`companion.js`）**：
  - `/api/export/*` 代理仅放行 `GET`/`HEAD`、拦截 `..`/`%2e`/反斜杠路径穿越并按归一化精确白名单转发 `/api/export/progress`；
  - `/ocr.php`、`/set-wallpaper.php`、`/next.php`、`/prev.php`、`/pet.php`、`/pet-render.php`、`/pet-size.php` 统一强制 `POST` + 精确 `Origin` 或回环进程头校验；`readBody` 增加 `2 MB`/`25 MB` 字节上限（`413`）；OCR 临时文件改用 `pid` + 随机独立路径（`0600`）用后即删；全响应补齐 `nosniff` / `DENY` / `same-origin` 安全头。
- **`/api/media/*` 认证/CSRF、SSRF 与本地路径白名单 + `apple-now` 降耗（`lib/media/*` / `js/media-channels.js`）**：
  - 全量强制登录会话（`401`）、写操作强制 `requireCsrf`（`403`）与 `Content-Type`（`415`）；远端抓取与 `shazam-aligner` 统一接入 DNS pinning 私网/元数据 IP 拦截（逐跳重定向复检 + 体积上限）；本地路径 `realpathSync` 锁死在 Apple Books / Apple Podcasts / 媒体受管目录（`public` 模式禁用全部本地路径含 `ttmlPath`）。
  - 服务端 `apple-now` 增加 3s TTL 缓存与并发合并、`podcasts.list()` 增加 `mtimeMs+size` 摘要缓存；前端修复 `pollAppleNow()` 仅在播客频道且页面可见时轮询，消除单词/小说频道后台空转。
- **原型链污染、会话吊销与自更新强制验签（`server.js` / `lib/storage.js` / `lib/updater.js` / `js/{app,ocr,pet-studio}.js`）**：
  - `/api/import/progress` 全链路过滤 `__proto__`/`constructor`/`prototype` 并确保 `dryRun` 绝不修改存量对象；`/api/unpair`、`COMPANION_METHODS` 与 `/companion/start` 补齐 `requireCsrf`；`/api/admin/password` 改 `UPSERT` 并同事务吊销该用户全部现有会话；`lib/updater.js` 在 `asset.digest` 缺失时强制回退 `SHA256SUMS.txt`（均缺则拒绝），并移除 Mode B 验签失败后的自签 ad-hoc 回退。
- **100% Mode A 无损热更新**：`scripts/native_app.m`、`scripts/macos-launcher.sh`、`scripts/*.swift` 零改动，已装 `v2.7.1–v2.7.11` 用户应用内「一键更新」自动走包外 `payload/` 热更并冻结 `CDHash` 与完全磁盘访问权限。

## [2.7.11] - 2026-12-10

### Apple Liquid Glass 全量图标体系升级、全应用零 Emoji 化与多处 UI 排版/对比度修疵

- **全新品牌主图标与全套 35 枚液态玻璃徽章（`assets/icon.icns` / `assets/icon-1024.png` / `assets/favicon-*.png` / `assets/icons/*.png`）**：
  - 全应用主图标、macOS `.icns` 包图标、Favicon 与菜单栏状态面板（`assets/pet-voices.html` 内联 Base64 零破图）统一升级为深海蓝鎏金书签 Liquid Glass 主图标。
  - 左侧 13 类内置/自定义词书与小说/播客/查词笔记/AI 翻译/桌宠工坊/Magpie 网关/支持反馈页全部换装统一材质的 3D 液态玻璃图标，彻底清零所有界面与动态状态提示中的生硬系统 Emoji。
- **双色精密 SVG 矢量图标体系（`index.html` / `css/liquid-icons.css` / `assets/pet-voices.html` / `pet-chat.html` / `js/support.js`）**：
  - 顶栏核心操作、弹窗关闭、布局整理（`#u-layout`）、支持心形（`#u-heart`）、菜单栏 7 枚控制图标及派大星聊天抽屉按钮全面升级为 24×24 双色半透明填充 SVG，消除暗/浅主题下的粗糙线框感与非按钮容器内默认宽高失真。
- **三处历史 UI 布局与对比度缺陷根治（`css/liquid-icons.css` / `js/render.js` / `index.html`）**：
  - 修正顶栏左上角品牌图标溢出压字问题，改为 38×38 清晰圆角对齐；
  - 播客侧边栏 3 项开关告别窄栏纵向挤压，重构为圆角堆叠开关卡片 + 独立倍速行；
  - 增强浅色 Liquid 模式「珍珠」壁纸词卡玻璃描边与浅色底自动对比度保护，杜绝白底白字。
- **双模式无损升级与完整新图标体验**：保持 `scripts/native_app.m` 与 `scripts/macos-launcher.sh` 零改动，已装 `v2.7.1–v2.7.10` 用户应用内「一键更新」自动走 Mode A 包外 `payload/` `CDHash` 无损热更新，100% 保留已授权的 macOS TCC「完全磁盘访问权限」；如需同步更新访达/程序坞 `.app` 包图标（`icon.icns`），下载对应 `v2.7.11` DMG 覆盖安装即可。

## [2.7.10] - 2026-12-10

### 修复长双语小说页底部译文截断：画布预览与实时动态桌面壁纸双端自适应排版

- **实时动态桌面壁纸 `#nov-card` 二分搜索自适应排版（`desktop-live-wallpaper.html`）**：
  - 将 `.novel-card` 字号、行高、内边距与段间距全面转为 CSS 变量驱动（`--nov-main-fs` / `--nov-sub-fs` / `--nov-main-lh` / `--nov-sub-lh` / `--nov-gap` / `--nov-para-gap` / `--nov-pad-y` / `--nov-pad-x`），移除 `paras.slice(0, 6)` 截断上限，并将阅读区最大高度提升至 `74vh`（侧栏 / 无词书）与 `56vh`（底部词书条）。
  - 新增 `fitNovelCard()` 8 步二分搜索自适应缩放（在 `renderNovelView()`、切出画布、窗口 `resize` 及 `fontScale` 变更时自动触发）：在保证最大清晰字号的同时按比例微调行距与段距，确保 850+ 字符密集双语长页在 `1800×1169` / `1440×900` 全 4 种词书布局及带页内标注条时实现 `scrollHeight <= clientHeight` 零截断（极端数千字超长页自动回退 `overflow-y: auto` 绝不静默裁切）。
- **主工作台 Canvas 预览小说渲染器零截断自适应（`js/render.js` / `index.html`）**：
  - 统一 `renderNovelPage` 排版测量与绘制为单一 `layoutBlocks()` 路径（消除重复换行与末段多余间距误差），下调最小字号下限至 `max(10, 0.68% U)` 并随缩放进度平滑收紧行高与段间距，同时略增底部词书布局阅读卡高度（`60%`），确保 4K / 1080p 及高 `fontScale` 下全部原文与译文完整呈现零裁切。
- **`v2.7.1–v2.7.9` 用户应用内 `CDHash` 无损热更新直达**：保持 `scripts/native_app.m`、`scripts/macos-launcher.sh` 与 `scripts/shazam-align.swift` 零改动，应用内「一键更新」直走 Mode A 包外 `payload/` 热更新，100% 保留已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.9] - 2026-12-09

### 小说模式 1:1「词书实时捕捉」面板 & 全书「按词找页 / 标注笔记」闭环

- **小说模式 1:1 复刻播客「词书实时捕捉」全链路控件与桌面联动（`index.html` / `js/media-channels.js` / `js/render.js` / `companion.js` / `desktop-live-wallpaper.html`）**：
  - 在小说控制栏新增与播客完全一致的 `#novel-vocab-config`（显示/隐藏、位置 `右侧 / 左侧 / 底部`、`正在记忆 / 未背过 / 已记住` 状态筛选与「过滤初中基础词」，与播客共享 `podcastPrefs` 实时同步；存量旧小说自动一次性补齐 `isBasic` 标注），词书命中弹窗同步支持单字「置顶 / 忽略」及一键 `📍 查页/笔记`。
  - 升级主工作台 Canvas 预览（`js/render.js`）与实时动态桌面壁纸（`desktop-live-wallpaper.html` `#nov-main-grid`）：1:1 支持 `右侧 / 左侧 / 底部 / 隐藏` 四态布局与筛选标签（优先展示当前页命中词，底部横排最多 5 词、侧栏最多 6 词），`companion.js` 桌面直接翻页时完整保留用户已筛选 `vocabMatches` 与布局偏好并实时加载新页磁盘标注。
- **小说「按词找页 & 标注笔记」全书检索、四色高亮与导出（`lib/media/novel-store.js` / `lib/media/media-routes.js` / `index.html` / `css/workspace.css` / `js/media-channels.js` / `js/render.js` / `desktop-live-wallpaper.html`）**：
  - 后端新增 `findWordPages()` 全书极速反向查页（自动展开英语词形变化如 `deviate → deviated / deviating / deviates`，同步扫描原文与译文及中文/短语，返回 `<=140` 字居中摘要与该页标注计数）及原子化 `notes` CRUD（`GET/POST/PATCH/DELETE /api/media/novels/:id/notes` + `GET /find-word`，完整 CSRF 校验，翻页与词书重匹配全程保留笔记）。
  - 主工作台新增「📝 查词笔记」弹窗（快捷键 `N`、`🔍 按词找页` 快捷芯片与 `<mark>` 摘要直达跳转、`📝 全部笔记` 筛选与 Markdown `.md` 一键导出）、取词卡「📍 找出现页 / 📝 标注笔记」入口、阅读区顶部 `#novel-page-notes` 紧凑标注条与四色（重点琥珀 / 词汇浅蓝 / 句型翠绿 / 易错玫粉）行内高亮，并同步渲染到 Canvas 预览画布底栏与桌面动态壁纸（`.note-hl` + `#nov-page-notes`）。
- **`v2.7.1–v2.7.8` 用户应用内 `CDHash` 无损热更新直达**：保持 `scripts/native_app.m`、`scripts/macos-launcher.sh` 与 `scripts/shazam-align.swift` 零改动，应用内「一键更新」直走 Mode A 包外 `payload/` 热更新，100% 保留已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.8] - 2026-12-09

### 桌面派大星「小说阅读」可自定义快捷键 & 零乱跑原生按键直达

- **可自定义「小说阅读」快捷键分组（`js/patrick-shortcuts.js` / `js/pet-shortcut-settings.js` / `index.html`）**：
  - 在快捷键配置体系新增独立 `'novel'` 分组（`novelPrev`「小说上一页」默认 `←`、`novelNext`「小说下一页」默认 `→`、`novelTranslate`「小说翻译本页」默认 `T`），在「快捷键设置」弹窗独立展示 **「小说阅读」** 分组并完整支持录入、组合键、冲突拦截（仅与 `novel` 及 `all` 分组校验，不与「背单词 / 自由走动」产生误冲突）及存量 23 键配置向 26 键无缝向后兼容迁移。
- **派大星与桌面小说翻页条原生键盘聚焦与即时翻页/翻译（`companion.js` / `lib/patrick-keyboard-native.js`）**：
  - 为 `win` 与 `novelDockWin` 显式关闭 `becomesKeyOnlyIfNeeded`，并为 `DWNovelDockView` 补齐 `acceptsFirstResponder` / `keyDown:` / `keyUp:` / `flagsChanged:` 及点击即聚焦 `focusPatrickWindow(novelDockWin)`，同时将 `novelDockWin` 纳入 `patrickKeyboardFocused()` 与退出小说态的 `returnPatrickFocus` 焦点回收。
  - 单击派大星或翻页条立即选中并弹出简洁快捷键提示条（按任意阅读键或失焦/超时自动收起），支持自定义 `novelPrev` / `novelNext` / `novelTranslate` 及 `Space` / `[` / `]` / `PageUp` / `PageDown` 快捷翻页，复用共享 `triggerNovelAction` 乐观即时更新页码与 `✨ 译中…` 状态、具备长按防重触发与边界拦截；完整支持 `/` 帮助面板（含「小说」快捷行）、`K` 快捷键设置、`C` 聊天及 `Esc` 收起提示并回焦派大星，且阅读态下严禁 `↑` / `↓` / `Enter` 触发散步或打断阅读。
- **`v2.7.1–v2.7.7` 用户应用内 `CDHash` 无损热更新直达**：保持 `scripts/native_app.m`、`scripts/macos-launcher.sh` 与 `scripts/shazam-align.swift` 零改动，应用内「一键更新」直走 Mode A 包外 `payload/` 热更新，100% 保留已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.7] - 2026-12-09

### 双语字幕上下顺序切换、透明 AI 翻译进度反馈、桌面直接翻页 & 派大星捧书阅读形态

- **双语字幕上下顺序一键互换（`原文在上 · 目标语在下` / `目标语在上 · 原文在下`）与底行卡拉 OK 跟随（`js/store.js` / `js/render.js` / `js/media-channels.js` / `index.html` / `css/workspace.css` / `companion.js` / `desktop-live-wallpaper.html`）**：
  - 在播客与小说双语模式下新增持久化配置 `podcastPrefs.bilingualOrder`（`original-top` | `target-top`）及「双语顺序下拉 + `⇅ 互换`」快捷按钮，全链路实时联动主工作台阅读区、Canvas 预览画布、实时动态桌面壁纸与派大星悬浮字幕卡（未翻译行自动回退原文置顶，绝不出现空白首行）。
  - 切至「目标语在上 · 原文在下」时，播客逐词卡拉 OK 高亮与词书生词高亮自动无缝迁移至底行原文（主工作台 `.podcast-cue-sub.kara-line` + 桌面动态壁纸 `#active-secondary.kara` + 派大星字幕卡双行词书高亮），预览画布底行行数上限同步放宽至 4 行。
- **全流程透明 AI 翻译进度反馈、失败可重试 & 超长小说增量词书匹配（`js/media-channels.js` / `js/app.js` / `css/workspace.css` / `lib/media/novel-store.js` / `lib/media/media-routes.js` / `desktop-live-wallpaper.html`）**：
  - 为小说单页翻译、小说一键预翻译、播客滚动自动翻译与播客整集预翻译统一接入 `createTranslateTracker`：点击即显脉冲状态条、实时显示当前调用模型名（由 `GET /api/account/model` 与 `/translate` 返回的实际执行 `model` 动态刷新）与逐秒计时（`已等待 Ns`），并同步至实时动态桌面壁纸与派大星状态指示；移除播客滚动翻译静默吞错 `catch {}`，失败清晰展示错误原因、15s 自动退避及一键「重试」按钮。
  - 新增 `novel-store.rematchVocabPages()` 增量逐页词书匹配与单次原子写盘，消除 5,000+ 页长篇小说每次翻译 1 页即全书重扫与双次写入数 MB JSON 引发的卡顿；并在翻译回写前重读最新磁盘状态，防止并发桌面翻页被覆盖。
- **桌面自主翻页（主窗口关闭也能直接翻页）与多进程磁盘 `mtimeMs` 实时同步（`lib/media/novel-store.js` / `companion.js` / `desktop-live-wallpaper.html` / `js/media-channels.js`）**：
  - `novel-store.js` 新增外部写入感知 `mtimeMs` 缓存校验（`<0.1ms statSync`）与 `turnPage(id, dir)` 原子翻页助手；`companion.js` 的 `POST /pet-novel-page.php` 与 `/next.php` / `/prev.php` 在小说频道下直接落盘翻页、递增 `contentVer`（使旧预览帧 `canvasContentVer < contentVer`）并广播权威 `pageIndex` SSE。
  - `desktop-live-wallpaper.html` 区分已拉取 `contentVer` 与远端 `remoteContentVer`，桌面翻页时 `<5ms` 撤下过期画布帧并立刻渲染新页 DOM，即便 WordPaper 主窗口完全关闭/最小化也丝滑直达；主窗口修复 `lastRemoteNovelSeq = -1` 消除首次点击吞事件，并以 `handleRemoteNovelEvent` 同步权威页码零重复翻页。
- **派大星专属像素「捧书阅读形态」与阅读时零乱跑（`companion.js`）**：
  - 新增 48×52 像素网格手绘 `drawNovelPatrickScene`（安静坐姿派大星佩戴金边圆眼镜、膝上摊开精装书与红金书签丝带，AI 翻译期间书页浮现金色星光 `✦`），进入小说阅读态立即停止随机散步/打扰弹窗并降频至 `0.50s` 低功耗巡检（保留丝滑同拖与主动朗读），翻页条支持边界置灰、乐观页码即时刷新与 `✨ 译中…` 实时态。
- **`v2.7.1–v2.7.6` 用户应用内 `CDHash` 无损热更新直达**：保持 `scripts/native_app.m`、`scripts/macos-launcher.sh` 与 `scripts/shazam-align.swift` 零改动，应用内「一键更新」直走 Mode A 包外 `payload/` 热更新，100% 保留已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.6] - 2026-12-09

### 全链路丝滑性能优化（记忆本 / 同步压缩 / 派大星低功耗）& 多设备同时登录按时间戳自动合并

- **艾宾浩斯记忆本毫秒级乐观作答与 48 词渐进渲染（`js/app.js` / `css/styles.css` / `css/ui-themes.css`）**：
  - 移除 `answerNotebookWord` 与 `undoNotebookWord` 每次点击前的阻塞式 `Store.flush() + Store.refreshKey(review)` 网络往返，点击「不会 / 模糊 / 背过了 / 撤销」改为同步乐观更新（实测 456 词记忆本单次点击从 1,000–2,500ms 降至 **<1ms**，彻底消除等待转圈光标）；打开记忆本时先即时渲染本地缓存再非阻塞后台刷新，活跃作答期间自动礼让后台 15s 逾期扫描与 3s 远端轮询，并在弹窗关闭与 `pagehide` 时立即落盘同步。
  - `#memory-notebook-list` 升级为首批 **48 词**渐进分块渲染（`IntersectionObserver` 自动续加载 + 「显示剩余 N 词」兜底）与单一事件委托，配合 `content-visibility: auto` 及移除不透明弹窗的双重 Retina `backdrop-filter` 模糊，打开耗时降至 **~5ms** 且数百词滚动全程满帧。
- **全链路 HTTP Gzip 压缩、增量状态拉取、词书 `ETag` 缓存与 SQLite WAL 加速（`server.js` / `js/store.js` / `lib/storage.js` / `lib/upstream.js`）**：
  - `server.js` 与 `companion.js` 新增内置 `zlib.gzip` 响应压缩（`/api/state` 456 词载荷压缩 **-94.1%**，词书 JSON 压缩 **52–70%**）与 `/data/*.json` 弱 `ETag` / `304 Not Modified` 缓存；`GET /api/state` 支持 `?keys=review,...` 命名空间增量过滤；`lib/upstream.js` 请求头携带 `Accept-Encoding: gzip` 自动解压、被动轮询 5s 本地快路径、并发 `flushQueueOnce()` 全队列排空与 SQLite `NORMAL` / 16MB 缓存 / `wal_autocheckpoint = 1000` 调优。
  - `js/store.js` 对高频大载荷键（`review` / `learningActivity` / `settings`）启用写入合并防抖与延迟 `localStorage` 落盘（`flush()` 与 `pagehide` 立即排空），并修复写入后 `mirrorStamps` 同步丢失导致的重复全量拉取。
- **桌面小词灵派大星自适应低功耗主循环（`companion.js`）**：
  - 将无条件 50ms（20Hz）`NSTimer` + 全量 `drawRect:` 升级为单一自适应定时器（`MAIN_BASE_SEC = 0.50s`、锁屏 `0.75s`、播客静态模式零 ObjC 桥接调用、交互/悬浮/行走瞬间唤醒至 50ms 满帧）与视觉签名脏检查 `syncGripDisplay`，静止待机绘制次数下降 **96%**、播客静态模式零冗余重绘；空闲时自动休眠 `quizPollTimer` / `bubblePollTimer`（`NSDate.distantFuture`）并停止无变更 `savePos()` 写盘。
- **多设备同时登录全 15 命名空间按时间戳自动合并 & 历史冲突自动消化（`js/state-merge.js` / `js/engine.js` / `js/store.js` / `js/app.js` / `lib/storage.js` / `lib/upstream.js` / `server.js`）**：
  - `petMemoryCursor` 与 `petSyncCursor` 转为按用户隔离的本机 `localStorage` 游标（自动一次性迁移旧值、永不上云），根治双 Mac 伴侣进程互相覆盖导致的 73% 高频冲突与数万次无效写云。
  - `StateMerge.merge` 扩展覆盖全部 15 命名空间：`review` 支持同词并发按事件时间线合并、**真实用户作答优先于迟到自动逾期降级（Rule A）**、同排期重复 `overdue-demotion` 去重及双端计数累加；`dailyPlan` / `knownWords` / `engine`（`frozen.updatedAt`）/ `settings`（`podcastPrefs` 集合合并 + 同键时间戳 LWW，保留删除-编辑真冲突保护）等全部无冲突收敛；`reconcileMirrorConflicts()` 首次同步自动清理历史噪声冲突并按时间合并找回漏同步学习记录；冲突弹窗新增「全部保留当前版本（清空）」及 CSRF 保护的 `DELETE /api/sync/conflicts?all=1`。
- **`v2.7.1–v2.7.5` 用户应用内 `CDHash` 无损热更新直达**：保持 `scripts/native_app.m`、`scripts/macos-launcher.sh` 与 `scripts/shazam-align.swift` 零改动，应用内「一键更新」直走 Mode A 包外 `payload/` 热更新，100% 保留已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.5] - 2026-12-09

### 播客动态广告（DAI）无缝自动跳过 & 词书实时捕捉全链路自主可控

- **Apple ShazamKit 前瞻式 DAI 广告无缝跳过**：
  - 后端 `lib/media/shazam-aligner.js` 与 `lib/media/media-routes.js` 新增前瞻扫描 `POST /api/media/podcasts/:id/scan-ad`（正常播放单次探测快路径；检测到偏移落差或广告片段后二分定位精确 `adStart` / `adEnd` / `offsetAfter`）与冷切/片头即刻跳过 `POST /api/media/podcasts/:id/skip-ad`（片头广告直接解析 `adEnd = -offsetAfter`，冷切中插广告二分定位恢复点）；内置数学防误跳红线（必须满足 `adDuration >= 4.5s` 且二次确认广告终点后恢复正文偏移，绝不误跳原片音乐/笑声/停顿），并按 `pinnedUrl` 自动隔离缓存。
  - 前端 `js/media-channels.js` 接入「自动跳过动态广告」持久化开关（`#chk-podcast-auto-skip-ad`）与广告提示条（`#podcast-ad-bar` / `#btn-podcast-skip-ad`），播放中每 ~25s 自动前瞻并在 `adStart - 0.18s` 执行 60ms 音量淡出 → 精准跳转 `adEnd` → 更新 `podcastSyncOffset` 与逐词卡拉 OK → 80ms 淡入（`finally` 保证原音量无损恢复）；支持手动拖回已跳过广告段自动抑制循环跳过，以及桌面派大星浮窗「⚡ 跳过广告」与实时桌面壁纸状态实时联动。
- **用户完全掌控「词书实时捕捉」与播客主预览 1:1 对齐**：
  - 支持一键开关「显示词书实时捕捉」面板、自由切换显示位置（`右侧` / `左侧` / `底部`，桌面实时壁纸分别适配 macOS 右上角 `Macintosh HD` 图标与左侧台前调度安全边距）、按学习状态自由筛选（`正在记忆` / `未背过` / `已记住`）与自动过滤高阶词书中的初中基础高频词（如 `guy` / `movie` / `test` / `mean` 等，`chuzhong` 及非英语词书豁免，且避免误伤 `ponder` / `cater` / `digest` 等雅思/GRE 词头，并自动回填 `v2.7.4` 及之前已导入播客的 `isBasic` 标记）。
  - 词书命中弹窗升级支持逐词状态徽章与实时 **「⭐ 优先显示 / 取消置顶」**、**「隐藏此词 / 恢复捕捉」** 控制；切词库与记词状态变更通过 `onLibraryChanged` / `onLearningStateChanged` 即时刷新。
  - `js/render.js`（`renderPodcastPage`）补齐与 `desktop-live-wallpaper.html` 1:1 视觉一致的毛玻璃「词书实时捕捉」面板（完整支持 `right` / `left` / `bottom` / 隐藏状态及广告跳过提示），主窗口预览所见即所得。
- **`v2.7.1–v2.7.4` 用户应用内 `CDHash` 无损热更新直达**：保持 `scripts/native_app.m`、`scripts/macos-launcher.sh` 与 `scripts/shazam-align.swift` 零改动，应用内「一键更新」直走 Mode A 包外 `payload/` 热更新，100% 保留已授权的 macOS TCC「完全磁盘访问权限」。

## [2.7.4] - 2026-12-09

### MacBook 16:10 刘海屏实时桌面壁纸外圈与画布双缓冲原子同步修复

- **根治 16:10 屏幕实时壁纸上下外圈滞留旧主题色（SSE 短路修复）**：修复 `companion.js` 在 `/desktop-live-canvas.php` 与 `/desktop-live-podcast.php` 广播 SSE `live` 事件时未携带帧绑定 `theme`，以及 `desktop-live-wallpaper.html` 收到 `canvasVer` 后提前 `return` 跳过主题更新，导致 MacBook Pro（`1800×1169` / `3024×1964` `16:10.4` 刘海屏）上下 `78.25pt` 外圈背景滞后最多 12 秒才变色的问题。
- **双缓冲 `.canvas-frame` 原子合成层与 1:1 帧主题强绑定**：`desktop-live-wallpaper.html` 将 `#view-canvas` 升级为双缓冲 `.canvas-frame` 容器，把 `100vw×100vh` 全屏外圈渐变（与 `js/render.js` `drawLiquidBackground` 的 `珍珠` / `墨璃` / `玻璃` / 经典配色及自定义背景照片边缘色严格对齐）和 `16:9` `object-fit: contain` 画布合为同一 GPU 合成层，在 `await nextImg.decode()` 后同帧原子交叉淡入（`160ms`，底层保持不透明零透底、零两段式撕裂）；`pushLiveCanvasBinary` 与 `server.js` / `companion.js` 通过 `X-WordPaper-Theme` 将每帧图像与外圈主题严格绑定，彻底消除乱序竞态。
- **主窗口与实时桌面壁纸同频并行切换**：`js/app.js` 在 `startViewTransition` 的 `transition.ready`（截帧完成瞬间 ~`30ms`）立即无延迟推送内存级实时桌面壁纸帧，使桌面壁纸与主窗口 `220ms` 溶解同频切换，同时继续将写盘 `saveSettings()` 与 4K `pet-sync.php` 延后至 `transition.finished` 之后。
- **`v2.7.1–v2.7.3` 用户应用内 `CDHash` 无损热更新直达**：保持 `scripts/native_app.m` 与 `scripts/macos-launcher.sh` 不变，应用内「一键更新」直走 Mode A 包外 `payload/` 热更新，100% 保留已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.3] - 2026-12-09

### Retina 界面主题切换（Liquid ↔ 暗夜）原子化同步与丝滑性能优化

- **全组件原子化主题快照（彻底消除「外框先切、内部按钮/卡片滞后跳变」）**：`css/motion.css` 将 `html.theme-snapshot` 过渡屏蔽从原先 8 个外层容器扩展至整棵 DOM 树及伪元素（`*, *::before, *::after`，仅精确豁免 `#ui-theme-picker` 滑动指示胶囊的几何位移），消除 `v2.7` 新增控件上 345 处在 `startViewTransition` 截帧瞬间停留在旧主题色、动画结束后才突变跳色的不同步问题。
- **极致瘦身 `startViewTransition` 捕获回调并延后重型桌面同步**：`js/app.js` 在主题切换捕获回调内复用内存 `lastSel` 同步轻量重绘预览画布与色板激活态（不再销毁重建色板/纹理/艾宾浩斯记忆与学习日历 DOM），并将 `saveSettings()`（`js/store.js` 同步防抖礼让快照期）、`desktop-live-canvas.php` / `desktop-live-podcast.php` 高清画布编码推送及 `pet-sync.php` 桌面壁纸同步全部延后至 `transition.finished`（`wordpaper:ui-theme-settled`）落定后执行；`companion.js` 同步支持派大星 `cmd: 'skin'` 原地热切换深浅色皮肤，不再因切换界面主题而重启派大星进程。
- **Retina `WKWebView` 合成减负与干脆过渡节奏**：将主题溶解动画与胶囊滑动统一收紧至干脆利落的 `220ms`（WebKit `3024×1964` Retina 实测截帧启动耗时 ~`33ms`），移除 `.logo`、`.workspace-settings-panel`、`.novel-float-bar` 等不透明实底图层上冗余的 `backdrop-filter` 采样开销。
- **`v2.7.1` / `v2.7.2` 用户应用内 `CDHash` 无损热更新直达**：保持原生主窗口宿主二进制 `nativePreSignSha256` 与 `launcher.sh` 不变，应用内「一键更新」直走 Mode A（包外 `payload/` 热更新），100% 保留已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.2] - 2026-12-08

### 「模型接口」原生支持 Magpie 网关 & Apple 播客丝滑自动接管重构

- **「模型接口」原生支持 Magpie（`com.yetone.magpie`，本机 / 局域网 / Tailscale）**：新增原生 `magpie` 接口格式与「🐦 填入 Magpie 配置」预设按钮，自动探测本机 `~/.config/magpie/settings.json`（`lanKey` / `visible`）、`caller-keys.json` 与 `127.0.0.1:3425/v1`；对裸地址（如 `http://100.117.248.70:3425`）自动补齐 `/v1`，支持本机免 Key 或跨设备 `lanKey`，提供「🔄 拉取模型」一键获取 `/v1/models` 下拉列表（`auto/*` 路由模型优先置顶），并脱敏透传 Magpie 真实 JSON `error.message`（如 `MAGPIE_ALLOW_IPS` 白名单拦截与网关密钥提示）。
- **云端主账号同步（`mirroring`）模式下私网 Magpie 本机直连**：登录云端主账号时，绑定本机、局域网或 Tailscale Magpie 自动存为本机设备级覆盖（`scope: 'device'`），不往云端服务器转发私网地址；造句批改、派大星聊天/提问、AI 例句、小说与播客双语字幕翻译全部由本机无缝直连调用，解绑后自动恢复云端主账号模型。
- **Apple 播客 → WordPaper 丝滑自动接管（macOS 13–27+ 公开框架实测）**：重构双架构原生辅助程序 `bin/media-pause`，废弃在 macOS 15.4+/26/27 无私有 entitlement 时静默失效的 `MRMediaRemoteSendCommand` 及脆弱的 13 秒 `ZLASTDATEPLAYED` 窗口，改用公开框架 `CoreAudio`（`kAudioHardwarePropertyProcessObjectList` / `kAudioProcessPropertyIsRunningOutput`）+ `IOKit` 电源断言 + `NSRunningApplication`，毫秒级精确识别 `com.apple.podcasts` 实时音频流；接管时自动收起并优雅退出 `Podcasts.app`，回读其刷入 `MTLibrary.sqlite-wal` 的精确 `ZPLAYHEAD` 秒数续播并开启实时双语字幕壁纸与派大星耳机态，彻底杜绝双音频叠播且无需手动切回关闭原播客。
- **`v2.7.1` 用户应用内 `CDHash` 无损热更新直达**：保持原生主窗口二进制 `nativePreSignSha256` 不变，`v2.7.1` 用户点击「一键更新」自动走 Mode A（包外 `payload/` 热更新并原子同步双架构已签名 `media-pause`），100% 冻结 `WordPaper.app` `CDHash` 与已授予的 macOS TCC「完全磁盘访问权限」。

## [2.7.1] - 2026-12-08

### macOS Bundle 级代码签名、`CDHash` 无损热更新与「完全磁盘访问权限」彻底修复

- **Bundle 级规范代码签名（修复 macOS TCC「完全磁盘访问权限」勾选后仍报 `deny(1) file-read-data`）**：`scripts/package_app.py` 现对构建出的 `WordPaper.app` 执行完整 Bundle 级代码签名（默认 `--sign - --identifier cc.cd.wordpaper.companion`，亦支持通过 `WORDPAPER_CODESIGN_IDENTITY` 指定正式 `Developer ID` 证书），提前置入 `bin/node-*` 并单独签名 `MacOS/launcher.sh`、`Resources/bin/{shazam-align,media-pause}`（绝不使用 `--deep`，完整保留官方 Node.js Foundation 签名与 V8 JIT 权限），绑定 `Info.plist`、封存 `Contents/_CodeSignature/CodeResources` 并合成合法 Designated Requirement，彻底消除裸链接器签名（`0x20002 linker-signed` / `Info.plist=not bound`）导致的 `tccd` Bundle ID 与可执行路径非对称失配。
- **双模式智能应用内自更新（常规更新冻结 `CDHash`，零二次 TCC 授权）**：`lib/updater.js` 与 `scripts/macos-launcher.sh` 升级为双通道智能热更新架构——当已安装 `WordPaper.app` 签名有效且底层原生宿主二进制（`nativePreSignSha256`）、`MacOS/launcher.sh` 与 `Info.plist` 结构未变更时，自动走 **Mode A（包外 `~/Library/Application Support/WordPaper/payload` 无损热更新）**，`.app` 包内零字节改动、`CDHash` 100% 冻结不变，已授予的「完全磁盘访问权限」与「自动化权限」跨版本永久延续；当底层原生壳变更或旧包尚未签名时，自动走 **Mode B（完整 Bundle 更新 + `ditto` 扩展属性签名保持与回退重签校验）**。
- **存量 `v2.6.2–v2.7.0` 用户启动自动签名自愈**：`RELEASE_SHA256.json` 采用 `nativePreSignSha256` + 包外 `.wordpaper-bundle-sha256.json` 解开外层 `codesign` 与主二进制的循环哈希依赖，100% 兼容旧版更新器一键升级；`macos-launcher.sh` 新增启动一次性 Bundle 签名自检与自愈，并支持 `semver(payload/VERSION) >= semver(bundle/VERSION)` 语义化比较（手动拖入更新版 DMG 时自动回落包内）。
- **Apple 播客权限引导与排障提示优化**：新增 `/api/media/podcasts/open-fda-settings` 一键直达系统设置「完全磁盘访问权限」面板及轻量签名状态自检（`signatureState`），明确提示开关重刷与 `⌘Q` 重启步骤；`release-macos.yml` 与 `test_package_update.py` / `test_launcher.py` / `test_native_update.py` 新增严格的 `codesign --verify --strict` 与 `CDHash` 不变性自动化门禁。

## [2.7.0] - 2026-12-07

### 三频道实时动态壁纸、Apple 播客 ShazamKit 对齐、像素派大星耳机伴听与桌宠工坊

- **三频道液态玻璃工作台**：顶部一键切换「每日单词 · 双语小说 · Apple 播客听力」三频道，支持 Liquid Glass 液态玻璃与 Dark Liquid 暗夜墨璃主题；底层单 `WKWebView`（`desktop-live-wallpaper.html`）统一驱动多显示器动态桌面壁纸，5K 屏闲置 0% CPU、内存控制在 ~210 MB。
- **Apple 播客原生接管与 `ShazamKit` 动态广告对齐**：只读扫描本机 Apple Podcasts `MTLibrary.sqlite` 与官方缓存 `.ttml` 词级时间轴；未缓存单集通过 `podcasts://` 深链唤起并在字幕落盘后由 `bin/media-pause` 自动静音接管续播。内置 Universal 双架构 `bin/shazam-align`（Apple `ShazamKit` 声学指纹子进程）配合 302 CDN 地址钉选，实现 `±0.02s` 动态插播广告（DAI）实时对齐与逐词卡拉 OK 高亮。
- **Apple Books / EPUB 双语小说壁纸**：支持扫描无 DRM Apple Books 书库或拖入本地 `.epub` / `.txt`（内置可视化完全磁盘访问权限并排拖拽引导），自动统计并高亮当前词书变形词命中，支持单页与全书连续 AI 双语预翻译，桌面 `DWNovelDockView` 悬浮条 `< 2ms` 零延迟翻页。
- **原装像素派大星坐姿耳机形态、定时提醒与桌宠工坊**：播放播客期间派大星自动切换盘坐 `4×4` 像素录音棚耳机姿态与 `DWPodSubView` 双语逐词字幕卡（支持即时暂停/续播与折叠），并自动挂起艾宾浩斯弹题避免打断听力；新增定时提醒气泡去重播报与 `#pet-studio-modal` 桌宠工坊（支持导入自定义 Sprite Sheet、编排动作连招、调整督学阈值与导入导出 JSON 精灵包）。
- **打包、应用内自更新与 CI/CD 自动化发布**：`package_app.py` 与 `lib/updater.js` 同步纳入 `desktop-live-wallpaper.html` 及双架构 Universal 原生辅助程序 `shazam-align` / `media-pause`（同时向后兼容 `2.6.2+` 旧版更新器一键平滑升级）；启动器统一以 `scripts/macos-launcher.sh` 为唯一真源；新增 `.github/workflows/release-macos.yml` 标签触发（`companion-v*`）自动构建校验并发布三款 macOS DMG 与 `SHA256SUMS.txt`。

## [2.6.12] - 2026-11-24

- Mac 第一次打开即提供 Google、GitHub、邮箱和游客入口。两台 Mac 登录同一个云账号即可同步词库和学习记录。
- 取消通过另一台电脑的 IP 地址配对。升级后，原先连到其他电脑的 Mac 会暂停旧同步并打开登录页；用户允许断开后，App 在本机保存旧数据和待同步改动的恢复副本，再清除旧配对。
- 首次打开已有云账号时，保留原有提醒，也保留用户主动清空的提醒列表。

## [2.6.11] - 2026-11-24

- 网页和 Mac 登录页新增「以游客身份继续」。游客可以导入词汇、添加提醒、保存背景并使用记忆本。重开同一浏览器或 Mac App 后可继续上次进度。
- 游客工作区单独保存在本机。切回 Google、GitHub 或原账号时，原有账号数据和同步配对会保留。

## [2.6.10] - 2026-11-23

- 已配置 GitHub 授权的账号服务器现在支持 GitHub 登录。已有用户可先用原方式登录，在「账号绑定」中添加 GitHub，之后继续使用原来的词库、提醒和学习进度。
- Mac App 的「跨设备同步」新增 GitHub 入口，在系统浏览器中授权后即可打开同一个云端工作区。

## [2.6.9] - 2026-11-23

- 修复 Mac 上系统服务在其他网络接口使用 8771 时，小词灵误报端口冲突的问题。启动与升级重启时会检查本机回环地址的监听进程，保留其他接口上的服务。

## [2.6.7] - 2026-10-29

### 词书目录、每日学习记录、逾期复习与派大星

- 词库选择区改为分组书目，日语、英语和更多语言使用对应书封、图标和考试标识；名称、用途和词数分行展示，当前词书与浏览入口保持清晰，词条浏览弹窗沿用相同封面。支持四套主题和键盘选择。

- 到期词按本轮实际间隔获得宽限期，临近降级时提醒剩余时间；超过阈值自动降低一轮，同一漏复习排期只处理一次。长期积压旧词从本版开始适用，第 1 轮保底，已完成全部周期的词不降低，也不扣每日学习次数。规则和模型依据见 `docs/REVIEW-POLICY.md`。
- 每日目标下新增按日期查看的逐词记录，展示背诵/造句次数、最近练习和下次复习的具体时间。桌面首轮学习即时写入排期，主窗口关闭时也能保存；复习后更新下次时间，撤销同步恢复记录。
- 每日目标可按学习总次数、单词背诵次数或造句次数考核；背诵与造句各计一次，同词反复练习、答错和模糊也计入，不要求完成全部记忆周期。
- 今日面板同时展示合计、背诵、造句次数，保留目标数、历史打卡与旧版首轮计数，移除以新词速度推算的通关倒计时。
- 练习按实际发生日期记录，支持跨词库累计、重复同步去重、记忆本撤销扣回，以及关闭主窗口时的桌面记录与离线同步。旧版未保存的复习、造句明细无法完整追溯；新计数从本次升级开始持续保存。

- 派大星有待答词时也能自由活动，悬停后挥手、出现星光并展开词卡，移开延迟收起；未学习 0–5 分钟悠闲、5–15 分钟委屈、15 分钟以上红温并显示计时器。锁屏、睡眠及无学习任务时暂停，重启保留计时；真实背诵和造句才重置，系统自动降级不会误清零。

## [2.6.3] - 2026-10-27

### 派大星同步跟读与状态栏音色

- 点击派大星朗读当前单词与英文例句，按真实语音时间点逐词高亮，嘴型随音量变化；连点可重听，切题停止旧语音，减少动态效果时使用静态姿态。
- 状态栏菜单提供 Aria、Guy、Sonia、Ryan 四种音色和试听，选择保存在本机；离线时使用系统声音。
- 三种安装包自带可搬移的语音运行环境，并验证从公开发布的 2.6.2 安装包完成应用内升级、原生重启和数据保留。

## [2.6.2] - 2026-10-27

### 文件选择与完整桌面更新

- 修复 App 内「上传照片」点击没有反应：接入 macOS 原生文件选择器，同时支持词库、截图和进度文件导入；取消不修改已有内容。
- 应用内更新现在会校验并替换原生主程序，安装成功后退出旧进程并重新打开同一 App；失败恢复旧文件并保持服务在线。
- 更新下载遵循电脑配置的系统代理，并设定连接、低速和总时长限制。版本查询只认安装包已就绪的正式 Release，GitHub API 限流时使用官方发布页和 SHA256 校验文件。
- 更新过程中静默挂载安装包，不再自动打开临时安装卷；失败重试会重新检查版本。
- 2.6.1 及更早版本的旧更新器不能替换原生程序，此次须完整安装 2.6.2；之后的原生程序更新可在 App 内完成。个人数据保持原位。

## [2.6.1] - 2026-10-27

### 桌面入口保持在 App 内

- 修复词卡「记忆本」和菜单「记忆复习本 / 控制面板」仍打开浏览器的问题；现在唤回同一个 WordPaper 窗口。
- 启动器在新启动和复用后台服务时注册当前 App 路径与实际端口，避免旧浏览器页面或其它已注册的构建副本接管入口。App 不可用时明确报错，不再静默打开浏览器。
- 同一端口的 localhost、127.0.0.1、::1 链接归一到当前 App 地址，保持登录会话；Google / 微信授权及其它服务仍使用系统浏览器。
- 增加真实原生窗口导航、伴侣注册和启动器复用回归测试。升级请完整安装此版 DMG，确保原生可执行文件也更新。

## [2.6.0] - 2026-10-27

### 原生桌面 App、账号绑定与跨设备同步

- Mac 主界面改为 Cocoa + WKWebView 独立窗口，支持 Dock、关闭后重新唤出、⌘Q 退出及文件下载；App 内部自动管理本机服务。
- Google、微信支持原账号绑定、更换和解除绑定；保留原账号数据，敏感操作要求最近验证，阻止身份冲突和解除最后一种登录方式。
- 桌面 App 通过系统浏览器授权，用一次性连接码和私有 verifier 连接账号服务器；网页和不同电脑共用词库、提醒及学习进度。
- 连续离线修改保留正确的云端 revision；补推回包不能覆盖新写入，小词灵在主窗口关闭时产生的学习记录也进入同步队列。
- 补充平台接入、服务器部署及原本机账号迁移说明。Google/微信真实登录及跨电脑同步仍需部署账号服务器并配置平台凭据；本次不包含托管账号服务。
- 提供 Apple Silicon、Intel、Slim 三种 DMG。首次升级到原生窗口须完整安装新 DMG，旧版一键更新不替换原生可执行文件。

### 抽查卡与复习联动修复

- 长单词与音标可以完整换行；释义保持可读字号。超长内容明确提供展开入口，原生滚动视图可读到全文末尾；展开、收起、滚动后的点击坐标同步更新，点击折叠内容不会直接作答。
- 首轮到期（stage 0）也优先抢占新词；网页推题保留到期时间，排队题目出题前重新核对数据库，避免答过的词重复出现。没有到期词时按设置的间隔抽查桌面新词。
- 轮次提示使用答对后的实际间隔，第 8 轮完成后显示结束。伴侣写回结果后，网页刷新内容与 revision，不重复推进阶段。
- 图片按渲染版本原子发布，旧图片不能覆盖新卡；替换前的点击不能回答替换后的题。结果卡也能展开，阅读全文时保持显示。
- 修复旧控制区移除后“小词灵”入口一直停在检查中的问题；端到端测试使用独立伴侣端口。
- 新增 `npm run test:quiz`：覆盖排版、到期优先级、结果写回、原生滚动与点击、浏览器同步。

## [2.5.20] - 2026-10-26

### 抽查卡标明类别 + 复习轮次/下轮时间 + 复习到期词抢占

- **修关键 bug**:`srsDueWords()` 返回 `{key, item}`,`stage`/`due` 在 `item` 上,
  而代码只取了 `item.word` → **所有词都被判成"新词"**,复习到期词永远排不上队。
  现在合并 `stage`/`due` 一起传下去,优先级判断才真正生效。
- **卡片标明类别**:顶部小旗按类型换色换字 ——「⏰ 复习到期」(橙)/
  「🆕 桌面新词」(海绿);气泡也写明「已进艾宾浩斯记忆本」或「还没背第一遍」。
- **复习轮次 + 下轮时间**:复习类卡片在单词下方显示「第 N/8 轮 · X 后复习」,
  卡片高度 280 → 296 容纳这一行(选项行高 36 → 34,双按钮下移到底部)。
- **复习到期词抢占当前卡**:自动抽查每 15s 检查一次 —— 如果当前挂着的是**新词卡**、
  而记忆本里已有复习到期的词,直接撤掉新词卡换成复习题(用户未作答时才抢占,
  不打断正在作答)。日志:`[companion] 复习到期 #N → 抢占当前新词卡: xxx`。

## [2.5.19] - 2026-10-26

### 出题优先级重排 + 气泡排版修复

- **出题优先级(按要求重排)**:① **艾宾浩斯倒计时到期的词优先插队**
  (记忆本里有记录且 due ≤ now / stage > 0)——这才是"该复习"的,必须先推;
  ② 其次是**桌面当前页上还没背的新词**;③ 最后才是不在屏上的其它到期词。
  题目气泡也标明这次是「⏰ 该复习了»词«」还是「📖 学新词»词«」。
- **气泡排版**:之前「还没背」把 5 个词挤成一行,右侧被裁掉一大截;
  改为**每词一行**(最多 3 个 + 「还有 N 个…」),卡片宽 280 → 300。

## [2.5.18] - 2026-10-26

### 到点立刻弹题 + 播报(不再等 5 分钟节拍)

- **根因**:自动抽查有 300s 节流 —— 即使有 423 个词早已到期,也要等满 5 分钟才出**一道**,
  答完再等 5 分钟。用户感受就是「到点了根本没人管我」。
- **改为到期即出**:`autoQuizTick` 只要查到到期词就**立刻** `offerQuiz`,节流只用于
  「没有到期词时」的空转频率;轮询 60s → **15s**,启动首探 8s → 3s。
- **作答停留 8s → 4.5s**:够看清对错/点造句,又不拖慢连续抽查。
- **到点播报**:题目上屏那一刻派大星气泡喊「⏰ 到点啦，考你一个词～」+ 提示音,
  然后念考题词(卡片同时印着它,音画一致)。

## [2.5.17] - 2026-10-26

### 修:气泡窗懒创建导致派大星 SIGTRAP(AppKit _crashOnException)

- **根因**:气泡窗是在 `drawBubble()` 里**懒创建**并在绘制期调用
  `orderFrontRegardless` —— AppKit 禁止在绘制期改窗口状态,直接
  `_crashOnException` → `SIGTRAP`,派大星一启动就崩(`pet:false`)。
  二分定位:禁用 `drawBubble` 后脚本正常存活。
- **修法**:气泡窗**在启动时一次建好**(隐藏),悬停时只 `orderFrontRegardless` + 贴图;
  尺寸变化时先 `orderOut` 再改 frame 再显示(绝不在绘制期改窗口)。
  `drawRect:` 内只做 try/catch 贴图。
- 附带修 `bubbleWin.setFrame(...)` → `setFrameDisplay(...)`(JXA 桥没有 `setFrame` 这个名字)。

## [2.5.16] - 2026-10-26

### 悬停状态气泡重做:与抽查卡同一套设计(SVG 渲染)

- 气泡不再是纯文本,改为 **SVG 设计卡**(伴侣侧 `buildStatusBubbleSVG` 渲染 →
  sips 出 PNG → 派大星子窗按 mtime 自动重绘),视觉与抽查卡完全统一:
  粉描边圆角卡 + 「学习状态」海绿小旗 + 分段配色。
- **倒计时可视化**:每个倒计时中的词带**艾宾浩斯进度条**(第 N/8 轮 →
  绿条百分比)和「xx后考」;到期词红色高亮「到点了」;新词一行列出;
  已记牢的显示 ✅ 计数。高度随内容自适应。
- 渲染时机:桌面词变化(`bumpPetWordEpoch`)、SRS 写回后 2s 重渲,
  外加 5 分钟兜底刷新(倒计时文本会过期)。
- JXA 侧 `drawBubble` 只负责贴图,不再手绘文本 —— 崩溃面进一步缩小。

## [2.5.15] - 2026-10-26

### 修:悬停气泡「真的」不显示的根因 —— 气泡画在窗口外

- **根因**:气泡是画在派大星窗口的 `drawRect` 里的,锚在窗口顶、宽可达 340pt,
  但派大星窗口只有 **190×206**——气泡几乎全部落在窗口裁剪区之外,一个像素都看不见。
  旧词卡形态窗口更大所以以前看得见,派大星化之后就一直"不显示"。
  鼠标事件(tracking area)本身是好的,最小复现验证 `mouseEntered` 正常触发。
- **修法**:气泡改为**独立 borderless 悬浮窗**(和抽查卡同思路),锚在派大星头顶上方
  (Cocoa y 向上,不受窗口裁剪),拖动/走路时跟随,自毁时一并撤除。

## [2.5.14] - 2026-10-26

### 修:对话/造句窗 SIGSEGV 三连崩(15:24) + 悬停气泡接线确认

- **窗口心跳合并 + 可见性守卫**:对话/造句窗各有一个 3s 位置保存 + 一个 2s 孤儿心跳,
  两个定时器在用户快速开关窗口的竞态里交替重入 `$` 桥(15:24–15:26 的三份崩溃报告
  均为 `NSFireTimer → $ 属性读 → objc_retain` 段错误)。现合并为**单个 2s 定时器**
  (位置隔次落盘),并在回调开头检查 `win.isVisible`——窗口被关/隐藏时完全不碰桥。
- 悬停气泡(🆕 新词 / ⏳ 倒计时 / ❗ 到期)已确认在运行中的派大星脚本里生效
  (状态 60s 轮询 + `hoverBubbleAt` 触发链完整),鼠标悬停 400ms 后显示。

## [2.5.13] - 2026-10-26

### 派大星区分「新词」与「艾宾浩斯倒计时词」

- **词状态端点** `GET /pet-word-status.json`:桌面当前页每个词标注
  `new`(还没背第一遍)/ `countdown`(已进艾宾浩斯记忆本,带 stage 与 dueInMs)/
  `due`(到点该复习)/ `mastered`(8 轮跑满)。数据源 = 伴侣侧 SRS 库(与记忆本同库)。
- **悬停气泡重做**:鼠标停在派大星上,气泡分三段列清楚——
  ❗ 该复习的词、⏳ 倒计时中的词(第 N 轮 · 剩多久)、🆕 还没背的新词(各最多 3 个)。
  状态每 60s 刷新;之前悬停气泡代码已断线(没人调用),这次一并接回。
- 与 2.5.12 的桌面联动衔接:考完的词被换走,新词以 🆕 出现;
  首轮背过的词进入记忆本后,悬停气泡立即变为 ⏳ 倒计时展示。

## [2.5.12] - 2026-10-26

### 抽查与桌面词联动:优先考桌面上正显示的词,答完自动换词

- **出题优先选桌面/小词灵当前页上正显示的词**(`offerQuiz` 先按
  `petFirstPassWords()` 过滤到期词):用户眼睛正盯着的就是这些,
  想不起来才叫「该复习」;屏上的到期词问完了才退回全量到期词——
  也顺便杜绝「考了一个看不见的词」的突兀感。
- **答完自动换词**:作答后该词从桌面当前页**原位换成新词**(与点词卡
  同一套 in-use 去重补位逻辑),并推新词到派大星窗 + 触发壁纸同步重渲。
  桌面空间永远留给「正要记」的词;SRS 记忆照旧走数据库——忘了的词
  20 分钟后仍会回来考(那时它不在屏上,出题自然退回全量池,行为一致)。
- 端到端实测:桌面页 [pendulum, equilibrium, …] → 考 equilibrium →
  答完 → 桌面页自动变成 [pendulum, heap, …]。

## [2.5.11] - 2026-10-26

### 造句按钮响应提速 + 批改等待骨架屏

- **开窗次序调整**:点「造个句子」先立刻 spawn 造句窗,**输入法切换(两次 osascript
  各 300–800ms)并行到 spawn 之后**,不再挡在窗口前面。实测 HTTP 响应 29ms。
- **入场保底 0.22/0.26s → 0.05s**:本地页面加载本来就快,导航回调没赶上时 50ms 内必播,
  消除「点了没反应」的空窗;页面自身淡入延迟 60–80ms → 0、时长 0.26/0.28s → 0.18/0.2s。
- **批改骨架屏**:点「交给派大星批改」的下一帧就在结果区铺出三行 shimmer 扫光占位
  (分数条/改句/点评),按钮进入「批改中…」的按压态 —— DeepSeek 响应慢时(限流重试可达数秒)
  也有明确的「正在进行」反馈,不再像卡住。
- 剩余的感知延迟主要是 osascript 进程启动(~500ms,macOS 固有),已无法再压缩。

## [2.5.10] - 2026-10-26

### 修:深夜崩溃/挂起风暴(用户报告「昨晚电脑死机重启」)

排查系统诊断报告找到三个真实问题,全部修复:

- **JXA osascript SIGSEGV ×10**(2:00–2:45 与 12:00 各一波,伴随
  「造句窗/对话窗退出 sig=SIGSEGV」日志 15 条):崩溃点全在
  `NSTimer 回调 → 读 $ bridge(objectForKeyedSubscript)→ objc_retain 野指针`。
  高频 16ms 入场动画逐帧写 `win.alphaValue/setFrameOrigin` 是主要来源。
  **入场动画(对话窗/造句窗/抽查卡滑入)全部改 `NSWindow.animator`**——
  AppKit 在 ObjC 层插值,JS 只发一次指令,不再高频穿越 bridge。
  各窗 2s/10s 心跳里的 `$.getppid()` 也改为**启动时取一次缓存**。
- **osascript hang ×2**(patrick 1559 / menubar 1520 各挂 22s):主线程卡在
  ObjC 桥同步等待。保留现有孤儿自毁/心跳,但消掉了桥上的高频访问来源。
- **睡眠唤醒后派大星崩溃循环**(凌晨 2:45–6:30 连续 9 次
  `undefined is not an object (evaluating 'screen.origin')`):
  唤醒瞬间 `NSScreen.mainScreen` 为 nil,patrick 脚本初始化即抛错退出,
  伴侣壁纸轮询每 30min 又无条件重拉 → 崩溃风暴空转整夜。
  现在脚本侧给兜底屏幕矩形 + 主循环每圈重取屏幕;
  伴侣侧加**连续崩溃指数退避**(≥3 次后 1s×2^n,上限 10 分钟)。

> 说明:系统日志显示昨晚实际是**用户手动重启**(`last reboot` 最近一次是 10-20),
> 没有内核 panic;「死机感」最可能是这些 osascript 挂起/崩溃 + 崩溃循环叠加造成的卡顿。

## [2.5.9] - 2026-10-26

### 修:记忆本作答按钮错乱

- 加了「模糊」档后,作答区仍是两列网格 → 三颗按钮挤两列,第三颗折行错位、观感混乱。
  改为**三等分列**(间距收紧),到期卡的预留高度 62→70px,按钮字号 11.5px 防换行。
- 「模糊」按钮补齐两套主题样式:糖果/校样/Liquid 用米黄立体键,editorial(暗夜)用扁平描边键;
  答完后的「模糊」卡片也有对应的米黄渐变底。
- 窄视口(≤760px)记忆本切单列时保持三键横排(每键仍有足够宽度)。

## [2.5.8] - 2026-10-26

### 记忆本搜索与标注 + 学习规划模块 + 目标庆祝

- **记忆本搜索**：顶部搜索栏按单词或释义实时过滤（120ms 防抖，可一键清空）。
- **来源与状态标注**：卡片右上角 🐾「派大星考过 ×N」（来自 quiz 事件，
  `Review.markPetQuiz()` 幂等打标）与 🆕「新词」（还没作答过任何一轮）。
- **下一轮倒计时**：还在记的卡片 meta 里显示 `xx分钟后考你`（原有能力，随搜索/标注一起保留）。
- **三档作答**：原来「记住了 / 还没记住」扩为 **背过了 / 模糊 / 不会**。
  「模糊」= 不进不退，停留当前档、档位间隔的一半后再考（`Review.reviewWord` 第三档
  `fuzzy`，兼容旧的布尔调用）。事件流 `type:'fuzzy'`。
- **学习规划模块**（`#module-plan`，可拖动排序/隐藏）：每天目标（1–200 词）、
  今日进度条、连续打卡天数、近 14 天打卡格子（悬停看当天学了几个）、
  **词典通关**进度条 + 按最近 7 天日均速度预测「还需约 N 天」。
  数据存 `dailyPlan` namespace（前后端 allowlist 已同步注册），只统计**新学**的词。
  达标后可点「今日已学够，打卡 ✓」。
- **达标庆祝**：打卡成功 → `POST /pet-celebrate.php` → 派大星开心脸 + 连跳三下 +
  14 颗星星撒花特效（复用 quiz 特效粒子系统，1.4s）+ Glass/Hero 胜利音效 + 欢呼气泡。

## [2.5.7] - 2026-10-26

### 对话浮窗 / 造句窗出场动效重做

- **从派大星身旁弹出**:两个窗都不再"凭空出现在屏幕右上角"。开了窗先 `alphaValue=0`,
  以派大星窗口中心为锚点偏移 16–18pt 起跳,再用 `easeOutBack`(轻微过冲后回落)
  滑到目标位置;alpha 走更快的 `easeOutCubic`(0–55% 区间拉满),收尾不会半透明发虚。
  对话窗 260ms、造句窗 220ms,两个同时出现时节奏协调。
- **不闪白页**:等 WebView `didFinishNavigation` 真正画完再开始动画(`alphaValue` 从 0 起),
  否则淡入的是空白页、内容随后才到,看上去像闪一下。导航回调注册失败/超时 260ms 也会保底播放。
- **派大星动作与开窗对齐**:点击后先「蓄力」下沉(压扁 6%、下移 6pt,90ms),
  再弹起 + 挥手两帧并同时请求开窗——像它把窗口递给你;同时加了 400ms 防连点。
- **页面自身轻淡入**:`pet-chat.html` / `pet-sentence.html` 的 `body` 加 260–280ms
  淡入上浮(延迟 60–80ms,与窗口动效错开),并尊重 `prefers-reduced-motion`。
- **修布局**:对话窗 400→520 宽(抽屉展开后主区仍 334pt,文字不再被挤成竖排),
  会话抽屉默认收起;最小尺寸 380×460。

## [2.5.6] - 2026-10-26

### 造句错题集 + 对话日期自动标注

- **对话按天标注**:侧栏分组标签从「今天 / 昨天 / 本周 / X年Y月」改为
  **每个自然日一组**,并写出完整日期与星期(今天、昨天仍前缀标注),例如
  「今天 · 2026年10月26日 周一」「2026年10月24日 周六」。
- **造句错题集**:造句不是满分的(用法/语法错误、不够地道、没用上这个词)
  **自动收录**,按类型着色分类(❌ 用法错误 / ⚠️ 不够地道 / 🚫 没用上),
  每条显示原句、改好的句子、点评、例句,可**收藏(⭐)**、**写笔记**、删除、一键复制改法;
  顶部可按类型筛选、导出 Markdown 清单 / JSON。满分句不入库,避免冲淡错题集。
  上限 500 条,收藏项不参与淘汰。
- **端点**:`/pet-sentence-notes.json`(列表+筛选)、`/pet-sentence-notes.php`
  (star/note/delete)、`/pet-sentence-notes-export`(md 默认 / json,支持 `?kind=`、`?starred=1`)。

## [2.5.5] - 2026-10-26

### 学习进度可导入 + 对话管理(按日期 / 重命名 / 导出)

- **导入背单词进度**(记忆本「导入进度」):`POST /api/import/progress`,与导出形成闭环。
  支持三种输入——本应用的 progress JSON、完整备份 `wordpaper-backup`、直接粘贴的
  review 对象;识别不了返回 400。**合并而不是覆盖**:同一个词 stage 高者胜、
  `due` 取更早、各计数取大、事件去重合并,不会删掉你现有记录。
  `dryRun:true` 先给统计(新增/升级/合并)供确认,再真正落库。已连接主账号(镜像)时拒绝,
  避免两台机器的进度互相覆盖。
- **对话管理**:原单条历史改为多会话 `state.chatSessions`(老数据自动迁移成第一条会话,
  标题取首条用户消息)。浮窗左侧抽屉按「今天 / 昨天 / 本周 / 年月」分组,
  支持新建、切换、**就地重命名**(回车确认/Esc 取消)、删除、清空;
  右下角「导出当前」(Markdown)/「全部」(JSON)。上限每会话 200 条、共 100 个会话。
- **修**:`action:'new'` 原先复用当前会话并清空消息,会把正在聊的内容销毁;
  改为真正新建(仅当当前会话本来就是空的时候才复用)。
- **测试**:`test_export_progress.js` 扩成导出 + 导入(round-trip 幂等、合并语义、
  备份格式兼容、dryRun 不落库、账号隔离)。

## [2.5.4] - 2026-10-26

### 背单词数据导出 + 造句可复制 / 自动英文输入法 + 提问建议

- **导出背单词情况**(记忆本里两个按钮):`/api/export/progress?format=csv|json`。
  CSV 带 BOM(Excel 打开中文不乱码)、按 RFC4180 转义,列含词库/单词/音标/词性/释义/
  当前轮次/总轮次/已记牢/下次复习/首次学习/最近复习/学习·复习·记住·遗忘次数/事件数;
  JSON 另带 total/mastered/learning 统计与原始 review 结构。只导学习记录,
  **不夹带设置与账号凭据**。伴侣托管的页面(8771)经 `/api/export/*` 原样透传 Cookie 到主服务,
  两个端口导出的字节完全一致。
- **造句结果可复制**:批改后的「改好的句子」与两条例句各配一个「复制」按钮
  (navigator.clipboard 不可用时回退 execCommand),Ctrl/Cmd+C 选中也能复制。
- **造句自动切英文输入法**:打开造句窗即切到 `com.apple.keylayout.ABC`,
  每次聚焦输入框再确认一次(中途切走也能拉回);**关窗自动切回你原来的输入法**
  (TIS/Carbon API,不需要额外授权)。实测 ABC ⇄ 简体拼音 往返正确。
- **对话浮窗提问建议**:`/pet-chat-history.json` 附带按当前页词生成的建议
  (怎么记住它 / 常见搭配 / 区别 / 造个句子 / 串起来造句 / 一起记),点一下填进输入框。
  离线模板生成,不耗 API。

## [2.5.3] - 2026-10-26

### 规避 v2.4.5→v2.4.7 已修过的旧问题(对照复查)

在加新功能前逐条核对 2.4.6/2.4.7 的修复是否仍然有效,发现并修掉三处回归:

- **卡片 PNG 未按 PID 分离**(2.4.6「孤儿进程加固 / 小词灵脚本与 PNG 按伴侣 PID 分离」):
  抽查卡/朗读卡/回答卡当时写死 `/tmp/dw_patrick_*.png`。sips 是异步的,并发写同一文件
  会留下**写了一半的空白图**;同时开两个 WordPaper 还会互相覆盖。现统一走
  `CARD_PNG.{quiz,speak,answer}`(均带 `process.pid`),SVG 临时文件一并分离。
- **隐藏宠物不关子窗口**(同上「孤儿回收」原则):`stopPetAll()` 原先只关小词灵窗口,
  新增的对话窗/造句窗会留在桌面上变成"关不掉的幽灵窗"。现一并 `stopChatWindow()` /
  `stopSentenceWindow()`。
- **切换形态误触造句缓冲**:`stopSentenceWindow()` 之前无条件写"刚关窗"时间戳,
  导致切 card⇄patrick 时整条抽查链被静默卡住 2.5s。改成只有真的关掉开着的窗才算。

已复核仍然有效的:v2.4.6 更新失败保活(只有成功才写重启旗标)、菜单栏 5s 状态同步
与 10s 崩溃重拉、启动器端口复用+互斥锁、更新清单校验与失败回滚;
v2.4.7 主题溶解/弹窗退场/实时模式动效(7 项 motion 测试全过,我改的 app.js 函数
与动效无关);ADR 0003 的 `hardExit` SIGTERM 路径、端口 fail-fast 均未受影响。

### 抽查加排队机制 + 「下一个 / 造个句子」自选

- **抽查排队机制**:用户正忙时不再弹新题,而是把题攒进队列,空下来立刻补出。
  判忙三条件(`quizBusyReason()`):`patrickQuizState` 已有题、作答后卡片停留期
  (`quizResultUntil`,8s)、造句窗开着(`sentenceWinChild`)或刚关窗的 2.5s 缓冲。
  `offer` 与自动抽查节拍都改走 `queueQuiz()` / `flushPendingQuiz()`,
  队列只保留最新一批到期词。`/status.json` 增加 `quizQueue` 字段便于观察。
- **卡片底部两颗按钮**:左「下一个 ›」= 不造句直接跳过(`action:'skip'`,700ms 后
  放行队列),右「造个句子」= 弹造句窗。不是每个词都要造句,由用户自己决定。
- **测试**:`test_patrick.js` 增加排队/跳过断言(停留期内 offer 必排队、skip 后队列
  被消化),修掉与新行为冲突的旧断言。

## [2.5.2] - 2026-10-26

### 抽查答完可以造句,交给 DeepSeek 批改

- **抽查卡加「用它造个句子」按钮**:作答后卡片点亮底部按钮(卡片顺手加高 280pt,
  卡片停留从 2.6s 延到 8s,留出从容点击的时间)。点它 → 弹出 **造句练习窗**
  (WKWebView,同对话浮窗路线,中文/长英文输入都正常)。
- **造句练习窗** `pet-sentence.html`:上半是刚考的词(词/音标/释义/上次对错),
  下半是输入框(回车提交、Shift+回车换行、尊重输入法组合态);提交后
  `POST /pet-sentence.php` 交 DeepSeek 按固定 JSON 格式批改 ——
  分数 1–5 星、是否用上了这个词、改好的自然句、中文点评;结果卡片带弹入动画。
- **端点**:`/pet-sentence-window.php`(开/关/取词)、`/pet-sentence.json`(当前词)、
  `/pet-sentence.php`(批改)。都要本机回环 + Origin 校验;没答过题时开窗会被拒绝。
- **批改后给例句**:结果卡底部多一块「📖 例句」——优先用词库里这个词的原生例句
  (离线、权威,带中文),DeepSeek 再按当前语境**新造一句**(✨ 再学一句),
  两条都有就都显示,只有一条就只显示一条。
- **事件流**:批改结果以 `action:'sentence'` 写进 `petMemoryEvents`,网页记忆本
  只统计不改阶段(造句是输出练习,不是回忆测试),toast 「派大星批改了 N 个造句」。
  出题后紧接着念词的行为不变。

## [2.5.1] - 2026-10-26

### AI 对话浮窗改 WebView + 只朗读看得见的词

- **对话浮窗改用 WKWebView 承载**(`pet-chat.html`):原生 NSTextField 在 launchd
  派生的 osascript 里拿不到输入法(IMKCFRunLoopWakeUpReliable 报错),中文根本打不进去。
  WebView 版有正常 IME、气泡弹入动画、打字指示点、历史回填(44s 轮询
  `/pet-chat-history.json` 一次性回填),回车发送并尊重输入法组合态(`e.isComposing`)。
- **抽查只出考题词一个声音**:`ttsEnqueue` 增加硬锁——`patrickQuizState` 存在(卡片在屏)
  期间,除卡上被考的那个词外**任何**文本都丢弃(旧题的词、例句、Nice/Oops、别的到期词)。
  出题时 `ttsStopNow()` 直接 SIGKILL 正在播的 afplay/edge-tts 并换代际,排队中的合成全部作废;
  播放时机改由派大星窗在**卡片滑入停稳后**(190ms 动画 + 250ms 定时器)回报
  `/pet-quiz-shown.php` 触发,音画同步。音频先 `ttsPrewarm` 预合成进
  `RUNTIME_ROOT/tts-cache/`(按 语音+语速+文本 做 sha1 键),上屏那刻直接 afplay 零延迟。
  作答**只播对/错音效,不念任何词**(那个词弹卡时已经读过)。
- **只朗读当前看得见的词**:TTS 队列新增显示守卫——只有**当前页 6 个词 + 屏上卡片
  印着的文本**才会发声,其余一律丢弃并记日志。修掉「问我认不认识某个词却不出声,
  反而念了一个看不见的词」的幽灵朗读(抽查的到期词常常不在当前页)。
  作答时卡片仍在屏上,经 `allow` 显式放行该题词;`Nice!/Oops.` 标 `scope:'ui'` 放行。
  答题反馈不再朗读中文释义(只读英文)。
- **magpie 错误不再被吞掉**:之前任何失败都回 `empty`,浮窗只显示「没连上 DeepSeek」。
  现在按 HTTP 状态翻译成一句人话(429 限流会带上游的恢复时间、401/403 提示 key 失效),
  并在 429/503 时**自动换下一个模型**;`magpie.json` 支持 `fallbackModels` 列表。
- **打包链路补上 `pet-chat.html`**:`package_app.py` / `lib/updater.js` /
  `package_companion.py` 的 payload 清单都加上它,否则独立版/自更新后浮窗会 404;
  updater 正负测试夹具同步。
- **测试**:全套 `npm test` 通过(updater 正负、patrick、admin、server、浏览器 e2e)。

## [2.5.0] - 2026-10-25

### 桌面小词灵 2.0:派大星形态 + 本地语音 + 桌面抽查

- **派大星桌面漫游形态**:词卡右上角新增 ⭐ 形态切换按钮(菜单栏/网页下拉同步),
  切到派大星后变成透明无边框小窗——待机眨眼/张望、随机选点 8 帧行走动画
  自由散步(可配 `petRoam`/`petRoamInterval`)、悬停停下挥手 + 语音气泡
  (当前词 + 音标 + 释义 + 例句)、点击跳跃 + 朗读、拖动摆放(位置持久化)。
  精灵资产来自 Codex 派大星 pet,`scripts/build_patrick_sheet.py` 可复现重切。
- **本地 TTS 发音**:`say` 合成(Samantha 英 / 婷婷中)+ `afplay` 播放,
  串行队列 24 条上限;点击派大星 = 读词 → 中文释义 → 英文例句 → 例句中译。
  完全离线,无网络依赖。
- **离线例句库**:`scripts/build_examples.py` 用 macOS 词典服务(CoreServices
  DCSCopyTextDefinition,ctypes 零依赖)预生成 `data/examples_*.json`,
  8 个英文词库 27165 条双语例句(覆盖 76–83%);派大星气泡与朗读自动取用。
- **桌面艾宾浩斯抽查**:SRS 到期词由网页 45s 推给伴侣(`pet-quiz.php`),
  派大星弹出 4 选 1 抽查卡(干扰项同词库抽取);点选项作答 →
  petMemoryEvents(`action:'quiz'`) → 网页艾宾浩斯同一条链:记住了推进一档、
  忘了回 20 分钟档,卡上即时标对错 + 语音反馈。事件流 reset 时同时回传事件,
  避免纯快照通道漏记抽查结果。
- **不面向手机**:移除手机尺寸档(1080×2400 / 1170×2532 / 1080×1920),
  默认画布改为电脑 1920×1080,自定义默认横版,文案同步;
  已存旧设置的账号自动回退到桌面尺寸。
- **测试**:新增 `scripts/test_patrick.js`(形态持久化/命令队列/抽查事件流/
  并发闸);e2e 默认画布断言同步更新;全部 163 项 + e2e 73 项通过。

## [2.4.7] - 2026-10-23

### 动效:主题切换 + 表面统一(接续 docs/THEME-MOTION-2026-10-23.md)
- **整页主题溶解(460ms)**:支持 View Transitions 的浏览器切换界面主题时,
  旧画面整体淡出、新画面含重绘后的壁纸一次性合入,渐变/玻璃/画布不再分别跳变;
  主题选择滑块 460ms 减速曲线独立滑行,快速连点只保留最后一次选择,
  捕获失败自动清理状态可继续切换。不支持该 API 的浏览器退回有界颜色过渡。
- **弹窗退场**:导入/词书/记忆本/下载四个弹窗关闭时 190ms 落回
  (遮罩淡出 + 卡片下沉),动画结束才隐藏;减少动态效果时瞬时关闭。
- **实时模式进出场**:全屏壁纸进入 420ms 淡入合拢、退出 260ms 淡出。
- **登录页分段控件**:登录/注册指示块随选择滑动(340ms),表单文字切换轻淡入,
  出错提示改为短距浮起。
- **测试**:新增 `npm run test:motion`(7 项,隔离服务,Chrome/WebKit 双引擎);
  e2e 的「导入弹窗可关闭」与记忆本滚动套件的关闭断言改为轮询等待退场动画。

### 其他
- AGENTS.md 过期断言数修正(e2e 73 项、render 9 项)。

## [2.4.6] - 2026-10-23

### 修复(全部来自 Codex 独立回测,详见 docs/RETEST-2026-10-23-menubar-updater.md)
- **更新失败不再退出 App**:安装失败(下载/校验/rsync)后主服务保持在线可重试;
  只有安装成功才安排重启。网页与菜单栏共用同一份安装状态机。
- **菜单栏更新入口常驻**:初始即显示当前版本与「检查更新」,每 5s 同步主服务
  权威状态(与网页发起的安装互相可见);检查失败与「已是最新」分别展示。
- **新版上线后网页不再误报「更新卡住」**:每次成功的状态响应都判定版本;
  快速重启与断线恢复场景均实测自动刷新。
- **孤儿进程回收加固**:JXA 同时校验实际父进程(getppid)与 HTTP 心跳归属;
  无效响应不再清零失联计数;小词灵脚本与 PNG 按伴侣 PID 分离,隐藏后旧
  渲染回调不再复活窗口;菜单子进程崩溃 10s 内自动重拉。
- **启动器端口复用**:已保存端口上跑着本 App 时直接复用(修复重复双击
  选新端口、版本闸门错过原实例的漏洞);启动互斥锁防并发双开。
- **更新完整性升级**:launcher.sh 与 Info.plist 随更新同步(清单校验+
  失败回滚);重启旗标原子写入;assets/ 图标随包;清单路径穿越校验。
- npm test 修复 Python 解释器调用;更新测试全部隔离,不再碰真实用户旗标。

## [2.4.5] - 2026-10-23

### 修复
- **更新后出现两个小词灵、界面来回跳**:旧伴侣被杀时来不及收自己的小词灵窗口,
  孤儿窗口和新窗口抢同一份渲染文件。修复:小词灵窗口自带归属心跳(每 2s 核对
  派生自己的伴侣,失联 ~16s 或伴侣换人即自毁);伴侣跟随退出路径补上窗口清理。
- **壁纸锁死锁**:伴侣被 SIGKILL 时来不及释放壁纸互斥锁,新伴侣渲染被旧锁挡住
  (最长 30s)。锁接管条件加「持锁进程已死」,实测死进程锁立即被接管。

## [2.4.4] - 2026-10-23

### 修复
- **伴侣启动即崩(2.4.3 回归)**:菜单栏子进程 stdio 改 'ignore' 后
  `child.stderr` 为 null,残留的 `.on('data')` 直接 TypeError,伴侣无法启动
  —— 更新到 2.4.3 后小词灵/菜单栏/8771 全部消失的根因。TEST_MODE 跳过菜单栏
  分支导致隔离测试未拦截;已加真实 spawn 冒烟验证。

## [2.4.3] - 2026-10-23

### 修复
- **状态栏出现两个 WordPaper 图标**:伴侣被替换/杀掉后,它的菜单栏子进程
  (detached osascript)可能残留——旧脚本与每实例共用同一份 /tmp 文件,新伴侣
  启动覆写 PORT 后旧图标反而读到新实例的状态、永不自毁。修复:每个伴侣把
  自己的 PID 烙进独立的脚本副本;`/menu-status.json` 返回 `ownerPid`,菜单栏
  每次刷新校验归属,发现服务易主立即摘除图标自杀(双保险:失联 15s 自毁保留)。
- **点词后壁纸/预览被旧词盖回**:根因与双图标同源——机器上跑了两份伴侣,各持
  一份内存状态轮流推壁纸。加跨进程壁纸互斥锁(O_EXCL 锁文件 + 30s 过期 +
  自己可重入):同一时刻只有一个进程能推桌面壁纸,双实例不再互相覆盖(实测
  双进程并发推,后者日志打出「双实例保护,跳过」)。

## [2.4.2] - 2026-10-23

### 修复
- **菜单栏/热键「换一组词」没反应**:旧实现只 bump 随机种子,而壁纸与小词灵同步
  开启时词源是小词灵当前页,种子根本不参与选词 → 内容签名不变 → 渲染短路 →
  界面纹丝不动。改为与网页「换一组」一致的真实翻页(下一页/上一页),同步开启时
  壁纸跟着换;小词灵未开时退回种子推进。

### 更换
- 桌面小词灵窗口头像与网页端统一为「书页+轨道」徽记(四套皮肤配色适配),
  去掉卡通脸。

## [2.4.1] - 2026-10-23

### 修复
- **应用内更新第三根因(致命)**:更新器对单文件也按目录加 rsync 尾斜杠,
  macOS rsync 报 `(l)stat: Not a directory`,下载/校验/挂载全部成功后在最后
  一步必失败。2.3.x 全系与 2.4.0 均带此 bug(用户「更新失败,请到 GitHub
  Releases 手动下载」的直接原因)。目录保留尾斜杠(`--delete` 语义需要)。
- 回归锁:updater 测试的 rsync stub 改为真实语义(文件+尾斜杠必报错),
  任何人加回尾斜杠测试立刻红。

## [2.4.0] - 2026-10-23

### 新增
- **菜单栏常驻图标**:Mac 屏幕上方状态栏出现「词」图标——App 正在运行的可见指示。
  菜单提供:召唤/隐藏小词灵、换一组词、记忆复习本、打开控制面板、检查更新/一键更新
  (检测到新版本时高亮)、退出 WordPaper。小词灵 ✕ 关闭后不再只能重启 App,从菜单栏
  一键召回。
- **一键更新直通菜单栏**:菜单栏更新与网页「支持与反馈」的一键更新走同一条
  GitHub Releases 下载 → SHA256 校验 → 挂载 → rsync 链路,无需登录浏览器。
- **服务生命周期守护**:伴侣跟随主服务退出(server 死 → 伴侣数秒内跟随,菜单栏
  图标随 App 一同消失);launcher 以 server 为 wait 对象,更新后服务链自动重启。
  彻底消灭「看不见的后台实例」与「点了更新没反应」。

### 修复
- **应用内更新重启链断裂**(「一键更新后没有反应」的根因):launcher 原本 wait
  伴侣进程,但更新只重启主服务,重启旗标永远没人处理。现改为 wait server + 伴侣
  follow-server + 15s 收尾强杀,更新完成后全链自动重启到新版本。
- 网页更新轮询在服务重启期间持续重连,新版本上线后自动刷新页面,不用手动 F5。
- 版本闸门从「按端口扫」改为「按进程命令行扫」:旧实例端口漂移后也能被新包清理
  (真实事故:smoke 测试遗留实例漂到 8775 口烧了 17 小时 CPU)。
- launcher 探活 curl 加 3s 超时,僵死服务不再挂死启动流程。
- 更新发现时顶栏出现「● 新版本」徽标(印泥红脉冲),点击直达一键更新;
  「重新下载安装」旧文案改为指向应用内更新。
- 测试脚本不再钉死具体版本号(VERSION 前进时不再误报)。

## [2.2.2] - 2026-10-19

### 修复
- macOS 壁纸刷新改为原位复用固定文件,避免「系统设置 → 墙纸 → 你的照片」不断新增重复条目。
- 壁纸与小词灵渲染串行执行,连续点词合并更新,定时刷新原位更新小窗,减少闪烁和重复渲染。
- 壁纸读写使用系统自带的 JXA/AppKit,无需安装 Swift 或 Xcode 命令行工具。
- Intel 完整包的内置运行时文件名与启动器保持一致,确保无需下载即可离线启动。
- 清理壁纸渲染与 OCR 临时文件,减少磁盘占用。

### 优化
- 预览、主题切换和拖拽动效更流畅,点词即可调整排版,背景照片支持拖动取景。
- 超大背景照片最长边压缩至 2560 像素,减少保存和同步开销。
- 桌面伴侣统一从预览上方的小词灵入口启用或下载,网页实时壁纸入口移至预览工具栏。

## [2.2.1] - 2026-09-18

### 修复
- **SIGTERM 关停永久挂起**:`checkForUpdate` 直连 GitHub 的 DNS 查询在被污染/无代理网络下可永不返回
  (`req.destroy()` 无法撤销线程池中的 `getaddrinfo`),而 `process.exit` 会等 libuv 线程池排空,
  导致退出被永久阻塞、launchd 重启杀不动进程。`shutdown` 改为 `hardExit`:最多等线程池 3s,
  超时则自我 `SIGKILL`,保证 SIGTERM 语义(详见 `docs/adr/0003-hard-exit-shutdown.md`)。

### 新增
- 补全开源社区文件:LICENSE(MIT)、CONTRIBUTING、SECURITY、CHANGELOG、ADR 目录
- GitHub Actions CI:Node 22/24 矩阵测试 + Python 脚本编译检查

## [2.2.0] - 2026-08-24

### 新增
- 开机自启伴侣(Wallpaper-Engine 式):plist 注入 `WORDPAPER_COMPANION_AUTOSTART=1`,
  server 监听后自动派生 + 60s 看门狗探活重拉,整机开关 `companion-config.json` 的 `autoStart`
- Liquid Glass 默认主题,壁纸默认 pearl 主题

## [2.1.x] - 2026-08

- 2.1.5:新增法语/西班牙语词库
- 2.1.4:同机多账号共享桌面小词灵;GitHub 开源链接
- 2.1.3:统一 SVG 图标体系;模块隐藏/恢复;平滑拖拽;伴侣布局同步修复
- 2.1.2:记忆本分区大白话标注(还在记 vs 已经记住)
- 2.1.1:私有网络配对——LAN/Tailscale/mDNS 允许 http 直连主账号

## [2.0.x] - 2026-08

- 主账号镜像(卫星模式):另一台 Mac 直接共用主账号,离线缓存 + 补推
- WordPaper.app + DMG 三种分发包(Apple Silicon / Intel / Slim 国内加速版)
- 桌面伴侣 v2:自更新、UI 主题、性能工具

---

更早历史见 `git log`。
