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
COPY vendor/drawpile/rockdev-overlay/revision-checkpoint.patch /tmp/rockdev-revision-checkpoint.patch
COPY vendor/drawpile/rockdev-overlay/scoped-editor.patch /tmp/rockdev-scoped-editor.patch
COPY vendor/drawpile/rockdev-overlay/native-cli-argv.patch /tmp/rockdev-native-cli-argv.patch
COPY vendor/drawpile/rockdev-overlay/scoped-move-policy-checkpoint.patch /tmp/rockdev-scoped-move-policy-checkpoint.patch
COPY vendor/drawpile/rockdev-overlay/contribution-acl-replay.patch /tmp/rockdev-contribution-acl-replay.patch
COPY vendor/drawpile/rockdev-overlay/source-import-route-ink.patch /tmp/rockdev-source-import-route-ink.patch
COPY vendor/drawpile/rockdev-overlay/webadmin-high-descriptors.patch /tmp/rockdev-webadmin-high-descriptors.patch
RUN git apply --check /tmp/rockdev-integration.patch \
    && git apply /tmp/rockdev-integration.patch \
    && git apply --check /tmp/rockdev-contribution-replay.patch \
    && git apply /tmp/rockdev-contribution-replay.patch \
    && git apply --check /tmp/rockdev-revision-checkpoint.patch \
    && git apply /tmp/rockdev-revision-checkpoint.patch \
    && git apply --check /tmp/rockdev-scoped-editor.patch \
    && git apply /tmp/rockdev-scoped-editor.patch \
    && git apply --check /tmp/rockdev-native-cli-argv.patch \
    && git apply /tmp/rockdev-native-cli-argv.patch \
    && git apply --check /tmp/rockdev-scoped-move-policy-checkpoint.patch \
    && git apply /tmp/rockdev-scoped-move-policy-checkpoint.patch \
    && git apply --check /tmp/rockdev-contribution-acl-replay.patch \
    && git apply /tmp/rockdev-contribution-acl-replay.patch \
    && git apply --check /tmp/rockdev-source-import-route-ink.patch \
    && git apply /tmp/rockdev-source-import-route-ink.patch \
    && git apply --check /tmp/rockdev-webadmin-high-descriptors.patch \
    && git apply /tmp/rockdev-webadmin-high-descriptors.patch \
    && rm /tmp/rockdev-webadmin-high-descriptors.patch \
    && rm /tmp/rockdev-integration.patch /tmp/rockdev-contribution-replay.patch \
      /tmp/rockdev-revision-checkpoint.patch /tmp/rockdev-scoped-editor.patch \
      /tmp/rockdev-native-cli-argv.patch /tmp/rockdev-scoped-move-policy-checkpoint.patch \
      /tmp/rockdev-contribution-acl-replay.patch /tmp/rockdev-source-import-route-ink.patch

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
    && install -D -m 0755 build/bin/drawpile-cmd /out/drawpile-cmd \
    && /out/dprectool --version \
    && /out/drawpile-cmd --version

