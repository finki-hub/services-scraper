FROM --platform=${BUILDPLATFORM} node:26-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY . ./
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26-alpine AS final
WORKDIR /app
ENV NODE_ENV=production

ARG APP_REVISION
ENV APP_REVISION=${APP_REVISION}

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./

# Run node directly (same as the `start` script) so SIGTERM reaches the app and analytics flush on stop.
ENTRYPOINT [ "node", "dist/index.js" ]
