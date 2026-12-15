# Single image: builds the SPA and serves it from the API on one origin (STATIC_DIR).
# Secrets are provided at runtime through environment variables — never baked into the image.

FROM node:22-alpine AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
ARG VITE_APP_NAME="MangoFlo"
ENV VITE_APP_NAME=$VITE_APP_NAME
# The API serves this website on its own address, so the website calls that address (empty), not the
# Render backend a plain production build calls (frontend/vite.config.ts).
ARG VITE_API_URL=""
ENV VITE_API_URL=$VITE_API_URL
RUN npx vite build

FROM node:22-alpine AS api-deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
ENV NODE_ENV=production PORT=4000 STATIC_DIR=/app/web
WORKDIR /app/backend
COPY --from=api-deps /app/backend/node_modules ./node_modules
COPY backend/package.json ./
COPY backend/src ./src
COPY --from=web /app/frontend/dist /app/web
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/v1/health || exit 1
CMD ["node", "src/server.js"]
