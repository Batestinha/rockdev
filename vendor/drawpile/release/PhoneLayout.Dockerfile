ARG ROCKDEV_DRAWPILE_WEB_BASE_IMAGE
ARG ROCKDEV_NODE_IMAGE
FROM ${ROCKDEV_DRAWPILE_WEB_BASE_IMAGE} AS prior-web
FROM ${ROCKDEV_NODE_IMAGE} AS phone-assets
COPY --from=prior-web /usr/share/nginx/html/drawpile /out/drawpile-web
COPY vendor/drawpile/release/version-web-assets.mjs /tmp/version-web-assets.mjs
COPY vendor/drawpile/release/phone-editor.css /tmp/phone-editor.css
RUN node /tmp/version-web-assets.mjs /out/drawpile-web

FROM ${ROCKDEV_DRAWPILE_WEB_BASE_IMAGE}
USER 0:0
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.source.tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
COPY --from=phone-assets /out/drawpile-web /usr/share/nginx/html/drawpile
RUN sh /opt/rockdev/refresh-web-cache.sh
USER 101:101
