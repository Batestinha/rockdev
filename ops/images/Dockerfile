# syntax=docker/dockerfile:1.7

ARG ROCKDEV_NODE_IMAGE
ARG ROCKDEV_NGINX_IMAGE
ARG ROCKDEV_MERGIN_BACKEND_IMAGE
ARG ROCKDEV_MERGIN_FRONTEND_IMAGE
ARG ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE
ARG ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE
ARG ROCKDEV_GEOSPATIAL_IMAGE

FROM ${ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE} AS drawpile-integration-source
WORKDIR /src
ENV CARGO_NET_OFFLINE=true
COPY vendor/drawpile/upstream/ /src/
COPY vendor/drawpile/rockdev-overlay/integration.patch /tmp/rockdev-integration.patch
COPY vendor/drawpile/rockdev-overlay/contribution-replay.patch /tmp/rockdev-contribution-replay.patch
RUN git apply --check /tmp/rockdev-integration.patch \
    && git apply /tmp/rockdev-integration.patch \
    && git apply --check /tmp/rockdev-contribution-replay.patch \
    && git apply /tmp/rockdev-contribution-replay.patch \
    && rm /tmp/rockdev-integration.patch /tmp/rockdev-contribution-replay.patch

FROM drawpile-integration-source AS drawpile-native-build
RUN --network=none cmake --preset linux-release-qt5-client-make \
      -DBUILTINSERVER=OFF \
      -DENABLE_ARCH_NATIVE=OFF \
      -DINSTALL_DOC=OFF \
      -DSOURCE_ASSETS=OFF \
      -DTESTS=ON \
      -DTOOLS=ON \
      -DCMAKE_INTERPROCEDURAL_OPTIMIZATION=OFF \
      -DTOPOMARE_COMMAND_AGENT_NATIVE=ON \
      -DTOPOMARE_COMMAND_AGENT_NATIVE_TEST_HOOKS=OFF \
    && cmake --build build \
      --target topomare-drawpile-native dprectool drawpile-cmd \
        dpengine_player_test test_topomare_command_agent_native_request \
      --parallel 2 \
    && ctest --test-dir build --output-on-failure \
      -R '^(dpengine_player_test|topomare_command_agent_native_request)$' \
    && install -D -m 0755 build/bin/topomare-drawpile-native \
      /out/topomare-drawpile-native \
    && install -D -m 0755 build/bin/dprectool /out/dprectool \
    && install -D -m 0755 build/bin/drawpile-cmd /out/drawpile-cmd