FROM ${ROCKDEV_NODE_IMAGE} AS build-source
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
ARG VITE_ROCKDEV_OFFLINE_FIELD_ENABLED=false
ARG VITE_ROCKDEV_SHARED_APPROACHES_ENABLED
ARG VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED
ENV VITE_ROCKDEV_OFFLINE_FIELD_ENABLED=${VITE_ROCKDEV_OFFLINE_FIELD_ENABLED} \
    VITE_ROCKDEV_SHARED_APPROACHES_ENABLED=${VITE_ROCKDEV_SHARED_APPROACHES_ENABLED} \
    VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED=${VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED} \
    VITE_DRAWPILE_EXTAUTH_GROUP=${VITE_DRAWPILE_EXTAUTH_GROUP} \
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
COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json
COPY apps/rockdev-web/package.json apps/rockdev-web/package.json
COPY vendor/rockexplorer vendor/rockexplorer
COPY vendor/geography-client-*.tgz vendor/
COPY vendor/geography-contracts-*.tgz vendor/
RUN npm ci
COPY packages packages
COPY services services
COPY apps apps
COPY vendor/drawpile/release/drawpile-auth vendor/drawpile/release/drawpile-auth
COPY scripts scripts
COPY db db
ENV NODE_ENV=production
RUN node -e 'for (const key of ["VITE_DRAWPILE_EXTAUTH_GROUP","VITE_ROCKDEV_MERGIN_URL","VITE_ROCKDEV_DRAWPILE_CLIENT_URL","VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE","VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE","VITE_ROCKDEV_MAP_TILE_ATTRIBUTION","VITE_ROCKDEV_MAP_PMTILES_URL","VITE_ROCKDEV_MAP_SOURCE_VERSION"]) { if (!process.env[key]) throw new Error(`missing required release build input ${key}`); }'
FROM build-source AS web-build
# Keep the shared-host default small; the protected hosted hotfix may use
# the same 4 GiB heap as the hosted optimized UI browser qualification.
ARG ROCKDEV_WEB_BUILD_HEAP_MB=1280
RUN case "$ROCKDEV_WEB_BUILD_HEAP_MB" in 1280|4096) ;; *) echo 'invalid web build heap' >&2; exit 1;; esac \
    && export NODE_OPTIONS="--max-old-space-size=$ROCKDEV_WEB_BUILD_HEAP_MB" \
    && npm --workspace @topomare/rockdev-contracts run build \
    && npm --workspace @topomare/rockdev-web-ui run build \
    && npm --workspace @topomare/rockdev-web run build \
    && node scripts/verify-web-release.mjs apps/rockdev-web/dist

FROM build-source AS build
RUN npm run build && node scripts/verify-web-release.mjs apps/rockdev-web/dist

FROM build AS production-files
RUN npm prune --omit=dev

FROM ${ROCKDEV_NODE_IMAGE} AS node-runtime
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
WORKDIR /app
ENV NODE_ENV=production
COPY --link --from=production-files /src/node_modules node_modules
COPY --link --from=production-files /src/packages packages
COPY --from=production-files /src/services services
USER 62004:62004

FROM node-runtime AS api
COPY --chmod=0555 ops/production/pending-heavy-work.mjs /app/ops/production/pending-heavy-work.mjs
CMD ["node", "services/api/dist/catalog-supervisor.js"]

FROM node-runtime AS recording-provider
CMD ["node", "services/api/dist/rockdev/recording-provider-main.js"]

FROM node-runtime AS media-gateway
CMD ["node", "services/media-gateway/dist/main.js"]

FROM node-runtime AS media-retention-worker
CMD ["node", "services/media-retention-worker/dist/main.js"]

FROM ${ROCKDEV_GEOSPATIAL_IMAGE} AS map-pack-worker
USER 0
WORKDIR /app
ENV NODE_ENV=production
RUN rm -rf /app/node_modules /app/packages /app/services /workspace \
    && mkdir -p /workspace/scripts
COPY ops/geospatial/pmtiles-python.requirements.txt /tmp/pmtiles-python.requirements.txt
RUN /opt/geospatial/bin/python -m pip install --no-deps --no-cache-dir --disable-pip-version-check -r /tmp/pmtiles-python.requirements.txt \
    && /opt/geospatial/bin/python -c 'from importlib.metadata import version; import pmtiles.writer; import subprocess; assert version("pmtiles") == "3.7.0"; assert subprocess.check_output(["/opt/geospatial/bin/pmtiles", "version"], text=True).split(",")[0] == "pmtiles 1.31.2"' \
    && rm /tmp/pmtiles-python.requirements.txt
COPY --link --from=production-files /src/node_modules node_modules
COPY --link --from=production-files /src/packages packages
COPY --from=production-files /src/services/map-pack-worker services/map-pack-worker
COPY --from=build --chmod=0555 /src/scripts/build-national-pack-imagery.py /workspace/scripts/build-national-pack-imagery.py
RUN node --input-type=module -e 'await import("@topomare/rockdev-contracts")'
USER 62004:62004
ENTRYPOINT ["node", "services/map-pack-worker/dist/main.js"]
CMD []

