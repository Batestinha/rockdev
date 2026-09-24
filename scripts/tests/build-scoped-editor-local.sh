#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd "$root"

toolchain_args=(
  --build-arg ROCKDEV_DRAWPILE_TOOLCHAIN_NODE_IMAGE=node@sha256:2289fb1fba0f4633b08ec47b94a89c7e20b829fc5679f9b7b298eaa2f1ed8b7e
  --build-arg ROCKDEV_DRAWPILE_TOOLCHAIN_WASM_NODE_IMAGE=node@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3
  --build-arg ROCKDEV_DRAWPILE_TOOLCHAIN_EMSDK_IMAGE=emscripten/emsdk@sha256:b6ea0e55fdc95be36427df6df7892d5e5e27f0440cfcf442a55f784aba09a4fa
  --build-arg ROCKDEV_SOURCE_COMMIT=local
  --build-arg ROCKDEV_SOURCE_TREE=local-dirty
)

for spec in native-build:build-toolchain runtime:runtime wasm-build:wasm-toolchain; do
  target=${spec%%:*}
  role=${spec#*:}
  docker buildx build --load --platform linux/amd64 --progress=plain \
    --file vendor/drawpile/toolchains/Containerfile --target "$target" \
    "${toolchain_args[@]}" --tag "rockdev-drawpile-$role:local" .
done

release_args=(
  --build-arg ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE=rockdev-drawpile-build-toolchain:local
  --build-arg ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE=rockdev-drawpile-wasm-toolchain:local
  --build-arg ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE=rockdev-drawpile-runtime:local
  --build-arg ROCKDEV_NGINX_IMAGE=nginx@sha256:42a516af16b852e33b7682d5ef8acbd5d13fe08fecadc7ed98605ba5e3b26ab8
  --build-arg ROCKDEV_SOURCE_COMMIT=local
  --build-arg ROCKDEV_SOURCE_TREE=local-dirty
)

for role in server native web; do
  docker buildx build --load --platform linux/amd64 --progress=plain \
    --file vendor/drawpile/release/Containerfile --target "$role" \
    "${release_args[@]}" --tag "rockdev-drawpile-$role:local" .
done

for role in server native web; do
  docker image inspect "rockdev-drawpile-$role:local" \
    --format '{{index .RepoDigests 0}}'
done
