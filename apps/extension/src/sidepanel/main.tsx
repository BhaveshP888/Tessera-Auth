import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../styles/theme.css';
import { SidePanelApp } from './SidePanelApp.js';

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <SidePanelApp />
    </StrictMode>,
  );
}
