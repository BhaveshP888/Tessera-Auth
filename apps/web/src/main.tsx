import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { prepareWebStorage } from './store/engine-runtime.js';

const bootstrap = async () => {
  // Hydrate IndexedDB into the synchronous engine cache before any store module
  // creates the LocalStoreEngine singleton.
  await prepareWebStorage();

  const { App } = await import('./App.js');

  const rootElement = document.getElementById('root');
  if (rootElement) {
    ReactDOM.createRoot(rootElement).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
  }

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
