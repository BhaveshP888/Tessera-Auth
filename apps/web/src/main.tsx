import React from 'react';
import ReactDOM from 'react-dom/client';
import { parseMosaicUrlPath } from '@tessera/core';
import './index.css';

const bootstrap = async () => {
  const rootElement = document.getElementById('root');
  if (!rootElement) return;

  // Standalone unlisted Mosaic viewer: skip IndexedDB, auth, sync engine, and SW.
  const mosaicId = parseMosaicUrlPath(window.location.pathname);
  if (mosaicId) {
    const { MosaicViewer } = await import('./components/MosaicViewer.js');
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <MosaicViewer mosaicId={mosaicId} />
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
      <App />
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
