# Production image for the Sigil web app (used by compose.yaml; Heroku builds from the Procfile instead).
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_ISSUER_KEYS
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
COPY scripts/db-setup.mjs ./scripts/
USER node
EXPOSE 3000
# The local demo can initialize itself. Production uses a provisioned database.
CMD ["sh", "-c", "if [ \"$NODE_ENV\" != production ]; then node scripts/db-setup.mjs --if-empty || exit; fi; exec node server/dist/index.js"]
