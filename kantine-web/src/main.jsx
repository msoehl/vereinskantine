import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import MaintenanceGate from './components/MaintenanceGate';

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
const Terminal = TERMINALS[window.location.pathname.replace(/\/+$/, '')];
const Page = Terminal || AdminPanel;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Suspense fallback={null}>
      {Terminal ? <MaintenanceGate><Page /></MaintenanceGate> : <Page />}
    </Suspense>
  </React.StrictMode>
);
