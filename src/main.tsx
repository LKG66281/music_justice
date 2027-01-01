import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { installApiOriginFetchBridge } from './lib/apiOrigin.ts';
import './index.css';

installApiOriginFetchBridge();

createRoot(document.getElementById('root')!).render(
  <AuthProvider>
    <App />
  </AuthProvider>
);
