import '@fontsource-variable/bricolage-grotesque/opsz.css';
import '@fontsource-variable/host-grotesk';
import '@fontsource-variable/host-grotesk/wght-italic.css';
import '@fontsource-variable/spline-sans-mono';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import './index.css';

const host = document.getElementById('root');
if (host) {
  createRoot(host).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