FROM ${ROCKDEV_NODE_IMAGE} AS build
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
ARG VITE_DRAWPILE_EXTAUTH_GROUP
ARG VITE_ROCKDEV_MERGIN_URL
ARG VITE_ROCKDEV_DRAWPILE_CLIENT_URL
ARG VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE
ARG VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE
ARG VITE_ROCKDEV_MAP_TILE_ATTRIBUTION
ARG VITE_ROCKDEV_MAP_PMTILES_URL
ARG VITE_ROCKDEV_MAP_SOURCE_VERSION
ENV VITE_DRAWPILE_EXTAUTH_GROUP=${VITE_DRAWPILE_EXTAUTH_GROUP} \
    VITE_ROCKDEV_MERGIN_URL=${VITE_ROCKDEV_MERGIN_URL} \
    VITE_ROCKDEV_DRAWPILE_CLIENT_URL=${VITE_ROCKDEV_DRAWPILE_CLIENT_URL} \
    VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE=${VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE} \
    VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE=${VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE} \
    VITE_ROCKDEV_MAP_TILE_ATTRIBUTION=${VITE_ROCKDEV_MAP_TILE_ATTRIBUTION} \
    VITE_ROCKDEV_MAP_PMTILES_URL=${VITE_ROCKDEV_MAP_PMTILES_URL} \
    VITE_ROCKDEV_MAP_SOURCE_VERSION=${VITE_ROCKDEV_MAP_SOURCE_VERSION}
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/map-delivery/package.json packages/map-delivery/package.json
COPY packages/detector-tuning/package.json packages/detector-tuning/package.json
COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json
COPY packages/web-ui/package.json packages/web-ui/package.json
COPY services/api/package.json services/api/package.json
COPY services/drawpile-command-agent/package.json services/drawpile-command-agent/package.json
COPY services/drawpile-export-worker/package.json services/drawpile-export-worker/package.json
COPY services/dgt-acquisition-agent/package.json services/dgt-acquisition-agent/package.json
COPY services/media-gateway/package.json services/media-gateway/package.json
COPY services/media-retention-worker/package.json services/media-retention-worker/package.json
COPY services/map-pack-worker/package.json services/map-pack-worker/package.json
COPY services/terrain-detector-worker/package.json services/terrain-detector-worker/package.json
COPY services/detector-tuning-worker/package.json services/detector-tuning-worker/package.json
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
RUN npm ci
COPY packages packages
COPY services services
COPY apps apps
COPY scripts scripts
COPY db db
RUN node -e 'for (const key of ["VITE_DRAWPILE_EXTAUTH_GROUP","VITE_ROCKDEV_MERGIN_URL","VITE_ROCKDEV_DRAWPILE_CLIENT_URL","VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE","VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE","VITE_ROCKDEV_MAP_TILE_ATTRIBUTION","VITE_ROCKDEV_MAP_PMTILES_URL","VITE_ROCKDEV_MAP_SOURCE_VERSION"]) { if (!process.env[key]) throw new Error(`missing required release build input ${key}`); }'
RUN npm run build

FROM build AS production-files
RUN npm prune --omit=dev

FROM ${ROCKDEV_NODE_IMAGE} AS node-runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-files /src/node_modules node_modules
COPY --from=production-files /src/packages packages
COPY --from=production-files /src/services services
USER 62004:62004

FROM node-runtime AS api
COPY --chmod=0555 ops/production/pending-heavy-work.mjs /app/ops/production/pending-heavy-work.mjs
CMD ["node", "services/api/dist/main.js"]

FROM node-runtime AS recording-provider
CMD ["node", "services/api/dist/rockdev/recording-provider-main.js"]

FROM node-runtime AS media-gateway
CMD ["node", "services/media-gateway/dist/main.js"]

FROM node-runtime AS media-retention-worker
CMD ["node", "services/media-retention-worker/dist/main.js"]

FROM ${ROCKDEV_GEOSPATIAL_IMAGE} AS map-pack-worker
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-files /src/node_modules node_modules
COPY --from=production-files /src/packages packages
COPY --from=production-files /src/services/map-pack-worker services/map-pack-worker
COPY --from=build --chmod=0555 /src/scripts/build-national-pack-imagery.py /workspace/scripts/build-national-pack-imagery.py
RUN node --input-type=module -e 'await import("@topomare/rockdev-contracts")'
USER 62004:62004
ENTRYPOINT ["node", "services/map-pack-worker/dist/main.js"]

FROM ${ROCKDEV_GEOSPATIAL_IMAGE} AS terrain-detector-worker
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-files /src/node_modules node_modules
COPY --from=production-files /src/packages packages
COPY --from=production-files /src/services/terrain-detector-worker services/terrain-detector-worker
COPY --from=build --chmod=0555 /src/scripts/generate-cliff-toe-candidates.py /workspace/scripts/generate-cliff-toe-candidates.py
COPY --from=build --chmod=0555 /src/scripts/prepare-national-detector-cell.py /workspace/scripts/prepare-national-detector-cell.py
COPY --from=build --chmod=0555 /src/scripts/extract-manual-boulder-features.py /workspace/scripts/extract-manual-boulder-features.py
COPY --from=build --chmod=0555 /src/scripts/national-detector-learning.py /src/scripts/train-terrain-detector.py /src/scripts/prepare-national-acquired-source.py /workspace/scripts/
RUN node --input-type=module -e 'await import("@topomare/rockdev-contracts")'
USER 62004:62004
ENTRYPOINT ["node", "services/terrain-detector-worker/dist/main.js"]

