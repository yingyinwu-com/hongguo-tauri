import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { isTvMode } from './lib/nativePlayer';
import './index.css';

const tvMode = isTvMode();
const RootApp = tvMode ? lazy(() => import('./tv/TvApp.jsx')) : lazy(() => import('./App.jsx'));

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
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
      <RootApp />
    </Suspense>
  </React.StrictMode>
);
