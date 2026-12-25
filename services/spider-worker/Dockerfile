FROM node:24-bookworm-slim AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim

WORKDIR /app

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules

RUN npx playwright install --with-deps chromium && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/dist ./dist

CMD ["node", "dist/worker.js"]
