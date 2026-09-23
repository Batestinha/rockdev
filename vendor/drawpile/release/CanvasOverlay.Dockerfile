ARG ROCKDEV_DRAWPILE_WEB_BASE_IMAGE
FROM ${ROCKDEV_DRAWPILE_WEB_BASE_IMAGE}
USER 0:0
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.source.tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
RUN set -eu; \
    script=/usr/share/nginx/html/drawpile/init.js; \
    index=/usr/share/nginx/html/drawpile/index.html; \
    test "$(grep -Fc 'opening.setAttribute("data-state", "delayed");' "$script")" -eq 1; \
    sed -i \
      -e 's@opening.setAttribute("data-state", "delayed");@window.clearInterval(readyPoll); opening.remove();@' \
      -e '/opening.replaceChildren("This drawing is taking longer to open/d' \
      "$script"; \
    sed -i '/const openingTimeout = window.setTimeout(() => {/,/}, 45_000);/ { /opening.setAttribute("aria-busy", "true");/d; }' "$script"; \
    test "$(grep -Fc 'window.clearInterval(readyPoll); opening.remove();' "$script")" -eq 1; \
    grep -Fq '<title>Drawpile</title>' "$index"; \
    sed -i 's@<title>Drawpile</title>@<title>Drawpile</title><meta name="rockdev-canvas-overlay" content="v2">@' "$index"; \
    sh /opt/rockdev/refresh-web-cache.sh
USER 101:101
