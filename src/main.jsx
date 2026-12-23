import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { isTvMode } from './lib/nativePlayer';
import './index.css';

const TvApp = lazy(() => import('./tv/TvApp.jsx'));
const tvMode = isTvMode();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {tvMode ? (
      <Suspense
        fallback={
          <div className="fixed inset-0 flex items-center justify-center bg-zinc-950 text-lg text-zinc-300">
            正在进入 TV 影院模式...
          </div>
        }
      >
        <TvApp />
      </Suspense>
    ) : (
      <App />
    )}
  </React.StrictMode>
);
