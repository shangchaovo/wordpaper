# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

**WordPaper**（原「每日壁纸」，当前版本 **`v2.7.14`**）— 详细架构地图、安全/隐私边界、前端渲染与动效约定、macOS JXA/ObjC 避坑手册、多文件触点表及发布/签名契约请直接阅读唯一详细真源 **[`AGENTS.md`](AGENTS.md)**（不再双份维护）。

## 核心速查

- **零构建前端**：经典 IIFE 脚本（非 ESM），仅 2 套官方主题（`Liquid` 浅色 / `暗夜` 墨璃）；修改前端脚本/样式须递增 `index.html` 的 `?v=`。
- **单一真源**：
  - 载荷与根 HTML 清单：`lib/payload-manifest.json`
  - 版本一致性检查与发版：`python3 scripts/bump_version.py --check` / `python3 scripts/bump_version.py <X.Y.Z> [--bump-assets <stamp>]`
- **本机无损热更（Mode A）**：`./scripts/dev_deploy_local.sh`（写包外 `~/Library/Application Support/WordPaper/payload`，冻结 `.app` `CDHash` 与 TCC 权限）；**严禁**无故改动 `scripts/native_app.m`、`scripts/macos-launcher.sh`、`scripts/*.swift` 与 `Info.plist` 生成逻辑。
- **常用测试**：
  ```bash
  npm test                                 # 全量核心回归
  node scripts/test_payload_manifest.js    # 载荷清单与版本真源校验
  node scripts/test_media_channels.js      # 三频道小说/播客/Shazam 回归
  python3 scripts/e2e.py                   # Playwright 全链路端到端测试
  ```
