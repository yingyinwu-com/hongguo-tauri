// 桌面端 Tauri 原生置顶迷你画中画控制模块
// 仅在桌面 Tauri 环境生效；移动端与 Web 仍走浏览器原生 requestPictureInPicture。

const DEFAULT_MIN_WIDTH = 900;
const DEFAULT_MIN_HEIGHT = 600;
const PIP_MIN_WIDTH = 220;
const PIP_MIN_HEIGHT = 160;
const PIP_EDGE_MARGIN = 24;

let activeSnapshot = null;
let transitioning = false;

export function isDesktopTauri() {
  if (typeof window === 'undefined' || !window.__TAURI_INTERNALS__) return false;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return !/Android|iPhone|iPad|iPod/i.test(ua);
}

export function isDesktopPipActive() {
  return Boolean(activeSnapshot);
}

export function computePipLogicalSize(videoWidth, videoHeight, workAreaLogical) {
  const vw = Number(videoWidth);
  const vh = Number(videoHeight);
  if (!Number.isFinite(vw) || !Number.isFinite(vh) || vw <= 0 || vh <= 0) {
    return { width: 300, height: 534 };
  }

  const ratio = vw / vh;
  const maxVertHeight = Math.min(520, Math.round((workAreaLogical?.height || 800) * 0.72));

  if (ratio >= 1.1) {
    const width = 440;
    const height = Math.max(220, Math.round(width / ratio));
    return { width, height };
  }

  if (ratio > 0.85) {
    const width = 340;
    const height = Math.round(width / ratio);
    return { width, height };
  }

  let width = 288;
  let height = Math.round(width / ratio);
  if (height > maxVertHeight) {
    height = Math.max(PIP_MIN_HEIGHT, maxVertHeight);
    width = Math.max(PIP_MIN_WIDTH, Math.round(height * ratio));
  }
  return { width, height };
}

export async function enterDesktopPip({ videoWidth, videoHeight, title, pinnedBefore = false } = {}) {
  if (!isDesktopTauri()) return false;
  if (activeSnapshot || transitioning) return false;
  transitioning = true;

  let appWin = null;
  let snapshot = null;

  try {
    const [{ getCurrentWindow, currentMonitor }, { LogicalSize, PhysicalPosition }] = await Promise.all([
      import('@tauri-apps/api/window'),
      import('@tauri-apps/api/dpi'),
    ]);

    appWin = getCurrentWindow();

    if (document.fullscreenElement || document.webkitFullscreenElement) {
      const exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      await exitFn?.call(document)?.catch?.(() => {});
    }

    const [wasMaximized, wasFullscreen, innerSize, outerPosition, prevTitle] = await Promise.all([
      appWin.isMaximized().catch(() => false),
      appWin.isFullscreen().catch(() => false),
      appWin.innerSize(),
      appWin.outerPosition(),
      appWin.title().catch(() => '红果极速版'),
    ]);

    snapshot = {
      wasMaximized,
      wasFullscreen,
      innerSize,
      outerPosition,
      wasAlwaysOnTop: Boolean(pinnedBefore),
      prevTitle: prevTitle || '红果极速版',
    };

    if (wasFullscreen) {
      await appWin.setFullscreen(false);
    }
    if (wasMaximized) {
      await appWin.unmaximize();
    }

    await appWin.setMinSize(new LogicalSize(PIP_MIN_WIDTH, PIP_MIN_HEIGHT));
    await appWin.setDecorations(false);

    const [scale, monitor] = await Promise.all([
      appWin.scaleFactor().catch(() => 1),
      currentMonitor().catch(() => null),
    ]);
    const scaleFactor = Number.isFinite(scale) && scale > 0 ? scale : 1;

    const workAreaLogical = monitor?.workArea?.size
      ? {
          width: monitor.workArea.size.width / scaleFactor,
          height: monitor.workArea.size.height / scaleFactor,
        }
      : null;

    const { width, height } = computePipLogicalSize(videoWidth, videoHeight, workAreaLogical);
    await appWin.setSize(new LogicalSize(width, height));

    if (monitor?.workArea?.position && monitor?.workArea?.size) {
      const waX = monitor.workArea.position.x;
      const waY = monitor.workArea.position.y;
      const waW = monitor.workArea.size.width;
      const waH = monitor.workArea.size.height;
      const pipW = Math.round(width * scaleFactor);
      const pipH = Math.round(height * scaleFactor);
      const margin = Math.round(PIP_EDGE_MARGIN * scaleFactor);
      const x = Math.max(waX, waX + waW - pipW - margin);
      const y = Math.max(waY, waY + waH - pipH - margin);
      await appWin.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
    }

    await appWin.setAlwaysOnTop(true);
    if (title) {
      await appWin.setTitle(title);
    }

    activeSnapshot = snapshot;
    return true;
  } catch (err) {
    if (appWin && snapshot) {
      try {
        const { LogicalSize } = await import('@tauri-apps/api/dpi');
        await appWin.setAlwaysOnTop(snapshot.wasAlwaysOnTop).catch(() => {});
        await appWin.setDecorations(true).catch(() => {});
        await appWin.setMinSize(new LogicalSize(DEFAULT_MIN_WIDTH, DEFAULT_MIN_HEIGHT)).catch(() => {});
        if (snapshot.wasMaximized) {
          await appWin.setSize(snapshot.innerSize).catch(() => {});
          await appWin.maximize().catch(() => {});
        } else {
          await appWin.setSize(snapshot.innerSize).catch(() => {});
          await appWin.setPosition(snapshot.outerPosition).catch(() => {});
        }
        if (snapshot.wasFullscreen) {
          await appWin.setFullscreen(true).catch(() => {});
        }
        await appWin.setTitle(snapshot.prevTitle || '红果极速版').catch(() => {});
      } catch {}
    }
    throw err;
  } finally {
    transitioning = false;
  }
}

export async function updateDesktopPipTitle(title) {
  if (!isDesktopTauri() || !activeSnapshot || !title) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTitle(title);
  } catch {}
}

export async function exitDesktopPip() {
  if (!isDesktopTauri() || !activeSnapshot) return false;
  const snapshot = activeSnapshot;
  activeSnapshot = null;

  try {
    const [{ getCurrentWindow }, { LogicalSize }] = await Promise.all([
      import('@tauri-apps/api/window'),
      import('@tauri-apps/api/dpi'),
    ]);
    const appWin = getCurrentWindow();

    await appWin.setAlwaysOnTop(snapshot.wasAlwaysOnTop).catch(() => {});
    await appWin.setDecorations(true).catch(() => {});
    await appWin.setMinSize(new LogicalSize(DEFAULT_MIN_WIDTH, DEFAULT_MIN_HEIGHT)).catch(() => {});

    if (snapshot.wasMaximized) {
      await appWin.setSize(snapshot.innerSize).catch(() => {});
      await appWin.maximize().catch(() => {});
    } else {
      await appWin.setSize(snapshot.innerSize).catch(() => {});
      await appWin.setPosition(snapshot.outerPosition).catch(() => {});
    }

    if (snapshot.wasFullscreen) {
      await appWin.setFullscreen(true).catch(() => {});
    }

    await appWin.setTitle(snapshot.prevTitle || '红果极速版').catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export async function minimizeDesktopWindow() {
  if (!isDesktopTauri()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().minimize();
  } catch {}
}

export async function startDesktopWindowDrag() {
  if (!isDesktopTauri()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startDragging();
  } catch {}
}

export async function startDesktopWindowResize(direction) {
  if (!isDesktopTauri() || !direction) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().startResizeDragging(direction);
  } catch {}
}
