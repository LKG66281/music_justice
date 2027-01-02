import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { AuthProvider } from './context/AuthContext.tsx';
import { installApiOriginFetchBridge, isCapacitorNativeOrigin } from './lib/apiOrigin.ts';
import './index.css';

installApiOriginFetchBridge();
if (typeof document !== 'undefined' && isCapacitorNativeOrigin()) {
  document.documentElement.dataset.nativeAndroid = 'true';
}

createRoot(document.getElementById('root')!).render(
  <AuthProvider>
    <App />
  </AuthProvider>
);