FROM ${ROCKDEV_GEOSPATIAL_IMAGE} AS discovery-native-runtime
USER 0
WORKDIR /app
ENV NODE_ENV=production HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 TOKENIZERS_PARALLELISM=false \
    TORCHINDUCTOR_CACHE_DIR=/tmp/rockdev-discovery-torchinductor \
    TORCH_HOME=/tmp/rockdev-discovery-torch HF_HOME=/tmp/rockdev-discovery-hf \
    PYTHONDONTWRITEBYTECODE=1 MALLOC_ARENA_MAX=2
# Reviewed geospatial bases may themselves be an earlier worker image. Retain
# the toolchain, but remove inherited application/source execution paths.
RUN rm -rf /app/node_modules /app/packages /app/services /workspace \
    && rm -rf /opt/rockdev-models \
    && /opt/geospatial/bin/python -m pip uninstall -y torchvision transformers safetensors huggingface-hub tokenizers \
    && mkdir -p /workspace/scripts
COPY ops/images/discovery-ml.requirements.txt /tmp/discovery-ml.requirements.txt
RUN /opt/geospatial/bin/python -m pip install --no-cache-dir --disable-pip-version-check -r /tmp/discovery-ml.requirements.txt
COPY ops/images/discovery-models.json /tmp/discovery-models.json
COPY scripts/fetch-discovery-models.py /tmp/fetch-discovery-models.py
RUN /opt/geospatial/bin/python /tmp/fetch-discovery-models.py --manifest /tmp/discovery-models.json --output /opt/rockdev-models \
    && chmod -R a+rX /opt/rockdev-models \
    && rm /tmp/fetch-discovery-models.py /tmp/discovery-models.json /tmp/discovery-ml.requirements.txt
COPY --chmod=0555 scripts/evaluate-point-cloud.py scripts/discover-point-cloud.py scripts/point_detection.py scripts/point_io.py scripts/verified_raw.py scripts/discover-terrain.py scripts/prepare-national-detector-cell.py scripts/publish-discovery-map.py /workspace/scripts/
COPY --chmod=0555 scripts/discovery-ml.py scripts/discovery_ml.py scripts/discovery_policy_mask.py scripts/discovery_rgb.py scripts/discovery_crs.py scripts/prepare-discovery-scenes.py scripts/inspect-discovery-source.py scripts/measure-discovery-cell.py /workspace/scripts/
RUN /opt/geospatial/bin/python -c 'import importlib.util, json, pathlib, torch, rasterio, scipy, shapely, pmtiles.writer, mercantile; assert not torch.cuda.is_available(); assert sorted(p.name for p in pathlib.Path("/opt/rockdev-models").iterdir())==["manifest.json"]; assert json.loads(pathlib.Path("/opt/rockdev-models/manifest.json").read_text())["files"]==[]; assert all(importlib.util.find_spec(m) is None for m in ("torchvision", "transformers", "safetensors", "huggingface_hub", "tokenizers"))'
RUN for script in evaluate-point-cloud.py discover-point-cloud.py discover-terrain.py prepare-national-detector-cell.py prepare-discovery-scenes.py inspect-discovery-source.py publish-discovery-map.py discovery-ml.py; do \
      /opt/geospatial/bin/python "/workspace/scripts/$script" --help > /dev/null || exit 1; \
    done
RUN pdal --version
USER 62004:62004
ENTRYPOINT []
CMD []

FROM discovery-native-runtime AS terrain-detector-worker
COPY --link --from=production-files /src/node_modules node_modules
COPY --link --from=production-files /src/packages packages
COPY --from=production-files /src/services/terrain-detector-worker services/terrain-detector-worker
RUN node --input-type=module -e 'await import("@topomare/rockdev-contracts")'
USER 62004:62004
ENTRYPOINT ["node", "services/terrain-detector-worker/dist/main.js"]

FROM ${ROCKDEV_GEOSPATIAL_IMAGE} AS dgt-acquisition-agent
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
USER 0
WORKDIR /app
ENV NODE_ENV=production
RUN rm -rf /app/node_modules /app/packages /app/services /workspace
COPY --link --from=production-files /src/node_modules node_modules
COPY --link --from=production-files /src/packages packages
COPY --from=production-files /src/services/dgt-acquisition-agent services/dgt-acquisition-agent
RUN node --input-type=module -e 'await import("@topomare/rockdev-contracts")'
USER 62004:62004
ENTRYPOINT ["node", "services/dgt-acquisition-agent/dist/main.js"]
CMD []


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
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
USER root
COPY --from=drawpile-native-build /out/topomare-drawpile-native /usr/local/bin/topomare-drawpile-native
USER 62004:62004
ENTRYPOINT ["node", "services/drawpile-command-agent/dist/main.js"]

