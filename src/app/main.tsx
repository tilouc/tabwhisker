import '@fontsource-variable/bricolage-grotesque/opsz.css';
import '@fontsource-variable/host-grotesk';
import '@fontsource-variable/host-grotesk/wght-italic.css';
import '@fontsource-variable/spline-sans-mono';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import './index.css';
import { bootOffscreenMic } from './offscreen-mic';

const isTopLevelOffscreenMic = (() => {
  try {
    return (
      typeof window !== 'undefined' &&
      window.top === window &&
      new URLSearchParams(window.location.search).get('offscreen') === 'mic'
    );
  } catch {
    return false;
  }
})();

if (isTopLevelOffscreenMic) {
  bootOffscreenMic();
} else {
  const host = document.getElementById('root');
  if (host) {
    createRoot(host).render(
      <StrictMode>
        <App />
      </StrictMode>,
    );
  }
}
