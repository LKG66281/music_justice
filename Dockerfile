# Production Dockerfile for Render / Railway / self-hosting with yt-dlp + ffmpeg + aria2c
FROM node:22-bookworm-slim

ENV PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      python3 \
      ffmpeg \
      aria2 \
    && curl -fsSL -o /usr/local/bin/yt-dlp \
      https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp \
    && chmod 755 /usr/local/bin/yt-dlp \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
      npm ci --include=dev --legacy-peer-deps --no-audit --no-fund; \
    else \
      npm install --include=dev --legacy-peer-deps --no-audit --no-fund; \
    fi

COPY . .
RUN npm run build

ENV NODE_ENV=production

# Persist local-mode social state if a volume is mounted at /app/.data
RUN mkdir -p /app/.data

EXPOSE 3000

CMD ["npm", "start"]
