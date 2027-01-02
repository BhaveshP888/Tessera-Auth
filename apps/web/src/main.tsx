import React from 'react';
import ReactDOM from 'react-dom/client';
import { parseMosaicUrlPath } from '@tessera/core';
import { ErrorBoundary, attemptChunkReloadOnce } from './components/ErrorBoundary.js';
import { MOSAICS_ENABLED } from './config/features.js';
import './index.css';

// Recover automatically once when a lazy-loaded chunk hash disappears after a deploy.
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    attemptChunkReloadOnce();
  });
}

const bootstrap = async () => {
  const rootElement = document.getElementById('root');
  if (!rootElement) return;

  // Standalone unlisted Mosaic viewer: skip IndexedDB, auth, sync engine, and SW.
  const mosaicId = MOSAICS_ENABLED ? parseMosaicUrlPath(window.location.pathname) : null;
  if (mosaicId) {
    const { MosaicViewer } = await import('./components/MosaicViewer.js');
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <ErrorBoundary variant="app">
          <MosaicViewer mosaicId={mosaicId} />
        </ErrorBoundary>
      </React.StrictMode>,
    );
    return;
  }

  // Hydrate IndexedDB into the synchronous engine cache before any store module
  // creates the LocalStoreEngine singleton.
  const { prepareWebStorage } = await import('./store/engine-runtime.js');
  await prepareWebStorage();

  const { App } = await import('./App.js');
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <ErrorBoundary variant="app">
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );

  // Register the PWA service worker for offline shell / share-target support.
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Ignore registration failures (e.g. unsupported browsers)
      });
    });
  }
};

void bootstrap();
