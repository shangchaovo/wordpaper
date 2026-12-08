<div align="center">

# WordPaper · 每日壁纸 v2.7

**把单词、双语小说和 Apple 播客逐词字幕铺进 macOS 动态桌面壁纸，让原装像素派大星陪你无痛背词与练听力。**

[![Latest Release](https://img.shields.io/badge/Release-v2.7.1-0A84FF?style=flat-square&logo=apple)](https://github.com/shangchaovo/wordpaper/releases/latest)
[![macOS Universal](https://img.shields.io/badge/macOS_13+-Apple_Silicon_%26_Intel-111827?style=flat-square&logo=macos)](https://github.com/shangchaovo/wordpaper/releases/latest)
[![Bundled Runtime](https://img.shields.io/badge/Zero_Install-Node_24_%2B_Edge_TTS_%2B_ShazamKit-17503F?style=flat-square)](#安装与一键升级)
[![Live Showcase](https://img.shields.io/badge/Live_Demo-wordpaper.pages.dev-6366F1?style=flat-square&logo=cloudflare)](https://wordpaper.pages.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square)](LICENSE)

[**立即下载 Mac 版 (DMG)**](https://github.com/shangchaovo/wordpaper/releases/latest) · [**在线实机大片与交互工作台**](https://wordpaper.pages.dev/) · [**账号模型接入**](docs/MODEL-API.md) · [**宽容复习算法**](docs/REVIEW-POLICY.md) · [**更新日志**](CHANGELOG.md)

</div>

---

### ⚡ 一键下载与在线体验（v2.7.1 正式版）

| 版本 / 入口 | 适用设备 | 说明与直链 |
| :--- | :--- | :--- |
| **Apple Silicon 完整版** | M1 / M2 / M3 / M4 Mac | [**WordPaper-macOS-AppleSilicon.dmg**](https://github.com/shangchaovo/wordpaper/releases/latest/download/WordPaper-macOS-AppleSilicon.dmg) — 零依赖开箱即用，内置 Node 24、离线四音色语音环境与原生 `ShazamKit` 播客对齐引擎 |
| **Intel 完整版** | Intel 芯片 Mac | [**WordPaper-macOS-Intel.dmg**](https://github.com/shangchaovo/wordpaper/releases/latest/download/WordPaper-macOS-Intel.dmg) — 内置 x86_64 Node 24、离线语音环境与通用架构原生组件 |
| **Slim 国内加速版** | 任意架构 Mac（推荐慢网速） | [**WordPaper-macOS-Slim.dmg**](https://github.com/shangchaovo/wordpaper/releases/latest/download/WordPaper-macOS-Slim.dmg) — 包体更轻，内置双架构语音与原生工具；首次打开自动走国内镜像拉取 Node 运行时并做 SHA-256 校验 |
| **在线大片与网页工作台** | macOS / Windows / Linux 浏览器 | [**wordpaper.pages.dev**](https://wordpaper.pages.dev/) — 在线观看 1080p 实机五幕大片、直接试玩三栏壁纸排版与预览导出（镜像：[GitHub Pages](https://shangchaovo.github.io/wordpaper/)） |

> 已安装 **v2.6.2 及以上版本** 的 Mac 用户，直接点击菜单栏「词」图标或工作台右上角的 **「检查更新 → 一键更新」** 即可应用内静默升级到 **v2.7.1**（内置规范 Bundle 代码签名与包外 `payload/` `CDHash` 无损热更新机制：授权一次「完全磁盘访问权限」后，日常功能热更新不再破坏 TCC 授权，学习记录与本地数据库完整保留）。

---

## 🎬 1. 30 秒真机工作流实录（五幕完整演示）

[![观看 WordPaper v2.7 1080p 完整实机工作流大片](docs/media/wordpaper-v27-film-preview.webp)](https://wordpaper.pages.dev/#landing-film)

<p align="center">
  <sub>▲ 实机录制自动循环预览（点击画面跳转交互章节播放器） · 📺 <a href="https://wordpaper.pages.dev/assets/video/wordpaper-app-film.mp4"><b>打开 1080p 高清原片 MP4</b></a> · 📦 <a href="https://github.com/shangchaovo/wordpaper/releases/download/companion-v2.7.0/wordpaper-app-film.mp4"><b>GitHub Release 视频直链</b></a></sub>
</p>

从前的 WordPaper 只是一张静态背词壁纸；**v2.7** 将整块 Mac 桌面升级为 **「零打扰多模态语言浸润层」**：

1. **`00:00` 液态玻璃三频道工作台**：在「每日单词 · 双语小说 · Apple 播客听力」三频道间一键切换，画布任意区块按住即拖。
2. **`00:06` Apple 播客一键接管 + 逐词卡拉 OK**：直连本机 Apple Podcasts 书库与官方 `.ttml` 词级时间轴，`ShazamKit` 声学指纹自动消除动态广告偏移，桌面壁纸逐词高亮跟读。
3. **`00:12` Apple Books / EPUB 双语小说壁纸**：自动扫描词书变形词命中率，AI 双语对照排入桌面，桌面悬浮条 `< 2ms` 无感翻页。
4. **`00:18` 原装像素派大星桌面伴学**：`A / S / D / F` 键盘盲答、真语音逐词嘴型同步、15 分钟摸鱼红温冒烟提醒、听播客时自动盘坐戴上像素耳机。
5. **`00:24` AI 造句精批与 8 轮宽容记忆本**：自有 API Key 接入 DeepSeek / OpenAI / Anthropic 逐句批改纠错；艾宾浩斯逾期只退 1 轮绝不清零，多台 Mac 与微信小程序实时同步。

---

## ⭐ 2. 住在桌面上的原装像素派大星（24 秒实机视频）

[![观看像素派大星 4 形态实机演示视频](docs/media/wordpaper-v27-patrick-preview.webp)](https://wordpaper.pages.dev/#landing-desktop)

<p align="center">
  <sub>▲ 像素派大星四幕实录预览 · 📺 <a href="https://wordpaper.pages.dev/assets/video/wordpaper-patrick-showcase.mp4"><b>打开 1080p 派大星实机 MP4</b></a> · 📦 <a href="https://github.com/shangchaovo/wordpaper/releases/download/companion-v2.7.0/wordpaper-patrick-showcase.mp4"><b>GitHub Release 视频直链</b></a></sub>
</p>

派大星运行在独立的无边框透明原生小窗中，**有待答词时也会自在散步、悬停才展开题卡，绝不强行抢占你正在打字的键盘焦点**：

| 形态与能力 | 实机细节 |
| :--- | :--- |
| **🎯 键盘盲答 & 真语音嘴型同步** | 轻点派大星依次朗读当前单词与英文例句；内置美音 `Aria / Guy`、英音 `Sonia / Ryan` 神经网络语音（亦支持绑定 OpenAI 兼容 `/audio/speech` 接口），按真实 `WordBoundary` 时间点逐词高亮并驱动像素嘴型随音量开合。缺例句时自动调用绑定模型生成并落库缓存。 |
| **💢 5m 委屈 / 15m 红温冒烟督学** | 持续未学习 `0–5 分钟` 悠闲散步 → `5–15 分钟` 委屈瘪嘴叹气 → `15 分钟以上` 全身红温冒蒸汽并举牌显示摸鱼计时器！锁屏、睡眠或无待学任务时自动暂停计时；完成一次真实背诵或造句立即消气归零。 |
| **🎧 坐姿 `4×4` 像素耳机 · 播客伴听** | 播放播客时自动切换为原装盘坐精灵帧 + 同 `4×4` 像素网格绘制的奶白银录音棚耳机与音符，右侧展开 `DWPodSubView` 毛玻璃双语逐词字幕卡（支持 `❚❚ / ▶` 即时暂停续播与 `✕` 折叠）；听播客期间自动挂起 SRS 抽查（`podcast-listening`），不打断听力心流。 |
| **⏰ 定时提醒 & `#pet-studio-modal` 桌宠工坊** | 到点自动弹出桌面提醒气泡（按日去重防刷屏）；打开主工作台 **「桌宠工坊」**（`#pet-studio-modal`）可导入任意自定义像素精灵图（Sprite Sheet）、自由编排点击/庆祝/委屈动作帧连招、修改督学阈值与专属台词，并支持 JSON 精灵包一键分享。 |

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-patrick-headphones.webp" alt="派大星坐姿像素录音棚耳机与双语播客悬浮字幕卡" />
      <p align="center"><sub><b>坐姿 4×4 像素耳机伴听形态</b> · <code>DWPodSubView</code> 双语逐词字幕卡 + 自动延后抽查</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-pet-studio.webp" alt="桌宠工坊自定义精灵包与动作连招编排" />
      <p align="center"><sub><b>桌宠工坊 (Pet Studio)</b> · 自定义 Sprite Sheet 导入、连招编排与 JSON 分享</sub></p>
    </td>
  </tr>
</table>

### ⌨️ 派大星键盘盲答与操控快捷键（支持全键位自定义）

单击派大星或题卡即可启用键盘控制；切回代码编辑器、聊天框或造句输入框后，按键完全交还给当前应用：

| 场景 | 默认快捷键 | 功能说明 |
| :--- | :--- | :--- |
| **背单词盲答** | `A` / `S` / `D` / `F` | 直接选择 `A / B / C / D` 四个释义选项（选项右侧实时显示键帽提示；折叠长释义首次按键先展开，再按才提交） |
| **背单词标熟** | `Delete` / `⌫` | 一键标记「已熟悉」：移出后续复习排期，完整保留历史学习次数，长按防连触 |
| **背单词切题** | `Enter` / 小键盘回车 | 下一题（未作答时跳过当前词，优先推送其他到期复习词） |
| **例句与 AI 扩展** | `←` / `→` | 切换上/下一条词典原声例句；翻到末尾可一键触发 **「AI 生成新例句」** 并永久存入本机账号词库 |
| **朗读与造句** | `Space` / `E` / `G` / `↑ ↓` | 重听当前单词与例句 / 展开或收起长释义 / 答完立刻打开 AI 造句窗 / 滚动长卡片 |
| **桌面自由走动** | `↑` `↓` `←` `→`（`Shift` 加速） | 方向键直接操控派大星在桌面八方向行走，松手即停；`Space` 暂停/恢复散步，`Enter` 唤出待背题卡 |
| **全局通用** | `Esc` / `C` / `?` / `K` | 收起卡片回到散步 / 打开 AI 自由对话窗 / 显示快捷键速查浮层 / 打开主窗口快捷键自定义面板 |

---

## 🖥 3. 三频道实时动态桌面壁纸 & AI 记忆闭环

### 3.1 液态玻璃（Liquid Glass）与暗夜墨璃（Dark Liquid）三栏工作台

- **12 本内置分级词书 + 自定义导入**：内置日语（JLPT N5、N4–N2）、英语（初中、高中、四级、六级、考研、雅思、托福、GRE）、法语高频 1155、西语高频 1400 共 12 本词书，支持 Excel / CSV / 文本粘贴与 **macOS 原生 Apple Vision 截图 OCR 导词**。
- **超低功耗多屏实时动态壁纸引擎**（`desktop-live-wallpaper.html`）：在桌面图标层下方（`kCGDesktopIconWindowLevel - 1`）以单层轻量画布统一驱动多显示器动态壁纸，5K 显示器实测内存/显存总占用控制在 **~210 MB**、静态闲置 **0% CPU**。
- **全画布自由拖拽与四套界面材质**：单词组、提醒事项、自定义标题/落款均可在预览画布上按住直拖（分数坐标自适应 1080p / 2K / 4K / 带鱼屏），内置糖果、校样、Liquid 液态玻璃、暗夜墨璃四套主题。

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-workbench-channels.webp" alt="WordPaper v2.7 液态玻璃三频道主工作台" />
      <p align="center"><sub><b>Liquid Glass 液态玻璃工作台</b> · 顶部三频道切换 + 6 词极简发丝线排版</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-workbench-dark.webp" alt="WordPaper v2.7 暗夜墨璃主题工作台" />
      <p align="center"><sub><b>Dark Liquid 暗夜墨璃工作台</b> · 深夜低眩光磨砂折射材质与墨璃壁纸联动</sub></p>
    </td>
  </tr>
</table>

### 3.2 Apple 播客原生接管 · `ShazamKit` 动态广告对齐 · 逐词卡拉 OK

很多英语播客（如 Megaphone / Spotify DAI 动态插播源）会在音频开头和中途动态插入 1–5 分钟不等的地域广告，导致时间轴与官方字幕严重错位。WordPaper v2.7 用 macOS 原生能力彻底解决了这一痛点：

- **只读直连 Apple Podcasts 书库**：安全读取本机 `MTLibrary.sqlite`（兼容 WAL 实时状态），自动匹配 `ZTRANSCRIPTIDENTIFIER` / `ZSTORETRACKID` 下的官方缓存 `.ttml` 逐词时间轴；尚未缓存字幕的单集一键通过 `podcasts://` 深链唤起 Apple 播客，检测到字幕落盘后自动调用 `MRMediaRemote`（`bin/media-pause`）静音暂停 Apple 播客并无缝接管续播。
- **原生 `ShazamKit` `±0.02s` 声学指纹对齐**：常驻轻量子进程 `bin/shazam-align`（仅占 ~6 MB 内存，闲置自动休眠）直接加载 Apple 播客缓存的 `.shazamsignature` 声学指纹，配合 302 CDN 地址钉选，在 `~38ms` 内算出当前音频相对原始无广告音轨的精确偏移，并自动识别广告时段（`adBreak`）。
- **零轮询逐词卡拉 OK 双语壁纸**：解析 `<span podcasts:unit="word">` 词级时间戳，以事件驱动词边界定时器在工作台、桌面动态壁纸与派大星耳机字幕卡三端同步逐词高亮，同时自动标出当前单集命中的目标词书核心词。

### 3.3 Apple Books / EPUB 双语小说壁纸 & `< 2ms` 桌面悬浮翻页

- **一键扫描 Apple Books 或拖入 EPUB / TXT**：支持扫描本机与 iCloud Drive 中的无 DRM Apple Books 书库，或直接把 `.epub` / `.txt` 拖入窗口。
- **词书变形词智能匹配 + 全书连续 AI 预翻译**：词形还原匹配器（`vocab-matcher`）自动识别过去式、分词、复数等变形词并在壁纸底栏高亮提示「本页命中词书词汇」；支持单页即时翻译、翻页预取与一键全书后台双语预翻译（遇超长段落自动二分重试，确保 100% 覆盖不漏译）。
- **桌面 `< 2ms` 直接翻页**：派大星旁悬浮 `DWNovelDockView` 极简翻页条，通过本地 SSE `event: novel-page` 直推桌面动态壁纸，无需切回主窗口即可在桌面上沉浸阅读。

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-podcast-karaoke.webp" alt="Apple 播客逐词卡拉 OK 双语动态壁纸与 ShazamKit 对齐" />
      <p align="center"><sub><b>Apple 播客听力频道</b> · <code>ShazamKit</code> ±0.02s 对齐 + 逐词卡拉 OK 双语字幕 + 词书命中提示</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-novel-bilingual.webp" alt="Apple Books 与 EPUB 双语小说桌面壁纸" />
      <p align="center"><sub><b>双语小说阅读频道</b> · EPUB / Apple Books 导入 + AI 双语对照 + <code>&lt; 2ms</code> 桌面翻页</sub></p>
    </td>
  </tr>
</table>

### 3.4 AI 造句精批（BYOK）& 8 轮宽容艾宾浩斯记忆本

- **自带密钥（BYOK）造句批改与错题集**：在「设置 → 模型接口」绑定 OpenAI Chat Completions 兼容接口（如 DeepSeek、OpenAI、本机 Magpie 网关）或 Anthropic Messages（点击「验证并绑定」实测连通后加密落盘，详见 [docs/MODEL-API.md](docs/MODEL-API.md)）。答完题一键造句，AI 从词义契合度、语法与地道表达给出 `1–5` 分精批及改写示范；未满分的句子自动归入「造句错题集」支持筛选、收藏与导出。
- **8 轮宽容艾宾浩斯排期（逾期仅退 1 轮，绝不清零）**：记忆周期为 `20 分钟 → 1 小时 → 9 小时 → 1 天 → 2 天 → 3 天 → 6 天 → 15 天`。每轮到期后均享有与本轮间隔成比例的宽限期；即使出差或忙碌漏背，**超过宽限期也只会温和回退 1 轮（第 1 轮保底，已记牢词永不降级）**，历史背诵与造句次数完整保留（详见 [docs/REVIEW-POLICY.md](docs/REVIEW-POLICY.md)）。
- **多端云同步与微信小程序到期提醒**：支持 Google、GitHub、邮箱验证码与纯本机游客模式；两台 Mac 登录同一云账号即可实时离线队列同步，并支持绑定微信小程序接收到期复习推送与碎片时间随手复习。

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-ai-sentence.webp" alt="AI 造句 1-5 分精批与错题集收录" />
      <p align="center"><sub><b>BYOK AI 造句精批与错题集</b> · DeepSeek / OpenAI / Anthropic 实时语法纠错与地道示范</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/v2.7.0/real-memory-srs.webp" alt="8 轮宽容艾宾浩斯记忆本与逐日学习统计" />
      <p align="center"><sub><b>8 轮宽容艾宾浩斯记忆本</b> · 宽限期保护、漏背仅退 1 轮、逐日背诵/造句明细与 CSV/JSON 导出</sub></p>
    </td>
  </tr>
</table>

---

## 🛠 4. 安装与一键升级、本地开发、云同步与自托管运维

### 安装与一键升级

1. 从 [GitHub Releases 最新版 (`v2.7.1`)](https://github.com/shangchaovo/wordpaper/releases/latest) 下载对应芯片的 `.dmg`，打开后将 **WordPaper** 拖入右侧 **Applications（应用程序）** 文件夹。
2. **首次打开未公证免费开源软件提示**：macOS 首次启动会弹出安全提示，点击弹窗中的「完成」（不要点移到废纸篓），打开 **「系统设置 → 隐私与安全性」** 拉到底部点击 **「仍要打开」**，指纹确认一次即可，此后双击直开不再拦截。
3. **完全磁盘访问权限（仅扫描 Apple Books / Apple Podcasts 书库时需要）**：`WordPaper.app` 自 `v2.7.1` 起采用规范的 Bundle 级代码签名（`cc.cd.wordpaper.companion`）与包外 `payload/` `CDHash` 无损热更新通道。首次扫描 Apple 书库/播客库时，一键跳转 `系统设置 → 隐私与安全性 → 完全磁盘访问权限` 开启一次即可长期有效（若从旧版升上来后开关已开仍提示无权限，将开关关开一次并按 `⌘Q` 重启即可）；直接拖入本地 `.epub / .txt / .mp3 / .srt` 文件无需该权限。
4. **应用内一键更新**：**v2.6.2+** 用户点击「检查更新 → 一键更新」，更新器会通过系统代理安全拉取最新正式版 `companion-vX.Y.Z` DMG，双重校验 `SHA256SUMS.txt` 与包内 `RELEASE_SHA256.json` 逐文件清单，原子替换 `MacOS/WordPaper`、`MacOS/launcher.sh`、`Resources/bin/{shazam-align,media-pause}` 及网页资源，完成后自动重启回到原工作区；中途网络异常则无损回滚并保持当前服务在线。

### 本地源码启动与无损权限热部署

需要 **Node.js `22.23.2+` 或 `Node 24`**（使用 Node 内置 `node:sqlite`，前端无打包构建器、零第三方运行时依赖）：

```bash
# 1. 启动本地 Web + API 开发服务（默认 http://localhost:8770，端口占用 fail-fast 不漂移）
npm start

# 2. 自定义持久化数据目录与端口
WORDPAPER_DATA_DIR=/absolute/persistent/path PORT=8770 npm start

# 3. 本机已安装 /Applications/WordPaper.app 时的无损 TCC 权限热部署
#    代码与原生 Swift 辅助程序同步至 ~/Library/Application Support/WordPaper/payload，
#    绝不触碰 /Applications/WordPaper.app 包签名，已授予的「完全磁盘访问权限」永久保留！
./scripts/dev_deploy_local.sh
```

- 默认 SQLite 数据库位于 `~/.wordpaper/wordpaper.sqlite`（不在源码目录内，重启或升级不丢数据）；桌面伴侣配置位于 `~/Library/Application Support/WordPaper/companion/`。
- 若需通过 `launchd` 配置开机后台常驻（不安装 DMG 的纯源码模式）：
  ```bash
  chmod +x scripts/install_macos_service.sh
  ./scripts/install_macos_service.sh
  ```

### 构建 macOS 发行包与 CI/CD 自动化发布流水线

仓库内置完整的 GitHub Actions 持续集成与 macOS 自动打包发布流水线：

- **持续集成（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）**：每次推送与 PR 自动在 Node 22 / 24 矩阵下执行全量语法检查（`server.js`、`companion.js`、`js/*.js`、`lib/**/*.js`）、核心单测与账号安全回归、三频道媒体/桌宠工坊/提醒测试、微信小程序同步测试、Playwright 浏览器回归、PostgreSQL 17 迁移测试与生产 Docker 容器健康探活。
- **macOS 官方发行包流水线（[`.github/workflows/release-macos.yml`](.github/workflows/release-macos.yml)）**：推送匹配 `companion-v*`（如 `companion-v2.7.0`）的标签或手动 `workflow_dispatch` 触发时，自动在 `macos-15` 上校验 `VERSION == package.json`，编译双架构 Universal 原生主程序（`MacOS/WordPaper`）与 Swift 原生辅助程序（`Resources/bin/shazam-align`、`Resources/bin/media-pause`），注入双架构离线语音运行时与官方校验通过的 Node `v24.19.0`，打包三款 DMG + `SHA256SUMS.txt`，通过 `WORDPAPER_SELFTEST=1` 与真实 `hdiutil + rsync` 升级回归测试后自动发布至 GitHub Releases。

本机手动完整构建命令：

```bash
python3 scripts/build_speech_runtime.py   # 构建 arm64 + x64 可搬移离线 edge-tts 语音运行时
python3 scripts/package_app.py            # 生成 AppleSilicon / Intel / Slim 三款 DMG 与 SHA256SUMS.txt
```

### 运行架构与安全边界

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ macOS 独立桌面版 WordPaper.app (Cocoa + WKWebView 主窗口)                  │
│  ├─ MacOS/launcher.sh ──> 本机 Node 主服务 (127.0.0.1:8770, SQLite + 同步) │
│  └─ MacOS/companion   ──> 桌面伴侣 (127.0.0.1:8771, 仅限本机回环)          │
│       ├─ 实时动态壁纸层 (desktop-live-wallpaper.html · 单词/小说/播客 SSE) │
│       ├─ 原装像素派大星 (JXA 原生透明窗 · 抽查/语音嘴型/耳机字幕/桌宠工坊) │
│       └─ 原生辅助引擎 (bin/shazam-align ShazamKit · bin/media-pause · OCR) │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ HTTPS (一次性设备码 + 私有 SHA-256 Verifier)
                                ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ WordPaper 云端账号与同步服务 (单端口 8770 · SQLite 或 Supabase PostgreSQL) │
│  └─ 多台 Mac 离线队列同步 · Google / GitHub / 邮箱登录 · 微信小程序联动    │
└────────────────────────────────────────────────────────────────────────────┘
```

- **双端口严格隔离**：`8770`（或动态粘滞端口）提供 Web/API；`8771` 仅绑定用户本机 `127.0.0.1` 运行桌面伴侣。公网 `public` 模式严禁启动或探测 `8771`，所有伴侣端点直接返回 `404`。
- **静态资源白名单与路径隔离**：Web 服务仅暴露白名单页面及 `css/ js/ data/ assets/` 静态资源，数据库、源码、`.git` 与伴侣私密配置均被严格拦截并做二次目录边界校验。
- **密码与会话安全**：密码采用 `crypto.scrypt` 加盐哈希；Session Token 仅在服务端保存 SHA-256 摘要；写接口强制校验 `Origin` 与 `X-CSRF-Token`。

<details>
<summary><b>展开查看：云端同步、游客模式、OAuth 登录配置与 Docker / Supabase 公网自托管指南</b></summary>

#### 1. 多台 Mac 云同步与游客模式

- **多台 Mac 共用同一云账号**：打开 WordPaper 选择 Google、GitHub 或邮箱登录，在系统浏览器核对连接码并点击「允许这台 App 同步」。桌面端采用 10 分钟有效的一次性设备码与仅本机持有的 SHA-256 Verifier 换取独立云端会话，令牌绝不进入回跳 URL。断网期间的背词、造句与设置改动自动进入本地 SQLite 事务队列，联网后按原始 revision 串行补推并智能处理字段级冲突。
- **纯本机游客模式**：登录页选择「以游客身份继续」（或「设置 → 切换为游客」），词库、背景、提醒与学习记录独立保存在本机 `guest/` 目录（网页版保存在当前浏览器 IndexedDB），不上传云端，随时可切回正式云账号且互不覆盖。
- **旧版局域网/Tailscale 配对迁移**：从旧版卫星配对升级后，旧同步会自动暂停并在断开确认时于数据目录 `recovery/` 生成完整恢复快照，数据零丢失。

#### 2. Google、GitHub 与 Resend 邮箱登录配置（自托管账号服务）

- **本机桌面 Google 登录（免公网服务器）**：在 Google Auth Platform 创建「桌面应用」OAuth 客户端，将 JSON 保存为 `~/.wordpaper/google-desktop.json`（`chmod 600`），即可在本机「账号绑定」中关联 Google 登录本机账号。
- **公网 Web Google OAuth**：创建 Web application 客户端，登记回调 `https://你的域名/api/auth/google/callback`，配置环境变量 `WORDPAPER_GOOGLE_CLIENT_ID`、`WORDPAPER_GOOGLE_CLIENT_SECRET`、`WORDPAPER_GOOGLE_REDIRECT_URI`。
- **GitHub OAuth App**：Homepage 填正式 HTTPS 域名，回调填 `https://你的域名/api/auth/github/callback`，配置 `WORDPAPER_GITHUB_CLIENT_ID`、`WORDPAPER_GITHUB_CLIENT_SECRET`、`WORDPAPER_GITHUB_REDIRECT_URI`（按 GitHub 数字 User ID 识别，用户改名不影响归属）。
- **Resend 邮箱验证码**：验证发信域名后在 `.env` 配置 `WORDPAPER_RESEND_API_KEY` 与 `WORDPAPER_EMAIL_FROM`（验证码 10 分钟有效、限 5 次尝试、60 秒发送冷却）。

#### 3. Docker 单端口公网部署与 Supabase PostgreSQL 生产存储

```bash
cp .env.example .env
# 编辑 .env 配置 WORDPAPER_PUBLIC_ORIGIN=https://wordpaper.example.com 与 TRUST_PROXY=1
docker compose up -d --build
```

- 容器仅暴露单端口 `8770` 并挂载 `/data` 持久卷（构建阶段预打包 `/companion.zip`，运行期零 Python 开销）。支持配置 `WORDPAPER_ADDITIONAL_PUBLIC_ORIGINS`（逗号分隔多 HTTPS 域名）。
- **连接 Supabase PostgreSQL**：按序执行 [`supabase/migrations/`](supabase/migrations/) 与私有背景桶 [`supabase/storage/wordpaper_backgrounds.sql`](supabase/storage/wordpaper_backgrounds.sql)，授予专用运行角色 `wordpaper_runtime`，配置：
  ```dotenv
  WORDPAPER_STORAGE_BACKEND=postgres
  WORDPAPER_DATABASE_URL=postgresql://运行账号:密码@主机:5432/postgres
  WORDPAPER_MODEL_KEY_BASE64=32字节主密钥的Base64编码
  ```
  亦可使用仓库内置 [`render.yaml`](render.yaml) 一键部署，完整快照对账与迁移流程见 [docs/POSTGRES-MIGRATION.md](docs/POSTGRES-MIGRATION.md)。

#### 4. SQLite 数据卷备份与服务器迁移

```bash
# 容器卷备份
docker compose stop
docker run --rm -v wordpaper-data:/data -v "$PWD":/backup alpine \
  sh -c 'tar czf /backup/wordpaper-data.tar.gz -C /data .'
docker compose start
```

从本机 `~/.wordpaper/wordpaper.sqlite` 导出一致性快照时，请使用 `sqlite3` `.backup()` API（避免直接拷贝遗漏 `-wal` 文件）。

</details>

### 自动化测试矩阵

```bash
npm test                                 # 全量核心回归（账号隔离/OAuth/云同步/宽容 SRS/派大星/语音/自更新）
node scripts/test_media_channels.js      # 双语小说分页、Apple TTML 逐词时间戳解析、Shazam URL 钉选与画布渲染
node scripts/test_pet_studio.js          # 桌宠工坊自定义精灵包导入导出与情绪升温阈值回归
node scripts/test_patrick_reminders.js   # 派大星定时提醒摘要、跨日去重与壁纸渲染测试
npm run test:mac                         # 原生 Cocoa 窗口、启动器复用与真实 hdiutil + rsync DMG 升级测试
python3 scripts/e2e.py                   # Playwright 73 项端到端全链路断言（独立临时端口与数据库）
```

---

## 📄 开源协议与致谢

本项目基于 [MIT License](LICENSE) 开源。内置分级词库基于开放词表 [ECDICT](https://github.com/skywind3000/ECDICT)、开放 JLPT 词表、HermitDave OpenSubtitles 词频表及 CFDICT / X2CNDICT 构建；Liquid Glass 界面边缘折射与无障碍降级遵循 Apple HIG Materials 规范并采用零依赖原生实现。