FROM ${ROCKDEV_GEOSPATIAL_IMAGE} AS dgt-acquisition-agent
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-files /src/node_modules node_modules
COPY --from=production-files /src/packages packages
COPY --from=production-files /src/services/dgt-acquisition-agent services/dgt-acquisition-agent
RUN node --input-type=module -e 'await import("@topomare/rockdev-contracts")'
USER 62004:62004
ENTRYPOINT ["node", "services/dgt-acquisition-agent/dist/main.js"]

FROM ${ROCKDEV_GEOSPATIAL_IMAGE} AS detector-tuning-worker
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-files /src/node_modules node_modules
COPY --from=production-files /src/packages packages
COPY --from=production-files /src/services/detector-tuning-worker services/detector-tuning-worker
COPY --from=build --chmod=0555 /src/scripts/detector-tuning-terrain.py /workspace/scripts/detector-tuning-terrain.py
COPY --from=build --chmod=0555 /src/scripts/generate-cliff-toe-candidates.py /workspace/scripts/generate-cliff-toe-candidates.py
RUN node --input-type=module -e 'await import("@topomare/rockdev-contracts")'
RUN node --input-type=module -e 'await import("@topomare/rockdev-detector-tuning")'
RUN /opt/geospatial/bin/python -c 'import rasterio, numpy; from osgeo import ogr'
USER 62004:62004
ENTRYPOINT ["node", "services/detector-tuning-worker/dist/main.js"]

FROM node-runtime AS mergin-intake-worker
CMD ["node", "services/api/dist/rockdev/mergin-intake-worker-main.js"]

FROM node-runtime AS mergin-offline-publisher
CMD ["node", "services/api/dist/rockdev/mergin-offline-publisher-main.js"]

FROM node-runtime AS mergin-attachment-worker
CMD ["node", "services/api/dist/rockdev/mergin-attachment-worker-main.js"]

FROM node-runtime AS drawpile-outbox-worker
CMD ["node", "services/api/dist/rockdev/drawpile-outbox-worker-main.js"]

FROM ${ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE} AS drawpile-node-runtime
WORKDIR /app
# Apply the application UID at the final runtime boundary so the retained
# compiler and WebAssembly toolchains remain reusable without a rebuild.
RUN chown 62004:62004 /app
ENV NODE_ENV=production
COPY --from=production-files /src/node_modules node_modules
COPY --from=production-files /src/packages packages
COPY --from=production-files /src/services services
USER 62004:62004

FROM drawpile-node-runtime AS drawpile-command-agent
USER root
COPY --from=drawpile-native-build /out/topomare-drawpile-native /usr/local/bin/topomare-drawpile-native
USER 62004:62004
ENTRYPOINT ["node", "services/drawpile-command-agent/dist/main.js"]

FROM drawpile-node-runtime AS drawpile-export-worker
USER root
COPY --from=drawpile-native-build /out/dprectool /usr/local/bin/dprectool
COPY --from=drawpile-native-build /out/drawpile-cmd /usr/local/bin/drawpile-cmd
COPY --from=build --chmod=0555 /src/services/drawpile-export-worker/dist/native-verifier-cli.js /app/services/drawpile-export-worker/dist/native-verifier-cli.js
COPY --from=build --chmod=0444 /src/services/drawpile-export-worker/export-protocol-v1.json /app/services/drawpile-export-worker/export-protocol-v1.json
COPY --from=build --chmod=0555 /src/scripts/create-drawpile-runtime-integrity.mjs /tmp/create-drawpile-runtime-integrity.mjs
RUN node /tmp/create-drawpile-runtime-integrity.mjs \
      --output /app/services/drawpile-export-worker/runtime-integrity-v1.json \
      --native /app/services/drawpile-export-worker/dist/native-verifier-cli.js \
      --dprectool /usr/local/bin/dprectool \
      --drawpile-cmd /usr/local/bin/drawpile-cmd \
      --protocol /app/services/drawpile-export-worker/export-protocol-v1.json \
    && rm /tmp/create-drawpile-runtime-integrity.mjs
