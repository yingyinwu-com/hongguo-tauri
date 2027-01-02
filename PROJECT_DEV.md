# hongguo-tauri 开发与维护文档

## 1. 项目概览
- **应用名称**：红果极速版（`hongguo`）
- **应用标识**：`com.hongguo.tauri`
- **当前已发布版本**：`v1.3.0`（2027-01-02，以 `AGENTS.md` 与远端 Tag `git ls-remote --tags origin` 为准）
- **技术栈**：Tauri v2 + Rust + React 18 + Vite 5 + Tailwind CSS 3 + `lucide-react`
- **支持平台**：Windows / macOS / Linux / Android（ARM64 / ARMv7）/ iOS（无签名 IPA）

## 2. 目录结构
- `src/`：前端界面与交互逻辑
  - `src/pages/PlayerModal.jsx`：影院播放器与桌面端原生置顶迷你画中画
  - `src/lib/desktopPip.js`：桌面端 Tauri 主窗口迷你画中画状态快照、比例计算、拖拽/缩放/恢复封装
- `src-tauri/`：Tauri v2 Rust 后端
  - `src-tauri/tauri.conf.json`：窗口默认配置（`minWidth: 900, minHeight: 600`）与打包配置
  - `src-tauri/capabilities/default.json`：主窗口权限声明（含画中画所需的置顶、无边框、尺寸、位置、标题、拖拽与缩放权限）
  - `src-tauri/src/`：流式解密代理、检索、播放、账户、DLNA 投屏、HEVC 检测、热更新等模块
- `dist-release/`：Windows 本地便携版输出目录
  - 仅保留唯一一份最新 `hongguo.exe`
  - **严禁删除 `dist-release/.data` 与 `dist-release/.tools`**（本地配置与工具目录）

## 3. 环境变量键名（严禁写入明文值）
本地 `.env` 仅用于自动化脚本与仓库管理，禁止提交 Git：
- `GITHUB_TOKEN`
- `GITHUB_REPO`

GitHub Actions Secrets（Android 正式固定签名必配，防止每次发版签名不一致导致必须卸载重装）：
- `ANDROID_KEYSTORE_BASE64`（`.keystore` 文件的 Base64 编码）
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`（缺省 `hongguo`）
- `ANDROID_KEY_PASSWORD`（缺省同 `ANDROID_KEYSTORE_PASSWORD`）

## 4. 本地构建与便携版更新规范
1. 前端构建校验：`npm run build`
2. Rust 与权限 schema 校验：`cd src-tauri; cargo check`
3. 构建 Windows Release 便携版：`npm run tauri:build`
4. 更新本地便携版：
   - 若检测到运行中的 `hongguo.exe`，先结束旧进程。
   - 仅覆盖 `dist-release/hongguo.exe`（严禁清空 `dist-release/` 或删除 `.data` / `.tools`）。
   - 校验文件大小与时间戳确认覆盖成功后，清理 `src-tauri/target/` 编译中间缓存。
5. 未经用户明确确认，严禁自动执行 `git push`、打 tag 或发布 Release。

## 5. 更新日志

### 2027-01-02（`v1.3.0` 正式发版）
- 已将 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`latest.json`、`README.md`、`AGENTS.md` 统一升级至 `1.3.0`。
- 已在本机生成永久 Android PKCS#12 Release Keystore 并保存至 `%APPDATA%\com.hongguo.tauri\release-signing\hongguo-release.keystore`（证书与 Secrets 键值存放在同目录 `github-secrets.txt`，未入库、未明文输出）。
- 已通过 GitHub REST API（libsodium SealedBox 加密）将 4 项 Android 永久签名 Secrets（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`）写入仓库 Actions Secrets，并推送 `main` 与 `v1.3.0` tag 触发全平台自动构建发布。

### 2027-01-02（本地未发版 · Android 固定签名与 5 项上游优化）
- **解决 Android 更新签名不一致（`.github/workflows/release.yml`）**：
  - 改用 GitHub Actions Secrets 中的固定永久 release keystore 执行统一 `zipalign` + `apksigner` 签名。
  - 正式 tag 构建若缺少 `ANDROID_KEYSTORE_BASE64` 直接失败拦截，杜绝再发出换签名的正式 APK；`workflow_dispatch` 测试构建保留警告回退。
  - 说明：此前由临时随机 keystore 签名的旧 APK 升级到首个固定签名版时仍需卸载旧版一次，之后所有版本均可直接覆盖安装保留数据。
