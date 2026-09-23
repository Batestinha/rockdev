ARG ROCKDEV_DRAWPILE_WEB_BASE_IMAGE
ARG ROCKDEV_NODE_IMAGE
FROM ${ROCKDEV_DRAWPILE_WEB_BASE_IMAGE} AS prior-web
FROM ${ROCKDEV_NODE_IMAGE} AS patch-assets
COPY --from=prior-web /usr/share/nginx/html/drawpile/init.js /tmp/init.js
COPY --from=prior-web /usr/share/nginx/html/drawpile/index.html /tmp/index.html
COPY vendor/drawpile/release/auto-start-overlay-patch.mjs /tmp/auto-start-overlay-patch.mjs
RUN node /tmp/auto-start-overlay-patch.mjs

FROM ${ROCKDEV_DRAWPILE_WEB_BASE_IMAGE}
USER 0:0
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.source.tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
COPY --from=patch-assets /tmp/init.js /usr/share/nginx/html/drawpile/init.js
COPY --from=patch-assets /tmp/index.html /usr/share/nginx/html/drawpile/index.html
RUN sh /opt/rockdev/refresh-web-cache.sh
USER 101:101