USER 62004:62004
ENTRYPOINT ["node", "services/drawpile-export-worker/dist/main.js"]

FROM scratch AS drawpile-export-integrity
COPY --from=drawpile-export-worker /app/services/drawpile-export-worker/dist/native-verifier-cli.js /native-verifier-cli.js
COPY --from=drawpile-export-worker /usr/local/bin/dprectool /dprectool
COPY --from=drawpile-export-worker /usr/local/bin/drawpile-cmd /drawpile-cmd
COPY --from=drawpile-export-worker /app/services/drawpile-export-worker/export-protocol-v1.json /export-protocol-v1.json
COPY --from=drawpile-export-worker /app/services/drawpile-export-worker/runtime-integrity-v1.json /runtime-integrity-v1.json

FROM ${ROCKDEV_MERGIN_BACKEND_IMAGE} AS mergin-server
COPY --chmod=0555 ops/images/mergin-entrypoint.sh /opt/rockdev/mergin-entrypoint.sh
COPY --chmod=0555 ops/images/mergin-bootstrap-operator.py /opt/rockdev/mergin-bootstrap-operator.py
COPY ops/mergin-project /opt/rockdev/rockdev-field-v1
COPY ops/mergin-project-v2 /opt/rockdev/rockdev-field-v2
COPY ops/mergin-project-v3 /opt/rockdev/rockdev-field-v3
ENTRYPOINT ["/opt/rockdev/mergin-entrypoint.sh"]

FROM ${ROCKDEV_MERGIN_FRONTEND_IMAGE} AS mergin-web
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.mergin-web-version=2025.7.3
COPY ops/images/mergin-nginx.conf /etc/nginx/conf.d/default.conf
USER 101:101

FROM build AS operator
WORKDIR /src
ENV NODE_ENV=production
COPY ops/mergin-project-v3 ops/mergin-project-v3
ENTRYPOINT ["node", "--import", "tsx"]
CMD ["scripts/verify-migrations.ts"]

FROM ${ROCKDEV_NGINX_IMAGE} AS web
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
ARG VITE_DRAWPILE_EXTAUTH_GROUP
ARG VITE_ROCKDEV_MERGIN_URL
ARG VITE_ROCKDEV_DRAWPILE_CLIENT_URL
ARG VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE
ARG VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE
ARG VITE_ROCKDEV_MAP_TILE_ATTRIBUTION
ARG VITE_ROCKDEV_MAP_PMTILES_URL
ARG VITE_ROCKDEV_MAP_SOURCE_VERSION
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.frontend.drawpile-extauth-group=${VITE_DRAWPILE_EXTAUTH_GROUP} \
      de.topomare.rockdev.frontend.mergin-url=${VITE_ROCKDEV_MERGIN_URL} \
      de.topomare.rockdev.frontend.drawpile-client-url=${VITE_ROCKDEV_DRAWPILE_CLIENT_URL} \
      de.topomare.rockdev.frontend.catalog-review-url-template=${VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE} \
      de.topomare.rockdev.frontend.map-tile-url-template=${VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE} \
      de.topomare.rockdev.frontend.map-tile-attribution=${VITE_ROCKDEV_MAP_TILE_ATTRIBUTION} \
      de.topomare.rockdev.frontend.map-pmtiles-url=${VITE_ROCKDEV_MAP_PMTILES_URL} \
      de.topomare.rockdev.frontend.map-source-version=${VITE_ROCKDEV_MAP_SOURCE_VERSION}
