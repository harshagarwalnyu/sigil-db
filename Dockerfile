# Production image for the Sigil web app (used by compose.yaml; Heroku builds from the Procfile instead).
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
COPY build.sql ./
COPY sql ./sql
COPY scripts/db-setup.mjs scripts/db-schema.mjs scripts/db-migrate.mjs ./scripts/
USER node
EXPOSE 3000
# Load a fresh database or upgrade an existing volume before starting the server.
CMD ["sh", "-c", "node scripts/db-setup.mjs --if-empty && node scripts/db-migrate.mjs && exec node server/dist/index.js"]
