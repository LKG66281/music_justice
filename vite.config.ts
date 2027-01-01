import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const localFirebasePath = path.resolve(__dirname, 'firebase-applet-config.json');
  let localFirebaseConfig: Record<string, unknown> | null = null;
  if (fs.existsSync(localFirebasePath)) {
    try {
      localFirebaseConfig = JSON.parse(fs.readFileSync(localFirebasePath, 'utf8'));
    } catch {
      localFirebaseConfig = null;
    }
  }

  let pkgVersion = '1.0.0';
  try {
    const pkgRaw = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {
      version?: string;
    };
    if (pkgRaw?.version && pkgRaw.version !== '0.0.0') {
      pkgVersion = pkgRaw.version;
    }
  } catch {
    // fallback to 1.0.0
  }
  const appVersion = String(process.env.VITE_APP_VERSION || pkgVersion || '1.0.0').trim();

  return {
    define: {
      __LOCAL_FIREBASE_CONFIG__: JSON.stringify(localFirebaseConfig),
      __APP_VERSION__: JSON.stringify(appVersion),
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