COPY ops/images/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/apps/rockdev-web/dist /usr/share/nginx/html
RUN set -eu; \
    cp /etc/nginx/conf.d/default.conf /tmp/default.conf; \
    sed -i \
      -e 's#http://api:3300#http://127.0.0.1:3300#g' \
      -e 's#http://map-acquisition:8080#http://127.0.0.1:8080#g' \
      /etc/nginx/conf.d/default.conf; \
    nginx -t; \
    mv /tmp/default.conf /etc/nginx/conf.d/default.conf
USER 101:101

FROM ${ROCKDEV_NGINX_IMAGE} AS map-acquisition
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
ARG ROCKDEV_MAP_CATALOG_VERSION
ARG ROCKDEV_MAP_PORTUGAL_SHA256
ARG ROCKDEV_MAP_PORTUGAL_BYTE_SIZE
ARG ROCKDEV_MAP_IMAGERY_SHA256
ARG ROCKDEV_MAP_IMAGERY_BYTE_SIZE
ARG ROCKDEV_MAP_IMAGERY_FILE_NAME
ARG ROCKDEV_MAP_TRAILS_SHA256
ARG ROCKDEV_MAP_TRAILS_BYTE_SIZE
ARG ROCKDEV_MAP_TRAIL_ROUTING_SHA256
ARG ROCKDEV_MAP_TRAIL_ROUTING_BYTE_SIZE
ARG ROCKDEV_MAP_BASE_DEM_SHA256
ARG ROCKDEV_MAP_BASE_DEM_BYTE_SIZE
ARG ROCKDEV_MAP_LIDAR_DEM_SHA256
ARG ROCKDEV_MAP_LIDAR_DEM_BYTE_SIZE
ARG ROCKDEV_MAP_LIDAR_SLOPE_SHA256
ARG ROCKDEV_MAP_LIDAR_SLOPE_BYTE_SIZE
ARG ROCKDEV_MAP_LIDAR_CONTOURS_SHA256
ARG ROCKDEV_MAP_LIDAR_CONTOURS_BYTE_SIZE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.map-catalog-version=${ROCKDEV_MAP_CATALOG_VERSION} \
      de.topomare.rockdev.map-portugal-sha256=${ROCKDEV_MAP_PORTUGAL_SHA256} \
      de.topomare.rockdev.map-imagery-sha256=${ROCKDEV_MAP_IMAGERY_SHA256} \
      de.topomare.rockdev.map-imagery-file-name=${ROCKDEV_MAP_IMAGERY_FILE_NAME} \
      de.topomare.rockdev.map-trails-sha256=${ROCKDEV_MAP_TRAILS_SHA256} \
      de.topomare.rockdev.map-trail-routing-sha256=${ROCKDEV_MAP_TRAIL_ROUTING_SHA256} \
      de.topomare.rockdev.map-base-dem-sha256=${ROCKDEV_MAP_BASE_DEM_SHA256} \
      de.topomare.rockdev.map-lidar-dem-sha256=${ROCKDEV_MAP_LIDAR_DEM_SHA256} \
      de.topomare.rockdev.map-lidar-slope-sha256=${ROCKDEV_MAP_LIDAR_SLOPE_SHA256} \
      de.topomare.rockdev.map-lidar-contours-sha256=${ROCKDEV_MAP_LIDAR_CONTOURS_SHA256} \
      de.topomare.rockdev.map-acquisition-contract=topomare.rockdev.map-acquisition-image.v1
