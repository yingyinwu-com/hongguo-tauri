# 项目 AI 协作规则（hongguo-tauri）

## 当前已发布版本（多会话防重必读）
- **最新已发布版本**：`v1.0.4`（2026-12-23，替代 `v1.0.3`、`v1.0.2`、`v1.0.1`、`v1.0.0`、`v0.2.7`、`v0.2.9`）
- **发版前必查**：新会话发版前先核对本节与远端 `git ls-remote --tags origin`，**每次发布新版本后必须同步更新本节版本号与发布日期**，避免多会话开发撞号。

## 发版与本地便携版规则
- **每次修改代码后或正式更新版本时，必须同步更新本地便携版**：遵循全局规则，构建完成后**只在 `dist-release/` 保留唯一一份最新 `hongguo.exe`**，并清理 `src-tauri/target/` 等编译中间缓存（除非用户单独指定多版本/压缩包）。
- **严禁删除 `dist-release/.data` 与 `dist-release/.tools`**：更新本地便携版时**禁止清空整个 `dist-release/` 目录**，仅覆盖 `dist-release/hongguo.exe`，完整保留用户的本地配置与工具目录。
- 若存在正在运行的 `hongguo.exe` 导致覆盖失败，先提示或结束进程后再重新构建。

## GitHub 认证与自动化规则
- 推送代码、管理标签或调用 GitHub REST API 时，优先从项目根目录 `.env` 读取 `GITHUB_TOKEN`（与 `GITHUB_REPO`）；严禁将 `.env` 提交到 Git 或在日志/回复中输出明文 Token。
- 推送 `v*` 标签（如 `v1.0.4`）后自动触发 `.github/workflows/release.yml` 构建全平台桌面端、Android（ARM64 APK）与 iOS（无签名 IPA）并挂载至 Release。
