import React, { Component, Suspense, lazy, useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { isTvMode } from './lib/nativePlayer';
import './index.css';

const StandardApp = lazy(() => import('./App.jsx'));
const TvApp = lazy(() => import('./tv/TvApp.jsx'));

class AppErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, message: String(error?.message || error || '页面渲染异常') };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-zinc-950 p-6 text-center text-zinc-100">
          <div className="text-base font-semibold">界面遇到了一点问题</div>
          <p className="max-w-sm text-xs text-zinc-400">{this.state.message}</p>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, message: '' });
              this.props.onRecover?.();
            }}
            className="rounded-lg bg-rose-500 px-5 py-2 text-xs font-medium text-white hover:bg-rose-400"
          >
            恢复界面
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

function RootShell() {
  const [tvMode, setTvMode] = useState(() => isTvMode());
  const [resetKey, setResetKey] = useState(0);

  useEffect(() => {
    const onTvChange = (e) => {
      const next = typeof e?.detail === 'boolean' ? e.detail : isTvMode();
      setTvMode(next);
    };
    window.addEventListener('hg-tv-mode-change', onTvChange);
    return () => window.removeEventListener('hg-tv-mode-change', onTvChange);
  }, []);

  return (
    <AppErrorBoundary onRecover={() => setResetKey((k) => k + 1)}>
      <Suspense
        fallback={
          tvMode ? (
            <div className="fixed inset-0 flex items-center justify-center bg-zinc-950 text-lg text-zinc-300">
              正在进入 TV 影院模式...
            </div>
          ) : (
            <div className="fixed inset-0 bg-background" />
          )
        }
      >
        {tvMode ? <TvApp key={`tv-${resetKey}`} /> : <StandardApp key={`std-${resetKey}`} />}
      </Suspense>
    </AppErrorBoundary>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootShell />
  </React.StrictMode>
);
