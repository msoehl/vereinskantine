import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    outDir: '../Backend/frontend',
    emptyOutDir: true,
  },
  server: {
    port: 3000,
    proxy: {
      '/products':     'http://localhost:8000',
      '/users':        'http://localhost:8000',
      '/transactions': 'http://localhost:8000',
      '/transaction':  'http://localhost:8000',
      '/categories':   'http://localhost:8000',
      '/settings':     'http://localhost:8000',
      '/env':          'http://localhost:8000',
      '/heartbeat':    'http://localhost:8000',
      '/logs':         'http://localhost:8000',
      '/status':       'http://localhost:8000',
      '/import-users': 'http://localhost:8000',
      '/sync':         'http://localhost:8000',
      '/create_guest':   'http://localhost:8000',
      '/login':          'http://localhost:8000',
      '/admin':          'http://localhost:8000',
      '/freigetraenke':  'http://localhost:8000',
      '/kasse':          'http://localhost:8000',
      '/lock':           'http://localhost:8000',
      '/product-images': 'http://localhost:8000',
      '/tagesabschluss': 'http://localhost:8000',
      '/setup':          'http://localhost:8000',
      '/logout':         'http://localhost:8000',
      '/rfid':           'http://localhost:8000',
      '/ean':            'http://localhost:8000',
      '/sumup':          'http://localhost:8000',
      '/aircraft':       'http://localhost:8000',
      '/fuel-':          'http://localhost:8000',
      '/vouchers':       'http://localhost:8000',
      '/voucher-templates': 'http://localhost:8000',
      '/leaderboard':    'http://localhost:8000',
      '/report':         'http://localhost:8000',
      '/vereinsflieger': 'http://localhost:8000',
      '/events':         'http://localhost:8000',
      '/fest-api':       'http://localhost:8000',
      '/tank-api':       'http://localhost:8000',
      '/fuel-phone':     'http://localhost:8000',
      '/logo-icon.svg':  'http://localhost:8000',
      '/ws':             { target: 'ws://localhost:8000', ws: true },
    },
  },
});
