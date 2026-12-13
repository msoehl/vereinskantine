import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';

// Jede Seite wird erst bei Bedarf geladen, damit Pi und Handy nicht das ganze Admin-Panel holen
const TERMINALS = {
  '/kasse': lazy(() => import('./components/KasseView')),
  '/tank': lazy(() => import('./components/TankView')),
  '/gutschein': lazy(() => import('./components/GutscheinView')),
  '/fest': lazy(() => import('./components/FestView')),
  '/tanken': lazy(() => import('./components/TankPhoneView')),
  '/konto': lazy(() => import('./components/KontoView')),
};
const AdminPanel = lazy(() => import('./AdminPanel'));
const Page = TERMINALS[window.location.pathname.replace(/\/+$/, '')] || AdminPanel;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  </React.StrictMode>
);
