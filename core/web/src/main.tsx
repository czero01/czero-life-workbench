import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import './styles/base.css';
import './styles/v2-cabins.css';
import './styles/vault.css';
import './styles/sync.css';
import './styles/studio.css';
import './styles/jarvis.css';
import './styles/voice.css';
import './styles/mobile.css';
import './styles/mobile-cabins.css';
import './styles/sidebar.css';
import './styles/settings.css';

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
