ARG ROCKDEV_REBASE_IMAGE
FROM ${ROCKDEV_REBASE_IMAGE}
ARG ROCKDEV_SOURCE_COMMIT
ARG ROCKDEV_SOURCE_TREE
LABEL org.opencontainers.image.revision=${ROCKDEV_SOURCE_COMMIT} \
      de.topomare.source.tree=${ROCKDEV_SOURCE_TREE} \
      de.topomare.rockdev.source-tree=${ROCKDEV_SOURCE_TREE}
