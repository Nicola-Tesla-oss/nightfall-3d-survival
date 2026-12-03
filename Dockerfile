FROM node:22-alpine

WORKDIR /app

# Install dependencies cleanly using lockfile
COPY package.json package-lock.json ./
RUN npm ci

# Copy application source
COPY shared ./shared
COPY scripts ./scripts
COPY server ./server
COPY public ./public

# Generate all 10 procedural glTF 2.0 (.glb) 3D models and prune devDependencies
RUN npm run generate-models && npm prune --omit=dev && chown -R node:node /app

USER node

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["npm", "start"]
