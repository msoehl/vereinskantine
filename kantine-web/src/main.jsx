import React from 'react';
import ReactDOM from 'react-dom/client';
import AdminPanel from './AdminPanel';
import KasseView from './components/KasseView';
import TankView from './components/TankView';
import GutscheinView from './components/GutscheinView';
import FestView from './components/FestView';
import TankPhoneView from './components/TankPhoneView';
import KontoView from './components/KontoView';
import './index.css';

const TERMINALS = { '/kasse': KasseView, '/tank': TankView, '/gutschein': GutscheinView, '/fest': FestView, '/tanken': TankPhoneView, '/konto': KontoView };
const Page = TERMINALS[window.location.pathname.replace(/\/+$/, '')] || AdminPanel;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <Page />
  </React.StrictMode>
);
