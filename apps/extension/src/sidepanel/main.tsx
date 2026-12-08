import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

function SidepanelApp() {
  return <main>Tessera Library</main>;
}

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <SidepanelApp />
    </StrictMode>,
  );
}
