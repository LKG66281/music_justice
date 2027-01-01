# Android APK Build Guide (VidMate-Style On-Device Audio + Cloud Backend)

This app stays connected to your hosted Node.js/Express server (`server.ts`) and database while running YouTube audio extraction **directly on each Android phone's own IP** via `youtubedl-android` (`0.18.1`) inside a Capacitor wrapper.

## How Playback Survives YouTube Changes (Self-Healing 5-Tier Fallback)
1. **Direct non-HLS stream** resolved by your cloud server (`/api/full-audio`)
2. **HLS stream** played via `hls.js` through your server's `/api/audio-proxy`
3. **On-device Android `yt-dlp`** (`window.KovaAndroidYtDlp`) running on the user's phone IP — auto-updates from `yt-dlp` GitHub releases latest
4. **Cloud/VPS server `yt-dlp`** (`/api/ytdlp-audio`, if installed on your host with cookies)
5. **Official YouTube Embedded Player** (`PersistentYouTubeStage`) — if YouTube changes its token/signature algorithm and breaks `yt-dlp`, the app's circuit breaker automatically cools down on-device extraction for 5 minutes after 2 failures (or immediately on a signature/bot/403 error) and plays the official YouTube embed with zero stalls

### Remote Emergency Kill Switch
If YouTube pushes a breaking change and you want all installed APKs to skip on-device extraction immediately without rebuilding the APK, set this environment variable on your cloud server:
```env
DISABLE_ON_DEVICE_YTDLP=1
```
Change it back to `0` once `yt-dlp` releases an update.

---

## Step 1: Deploy Your Cloud Backend
Deploy this repository to Render, Railway, a VPS (using the included `Dockerfile`), or AI Studio so you have a permanent HTTPS server URL, e.g.:
```
https://your-music-server.onrender.com
```
If you use a custom domain or extra origins, add them to `ALLOWED_ORIGINS` (comma-separated) in your server env. Capacitor origins (`https://localhost`, `capacitor://localhost`) are already allowed.

## Step 2: Build the Android Project on Your Computer
Requirements: **Node.js 20+**, **Java 17**, and **Android Studio** (with Android SDK API 34+ installed).

1. Set your cloud server URL before building:
   - macOS / Linux:
     ```bash
     export VITE_API_BASE_URL="https://your-music-server.onrender.com"
     ```
   - Windows (PowerShell):
     ```powershell
     $env:VITE_API_BASE_URL="https://your-music-server.onrender.com"
     ```
2. Install dependencies (if not already installed):
   ```bash
   npm install
   ```
3. Initialize the Android project and inject `youtubedl-android`, `ffmpeg`, background audio service, and auto-updater:
   ```bash
   npm run android:init
   ```
   *(On future frontend updates, run `npm run android:sync` instead.)*
4. Open Android Studio:
   ```bash
   npm run android:open
   ```
5. In Android Studio, wait for Gradle sync to finish, then click **Build → Build Bundle(s) / APK(s) → Build APK(s)** (or plug in your Android phone via USB and click **Run**).
