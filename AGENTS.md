# 项目 AI 协作规则（hongguo-tauri）

## 发版与本地便携版规则
- **每次修改代码后或正式更新版本时，必须同步更新本地便携版**：完成功能修改/修复，或升级 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`latest.json` 并发布新版本（`v*` tag）时，直接在本地执行 `npm run tauri:build`（`tauri build --no-bundle`），将 `src-tauri/target/release/hongguo.exe` 更新至最新并汇报文件体积与编译结果。
- 若存在正在运行的 `hongguo.exe` 导致覆盖失败，先提示或结束进程后再重新构建。

## GitHub 认证与自动化规则
- 推送代码、管理标签或调用 GitHub REST API 时，优先从项目根目录 `.env` 读取 `GITHUB_TOKEN`（与 `GITHUB_REPO`）；严禁将 `.env` 提交到 Git 或在日志/回复中输出明文 Token。
- 推送 `v*` 标签（如 `v0.2.6`）后自动触发 `.github/workflows/release.yml` 构建全平台桌面端、Android（ARM64 APK）与 iOS（无签名 IPA）并挂载至 Release。
