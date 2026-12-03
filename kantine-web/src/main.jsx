import React from 'react';
import ReactDOM from 'react-dom/client';
import AdminPanel from './AdminPanel';
import KasseView from './components/KasseView';
import './index.css';

const isKasse = window.location.pathname === '/kasse';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {isKasse ? <KasseView /> : <AdminPanel />}
  </React.StrictMode>
);
