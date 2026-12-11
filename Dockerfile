FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json scripts ./
COPY scripts ./scripts
COPY src ./src
RUN npm run build
ENV NODE_ENV=production
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:${HEALTH_PORT:-8080}/healthz || exit 1
CMD ["node", "dist/cli.js", "watch"]
