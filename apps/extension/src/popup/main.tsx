import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

function PopupApp() {
  return <main>Tessera</main>;
}

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <PopupApp />
    </StrictMode>,
  );
}