COPY ops/images/map-acquisition-nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=geospatial --chown=101:101 --chmod=0444 /portugal.pmtiles /usr/share/nginx/html/portugal.pmtiles
COPY --from=geospatial --chown=101:101 --chmod=0444 /${ROCKDEV_MAP_IMAGERY_FILE_NAME} /usr/share/nginx/html/${ROCKDEV_MAP_IMAGERY_FILE_NAME}
COPY --from=geospatial --chown=101:101 --chmod=0444 /arrabida-trails-v1.pmtiles /usr/share/nginx/html/arrabida-trails-v1.pmtiles
COPY --from=geospatial --chown=101:101 --chmod=0444 /arrabida-trail-routing-v1.pbf /usr/share/nginx/html/arrabida-trail-routing-v1.pbf
COPY --from=geospatial --chown=101:101 --chmod=0444 /arrabida-base-dem-v1.pmtiles /usr/share/nginx/html/arrabida-base-dem-v1.pmtiles
COPY --from=geospatial --chown=101:101 --chmod=0444 /arrabida-lidar-dem-v2.pmtiles /usr/share/nginx/html/arrabida-lidar-dem-v2.pmtiles
COPY --from=geospatial --chown=101:101 --chmod=0444 /arrabida-lidar-slope-v2.pmtiles /usr/share/nginx/html/arrabida-lidar-slope-v2.pmtiles
COPY --from=geospatial --chown=101:101 --chmod=0444 /arrabida-lidar-contours-v2.pmtiles /usr/share/nginx/html/arrabida-lidar-contours-v2.pmtiles
RUN set -eu; \
    test "$(stat -c %s /usr/share/nginx/html/portugal.pmtiles)" = "$ROCKDEV_MAP_PORTUGAL_BYTE_SIZE"; \
    test "$(stat -c %s "/usr/share/nginx/html/$ROCKDEV_MAP_IMAGERY_FILE_NAME")" = "$ROCKDEV_MAP_IMAGERY_BYTE_SIZE"; \
    test "$(stat -c %s /usr/share/nginx/html/arrabida-trails-v1.pmtiles)" = "$ROCKDEV_MAP_TRAILS_BYTE_SIZE"; \
    test "$(stat -c %s /usr/share/nginx/html/arrabida-trail-routing-v1.pbf)" = "$ROCKDEV_MAP_TRAIL_ROUTING_BYTE_SIZE"; \
    test "$(stat -c %s /usr/share/nginx/html/arrabida-base-dem-v1.pmtiles)" = "$ROCKDEV_MAP_BASE_DEM_BYTE_SIZE"; \
    test "$(stat -c %s /usr/share/nginx/html/arrabida-lidar-dem-v2.pmtiles)" = "$ROCKDEV_MAP_LIDAR_DEM_BYTE_SIZE"; \
    test "$(stat -c %s /usr/share/nginx/html/arrabida-lidar-slope-v2.pmtiles)" = "$ROCKDEV_MAP_LIDAR_SLOPE_BYTE_SIZE"; \
    test "$(stat -c %s /usr/share/nginx/html/arrabida-lidar-contours-v2.pmtiles)" = "$ROCKDEV_MAP_LIDAR_CONTOURS_BYTE_SIZE"; \
    printf '%s  %s\n' \
      "$ROCKDEV_MAP_PORTUGAL_SHA256" /usr/share/nginx/html/portugal.pmtiles \
      "$ROCKDEV_MAP_IMAGERY_SHA256" "/usr/share/nginx/html/$ROCKDEV_MAP_IMAGERY_FILE_NAME" \
      "$ROCKDEV_MAP_TRAILS_SHA256" /usr/share/nginx/html/arrabida-trails-v1.pmtiles \
      "$ROCKDEV_MAP_TRAIL_ROUTING_SHA256" /usr/share/nginx/html/arrabida-trail-routing-v1.pbf \
      "$ROCKDEV_MAP_BASE_DEM_SHA256" /usr/share/nginx/html/arrabida-base-dem-v1.pmtiles \
      "$ROCKDEV_MAP_LIDAR_DEM_SHA256" /usr/share/nginx/html/arrabida-lidar-dem-v2.pmtiles \
      "$ROCKDEV_MAP_LIDAR_SLOPE_SHA256" /usr/share/nginx/html/arrabida-lidar-slope-v2.pmtiles \
      "$ROCKDEV_MAP_LIDAR_CONTOURS_SHA256" /usr/share/nginx/html/arrabida-lidar-contours-v2.pmtiles \
      | sha256sum -c -
