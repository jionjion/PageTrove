import React from 'react';
import ReactDOM from 'react-dom/client';
import { ThemeRoot } from '@/components/ThemeRoot';
import App from './App';
import '../sidepanel/style.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeRoot>
      <App />
    </ThemeRoot>
  </React.StrictMode>,
);