FROM drawpile-node-runtime AS drawpile-export-worker
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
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
COPY ops/mergin-project-v4 /opt/rockdev/rockdev-field-v4
COPY ops/mergin-project-v5 /opt/rockdev/rockdev-field-v5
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
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
WORKDIR /src
ENV NODE_ENV=production
COPY ops/mergin-project-v3 ops/mergin-project-v3
COPY ops/mergin-project-v4 ops/mergin-project-v4
COPY ops/mergin-project-v5 ops/mergin-project-v5
# The OpenStreetMap discovery import (scripts/dataset-refresh.ts discovery-import) runs
# scripts/extract-osm-candidates.py with /opt/geospatial/bin/python; the operator had no Python (2026-11-12).
COPY ops/images/osm-extract.requirements.txt /tmp/osm-extract.requirements.txt
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/geospatial \
    && /opt/geospatial/bin/pip install --no-cache-dir --disable-pip-version-check --no-deps --require-hashes -r /tmp/osm-extract.requirements.txt \
    && /opt/geospatial/bin/python -c 'import osmium; from importlib.metadata import version; assert version("osmium") == "4.3.1"; assert hasattr(osmium.filter, "KeyFilter")' \
    && rm /tmp/osm-extract.requirements.txt
ENTRYPOINT ["node", "--import", "tsx"]
CMD ["scripts/verify-migrations.ts"]

FROM ${ROCKDEV_NGINX_IMAGE} AS web
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
ARG VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED
ARG VITE_ROCKDEV_SHARED_APPROACHES_ENABLED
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
      de.topomare.rockdev.frontend.drawpile-modal-enabled=${VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED} \
      de.topomare.rockdev.frontend.shared-approaches-enabled=${VITE_ROCKDEV_SHARED_APPROACHES_ENABLED} \
      de.topomare.rockdev.frontend.drawpile-extauth-group=${VITE_DRAWPILE_EXTAUTH_GROUP} \
      de.topomare.rockdev.frontend.mergin-url=${VITE_ROCKDEV_MERGIN_URL} \
      de.topomare.rockdev.frontend.drawpile-client-url=${VITE_ROCKDEV_DRAWPILE_CLIENT_URL} \
      de.topomare.rockdev.frontend.catalog-review-url-template=${VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE} \
      de.topomare.rockdev.frontend.map-tile-url-template=${VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE} \
      de.topomare.rockdev.frontend.map-tile-attribution=${VITE_ROCKDEV_MAP_TILE_ATTRIBUTION} \
      de.topomare.rockdev.frontend.map-pmtiles-url=${VITE_ROCKDEV_MAP_PMTILES_URL} \
      de.topomare.rockdev.frontend.map-source-version=${VITE_ROCKDEV_MAP_SOURCE_VERSION}
COPY ops/images/nginx.conf /etc/nginx/conf.d/default.conf
COPY ops/images/nginx-isolation-headers.inc /etc/nginx/rockdev-isolation-headers.inc
COPY --from=web-build /src/apps/rockdev-web/dist /usr/share/nginx/html
COPY vendor/drawpile/release/drawpile-auth/ /usr/share/nginx/html/drawpile-auth/
RUN set -eu; \
    cp /etc/nginx/conf.d/default.conf /tmp/default.conf; \
    sed -i \
      -e 's#http://api:3300#http://127.0.0.1:3300#g' \
      -e 's#http://rockdev-explorer-api:3300#http://127.0.0.1:3300#g' \
      -e 's#http://map-acquisition:8080#http://127.0.0.1:8080#g' \
      /etc/nginx/conf.d/default.conf; \
    nginx -t; \
    mv /tmp/default.conf /etc/nginx/conf.d/default.conf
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
    chmod 0555 /usr/share/nginx/html; \
    actual=$(find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum); \
    test "${actual%% *}" = "$ROCKDEV_MAP_INVENTORY_SHA256"
USER 101:101