USER 101:101

FROM map-acquisition AS map-acquisition-v3
ARG ROCKDEV_MAP_GEOLOGY_SHA256
ARG ROCKDEV_MAP_GEOLOGY_BYTE_SIZE
ARG ROCKDEV_MAP_TERRAIN_RENDER_SHA256
ARG ROCKDEV_MAP_TERRAIN_RENDER_BYTE_SIZE
LABEL de.topomare.rockdev.map-geology-sha256=${ROCKDEV_MAP_GEOLOGY_SHA256} \
      de.topomare.rockdev.map-terrain-render-sha256=${ROCKDEV_MAP_TERRAIN_RENDER_SHA256} \
      de.topomare.rockdev.map-acquisition-contract=topomare.rockdev.map-acquisition-image.v3
USER 0
RUN --mount=from=geospatial,target=/geospatial set -eu; \
    if [ -n "${ROCKDEV_MAP_GEOLOGY_SHA256:-}" ]; then \
      test "$(stat -c %s /geospatial/arrabida-lneg-cgp50k-38b-v1.pmtiles)" = "$ROCKDEV_MAP_GEOLOGY_BYTE_SIZE"; \
      printf '%s  %s\n' "$ROCKDEV_MAP_GEOLOGY_SHA256" /geospatial/arrabida-lneg-cgp50k-38b-v1.pmtiles | sha256sum -c -; \
      cp /geospatial/arrabida-lneg-cgp50k-38b-v1.pmtiles /usr/share/nginx/html/; \
      chown 101:101 /usr/share/nginx/html/arrabida-lneg-cgp50k-38b-v1.pmtiles; \
      chmod 0444 /usr/share/nginx/html/arrabida-lneg-cgp50k-38b-v1.pmtiles; \
    else test ! -e /geospatial/arrabida-lneg-cgp50k-38b-v1.pmtiles; fi
COPY --from=geospatial --chown=101:101 --chmod=0444 /arrabida-terrain-render-v1.pmtiles /usr/share/nginx/html/arrabida-terrain-render-v1.pmtiles
RUN set -eu; \
    test "$(stat -c %s /usr/share/nginx/html/arrabida-terrain-render-v1.pmtiles)" = "$ROCKDEV_MAP_TERRAIN_RENDER_BYTE_SIZE"; \
    printf '%s  %s\n' \
      "$ROCKDEV_MAP_TERRAIN_RENDER_SHA256" /usr/share/nginx/html/arrabida-terrain-render-v1.pmtiles \
      | sha256sum -c -
USER 101:101

# National artifact inventory is verified before build and again in the image.
FROM ${ROCKDEV_NGINX_IMAGE} AS map-acquisition-v4
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
ARG ROCKDEV_MAP_CATALOG_VERSION
ARG ROCKDEV_MAP_INVENTORY_SHA256
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.map-catalog-version=${ROCKDEV_MAP_CATALOG_VERSION} \
      de.topomare.rockdev.map-inventory-sha256=${ROCKDEV_MAP_INVENTORY_SHA256} \
      de.topomare.rockdev.map-acquisition-contract=topomare.rockdev.map-acquisition-image.v4
USER root
RUN rm -f /usr/share/nginx/html/index.html /usr/share/nginx/html/50x.html
COPY ops/images/map-acquisition-nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=geospatial --chown=101:101 --chmod=0444 / /usr/share/nginx/html/
WORKDIR /usr/share/nginx/html
RUN set -eu; \
    actual=$(find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum); \
    test "${actual%% *}" = "$ROCKDEV_MAP_INVENTORY_SHA256"
USER 101:101
