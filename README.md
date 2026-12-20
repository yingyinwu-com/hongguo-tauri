# 红果短剧 · 极速桌面版

跨平台短剧桌面播放器（支持 **Windows / macOS / Linux**），体积小巧、启动迅速，基于 [Tauri 2](https://tauri.app/) + Rust + React 18 + Tailwind CSS 构建。

## 致谢与衍生说明

本项目基于开源仓库 **[jackotom/hongguo-drama](https://github.com/jackotom/hongguo-drama/)** 二次开发并重构，移植与对齐了其公开片单、App 搜索/全集取源、CENC-AES-CTR 分集解密、西饭/河马多源聚合以及官方分时弹幕与评论协议。

## 核心特性

- **多源聚合**：支持红果短剧、西饭短剧、河马短剧目录浏览、多源并发搜索（单源异常不影响其他源）。
- **全集播放与自动解密**：内置纯 Rust CENC-AES-CTR 解密与本地回环 HTTP Range 流代理，支持全集直连播放、倍速、自动连播、断点续播、画面模式（按剧记忆）、画中画与置顶小窗。
- **弹幕与评论**：接入官方分时时间轴弹幕与本集公开评论，支持开关、透明度、字号与本机屏蔽词过滤。
- **追剧与下载**：本机收藏一键检查更新（新增集数角标与疑似续作提示）；支持批量下载、自动解密落盘、FFmpeg 无损合并整剧 MP4 与 HEVC → H.264 兼容转码缓存。
- **现代界面**：深色影院 / 极简浅色 / 护眼墨水 / 跟随系统四套主题，毛玻璃侧栏与顶栏，发现热播前三自动轮播横幅，搜索页热门词与实时排行。

## 跨平台支持说明

- **Windows**：已完整验证，独立可执行文件约 `5.9 MB`，支持在「设置」中一键按需下载 FFmpeg。
- **macOS / Linux**：代码已做好平台条件编译兼容，可通过 GitHub Actions（`.github/workflows/release.yml`）自动构建 macOS `.dmg` 与 Linux `.AppImage` / `.deb`。非 Windows 环境下，如需 HEVC 转码或合并整剧，请通过包管理器安装系统 FFmpeg（如 `brew install ffmpeg` 或 `sudo apt install ffmpeg`）。

## 本地开发

```bash
npm install
npm run dev          # 浏览器开发预览（内置开发代理）
npm run tauri:dev    # 启动桌面客户端调试
npm run tauri:build  # 构建当前平台安装包
```

## 开源许可与声明

本项目仅用于技术学习与交流，不内置任何付费绕过或中转服务器；所有片源、评论与弹幕均直接来自对应公开接口。请遵守相关平台服务条款与版权规定。
