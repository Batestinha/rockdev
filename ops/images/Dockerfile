# syntax=docker/dockerfile:1.7

ARG ROCKDEV_NODE_IMAGE=node:22.19.0-alpine3.22
ARG ROCKDEV_NGINX_IMAGE=nginx:1.29.1-alpine
ARG ROCKDEV_DRAWPILE_NATIVE_IMAGE

FROM ${ROCKDEV_NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/drawpile-command-agent/package.json services/drawpile-command-agent/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci
COPY packages packages
COPY services services
COPY apps apps
COPY scripts scripts
COPY db db
RUN npm run build

FROM build AS production-files
RUN npm prune --omit=dev

FROM ${ROCKDEV_NODE_IMAGE} AS node-runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-files /src/node_modules node_modules
COPY --from=production-files /src/packages packages
COPY --from=production-files /src/services services
USER 10001:10001

FROM node-runtime AS api
CMD ["node", "services/api/dist/main.js"]

FROM node-runtime AS media-gateway
CMD ["node", "services/media-gateway/dist/main.js"]

FROM node-runtime AS media-retention-worker
CMD ["node", "services/media-retention-worker/dist/main.js"]

FROM node-runtime AS mergin-intake-worker
CMD ["node", "services/api/dist/rockdev/mergin-intake-worker-main.js"]

FROM node-runtime AS mergin-attachment-worker
CMD ["node", "services/api/dist/rockdev/mergin-attachment-worker-main.js"]

FROM node-runtime AS drawpile-outbox-worker
CMD ["node", "services/api/dist/rockdev/drawpile-outbox-worker-main.js"]

FROM ${ROCKDEV_DRAWPILE_NATIVE_IMAGE} AS drawpile-native
FROM node-runtime AS drawpile-command-agent
USER root
COPY --from=drawpile-native /usr/local/bin/topomare-drawpile-native /usr/local/bin/topomare-drawpile-native
USER 10001:10001
ENTRYPOINT ["node", "services/drawpile-command-agent/dist/main.js"]

FROM build AS operator
WORKDIR /src
ENV NODE_ENV=production
ENTRYPOINT ["node", "--import", "tsx"]
CMD ["scripts/verify-migrations.ts"]

FROM ${ROCKDEV_NGINX_IMAGE} AS web
COPY ops/images/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/apps/rockdev-web/dist /usr/share/nginx/html
USER 101:101
