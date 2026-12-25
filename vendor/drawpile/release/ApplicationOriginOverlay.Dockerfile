# A JavaScript-only release of the Drawpile web client: the prior image's WASM application is kept byte for byte,
# the shell learns the exact list of applications that may open it (RockDev and the unified RockDB), the versioned
# application manifest is rebuilt for the changed shell, and the frame policy names the same list.
# Build with `--add-host api:127.0.0.1 --add-host drawpile-server:127.0.0.1`: the closing `nginx -t` reads the
# configuration with its compose upstream names, which exist only at run time.
ARG ROCKDEV_DRAWPILE_WEB_BASE_IMAGE
ARG ROCKDEV_NODE_IMAGE
FROM ${ROCKDEV_DRAWPILE_WEB_BASE_IMAGE} AS prior-web
FROM ${ROCKDEV_NODE_IMAGE} AS patch-assets
COPY --from=prior-web /usr/share/nginx/html/drawpile/ /out/drawpile-web/
COPY vendor/drawpile/release/application-origin-overlay-patch.mjs /tmp/application-origin-overlay-patch.mjs
COPY vendor/drawpile/release/version-web-assets.mjs /tmp/version-web-assets.mjs
COPY vendor/drawpile/release/phone-editor.css /tmp/phone-editor.css
# The earlier immutable release stays in place for editors that are open during the change.
RUN node /tmp/application-origin-overlay-patch.mjs /out/drawpile-web \
    && node /tmp/version-web-assets.mjs /out/drawpile-web \
    && test "$(ls /out/drawpile-web/releases | wc -l)" -ge 2

FROM ${ROCKDEV_DRAWPILE_WEB_BASE_IMAGE}
USER 0:0
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.source.tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
COPY --chmod=0644 vendor/drawpile/release/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=patch-assets /out/drawpile-web/ /usr/share/nginx/html/drawpile/
RUN sh /opt/rockdev/refresh-web-cache.sh && nginx -t
USER 101:101