- **优化 1：切集倍速 `playing + 400ms` 二次复核（`PlayerModal.jsx`、`ImmersivePage.jsx`、`TvPlayerPage.jsx`）**：防止 Safari / WKWebView / 部分 Android WebView 切集开播后将 `playbackRate` 重置回 `1.0x`。
- **优化 2：官方高清流单集签名回退与多格式 `video_model` 解析（`src-tauri/src/app_playback.rs`）**：新增 `PlayRoute::PlayerSingleA`（`install_id = ""`, `x-ss-stub = ""`）在 V5 全失败后兜底，并抽取 `decode_video_model_value` 兼容 Object / JSON 串 / Base64 JSON，补充业务码、权限与分集身份校验及单测。
- **优化 3：单文件 1–8 线程并发 Range 分块下载（`src-tauri/src/ffmpeg.rs`、`SettingsPage.jsx`、`DownloadsPage.jsx`）**：默认 4 线程并发分块并实时汇总进度，不支持 Range 或异常时自动回退单流下载。
- **优化 4：可选 NFO 元数据与本地封面导出（`src-tauri/src/ffmpeg.rs`、`SettingsPage.jsx`）**：新增 `generateNfo` 开关（默认关闭），开启后下载/合并自动写出标准 `tvshow.nfo` / `movie.nfo` 与 `poster.jpg`，方便 Emby / Jellyfin / Kodi 刮削，并补充单测。
- **优化 5：上新日历升序与完整分页 & 暂停居中图标可隐藏（`app_playback.rs`、`storage.js`、`SettingsPage.jsx`、`ImmersivePage.jsx`、`PlayerModal.jsx`）**：单日翻页上限扩至 25 页（上限 600 条）并按 `(online, release_minutes, title, id)` 升序排序；新增 `hidePauseCenterIcon` 开关方便干净截屏。
- **告警清理（`src-tauri/src/updater.rs`）**：为 `android_abi_suffix()` 添加 `#[cfg(target_os = "android")]`，消除 Windows 编译 `dead_code` 告警。

### 2027-01-02（本地未发版 · 多季缺季补全、Android 自动更新与横屏防回竖屏）
- **多季识别切换指纹缺季修复（`src-tauri/src/app_playback.rs`）**：
  - `fetch_series_seasons()` 不再在 `/reading/bookapi/plan/` 返回 `> 1` 季时提前退出，改为与第 1 页搜索、联想词并集合并去重；遇到未命中、条目偏少或季号断层时自动翻页补查（最多第 5 页，连续 2 页无新增才停）并用首个分句兜底。
  - 新增会话级 `seasons_union_cache()`（上限 120 系列）与 `merge_season_item()` / `has_season_gap()`，避免切换设备指纹后已发现的季消失，并补充单元测试。
- **Android 应用内自动更新（`latest.json`、`src-tauri/src/updater.rs`、`scripts/patch_android_project.py`、`src/lib/nativePlayer.js`、`src/pages/SettingsPage.jsx`、`src/App.jsx`）**：
  - `latest.json` 补全 `android_arm64_url` / `android_arm32_url` 及对应三路加速镜像。
  - `updater.rs` 按平台/ABI 解析 APK 下载地址并支持兜底拼装，放开 Android 端应用内下载与 ZIP/APK 魔数校验（`PK\x03\x04`）。
  - Android 原生注入 `REQUEST_INSTALL_PACKAGES` 权限、独立 `FileProvider`（`${applicationId}.updateprovider`）与 `res/xml/update_file_paths.xml`，新增 `installApk()` 自动处理未知应用安装授权并拉起系统安装器。
  - 前端设置页支持「立即安装」并保留「手动下载」兜底链接，手机窄屏顶栏显示发现新版本号。
