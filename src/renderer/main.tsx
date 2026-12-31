import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import type { DocumentSeed } from '../main/sysexdb/catalog';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('root element not found');

const root = createRoot(container);
function render(bank?: DocumentSeed): void {
  root.render(
    <React.StrictMode>
      <App bank={bank} />
    </React.StrictMode>,
  );
}

// Fetch once before mounting. StrictMode must not consume the one-shot handoff twice.
if (window.bankDocument) {
  void window.bankDocument
    .load()
    .then(render)
    .catch(() => window.close());
} else if (window.api) {
  render();
}
