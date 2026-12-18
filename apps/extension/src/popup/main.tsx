import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../styles/theme.css';
import { PopupApp } from './PopupApp.js';

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <PopupApp />
    </StrictMode>,
  );
}