- **Android 横屏切集/连播自动变竖屏修复（`scripts/patch_android_project.py`、`src/lib/nativePlayer.js`、`src/pages/PlayerModal.jsx`、`src/tv/TvPlayerPage.jsx`、`src/pages/ImmersivePage.jsx`）**：
  - `NativePlayerActivity` 通过 `EXTRA_LANDSCAPE` 接收并回传 `isLandscape` 状态，切集与连播全程透传；`MainActivity` 补全 `android:configChanges` 并在连播切集间隙保持方向，避免系统竖屏锁导致闪回竖屏。
  - 影院播放器移动端增加「横屏/竖屏」一键锁定按钮，退出伪全屏或卸载时自动恢复 `auto`。

### 2027-01-02（本地未发版 · 安卓及全端长时间播放无声修复）
- **Android 原生层加固（`scripts/patch_android_project.py`）**：
  - `MainActivity` 补充 `mediaPlaybackRequiresUserGesture = false`，允许自动连播有声播放。
  - 新增 `getMediaVolume()` / `setMediaVolume()`（对齐系统 `STREAM_MUSIC` 硬件音量）、`requestAudioFocus()` / `abandonWebAudioFocus()`（启动 `NativePlayerActivity` 与销毁前释放焦点，防抢占）及 `setKeepScreenOn()`（竖屏播放常亮防熄屏断流）。
  - `NativePlayerActivity`（Media3 ExoPlayer）启用 `DefaultRenderersFactory.setEnableDecoderFallback(true)`，显式校准 `exo.volume = 1.0f`（含抑制解除、开始播放与 `onResume` 恢复），触摸音量滑动改用四舍五入防归零，遇到 `ERROR_CODE_AUDIO_TRACK_INIT_FAILED` / `ERROR_CODE_AUDIO_TRACK_WRITE_FAILED` / `ERROR_CODE_DECODER_INIT_FAILED` 自动释放并在 220ms 后按原进度重建恢复（最多 2 次）。
- **前端桥接与全端播放器修复（`src/lib/nativePlayer.js`、`src/pages/PlayerModal.jsx`、`src/pages/ImmersivePage.jsx`、`src/tv/TvPlayerPage.jsx`）**：
  - 隔离用户静音意图（`userMutedRef`），修复 `onVolumeChange` + `onLoadedMetadata` 静音锁死环（异常静音在 2s 窗口内自动自愈，不再污染 React 状态）。
  - 移动端启动强制以有声状态起播且不将音量 `0` 持久化至 `localStorage`；Android 右滑手势直接调节系统媒体音量，iOS 跳过只读软件音量修改。
  - Android 原生硬解连播时通过 `nativePlaybackActive` 阻止后台 WebView `<video>` 挂载 `src` 抢占 `AudioFocus`。
  - 移动端长时间连续切集定期重建 `<video>`（影院每 8 集 / 沉浸刷剧每 10 次）回收 `AudioTrack` / `MediaCodec` 句柄；桌面端 `key` 恒为 `0`，保持全屏与迷你画中画无缝切集。
  - 全端补充 `onPlaying` / `onSeeked` / `visibilitychange` / `focus` 音频恢复与倍速重申。

### 2027-01-02（本地未发版 · 桌面端置顶迷你画中画）
- **桌面端置顶迷你画中画（方案 A）**：
  - 替代 Windows WebView2 原生 `video.requestPictureInPicture()`，彻底消除顶栏强制显示的 `tauri.localhost` 域名与任务栏默认蓝色窗口图标。
  - 新增 `src/lib/desktopPip.js`，保存并还原进入画中画前的窗口最大化、全屏、尺寸、位置、置顶状态与标题；进入前自动解除最大化/全屏并调小最小窗口尺寸（`220×160`），退出后恢复 `900×600`。
  - 在 `src-tauri/capabilities/default.json` 补充窗口控制权限：`set-always-on-top`、`set-decorations`、`set-size`、`set-min-size`、`set-position`、`set-title`、`maximize`、`unmaximize`、`minimize`、`set-fullscreen`、`start-dragging`、`start-resize-dragging`、`close`。
  - 在 `src/pages/PlayerModal.jsx` 实现无边框置顶迷你画中画 UI：悬停显示应用图标与真实剧名/集数标题、最小化/返回主窗口/关闭按钮、视频区防误触拖拽与单击暂停/双击还原、中央播控、底栏进度条与常用按钮、四边四角隐形缩放手柄。
  - Web 与移动端继续回退使用原生 `requestPictureInPicture()`。
