import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyTheme, getStoredTheme } from '@tessera/core';

import '../styles/theme.css';
import { SidePanelApp } from './SidePanelApp.js';

applyTheme(getStoredTheme());

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <SidePanelApp />
    </StrictMode>,
  );
}
