#!/usr/bin/env python3
"""Read-only evidence of orthophoto draping limits at the genuine beach source."""
import hashlib
import json
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import from_bounds
from rasterio.warp import transform

source = Path("/home/sidecar/rockdev-issued-native-lidar/discovery/jobs/2161f0ac5d7b9ef484b6931e13b128b6626ae4fbe079990b62ffa151e6d23448/terrain/analysis.tif")
output = Path("/home/sidecar/rockdev-map-artifacts/terrain-source-limit.json")
bounds = [-83720, -135960, -83300, -135550]
with rasterio.Env(GDAL_CACHEMAX=16 * 1024**2), rasterio.open(source) as dataset:
    window = from_bounds(*bounds, transform=dataset.transform).round_offsets().round_lengths()
    dem = dataset.read(1, window=window, masked=True)
    z = np.asarray(dem.filled(np.nan), dtype=np.float64)
    valid = np.isfinite(z)
    resolution = dataset.res[0]
    dx = (z[1:-1, 2:] - z[1:-1, :-2]) / (2 * resolution)
    dy = (z[2:, 1:-1] - z[:-2, 1:-1]) / (2 * resolution)
    usable = (valid[1:-1, 1:-1] & valid[1:-1, 2:] & valid[1:-1, :-2]
              & valid[2:, 1:-1] & valid[:-2, 1:-1] & (z[1:-1, 1:-1] > 5))
    slope = np.degrees(np.arctan(np.hypot(dx[usable], dy[usable])))
    # A 5 m horizontal source interval can carry a large change in terrain
    # elevation, while the renderer still has only those 5 m of plan imagery.
    steps = int(5 / resolution)
    rise = z[:-steps, :] - z[steps:, :]
    complete = np.ones(rise.shape, dtype=bool)
    for offset in range(steps + 1):
        complete &= valid[offset:offset + rise.shape[0], :]
    rise = np.where(complete, np.abs(rise), -np.inf)
    row, column = np.unravel_index(int(np.argmax(rise)), rise.shape)
    x, y = dataset.xy(int(window.row_off) + int(row), int(window.col_off) + int(column))
    longitude, latitude = transform(dataset.crs, "EPSG:4326", [x], [y])
    maximum_rise = float(rise[row, column])

receipt = {
    "contract": "topomare.rockdev.terrain-draping-source-limit.v1",
    "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
    "sourcePath": str(source), "sourceCrs": "EPSG:3763", "windowBounds": bounds,
    "resolutionMetres": resolution, "validAboveFiveMetresCells": int(usable.sum()),
    "slopeDegreesPercentiles": {str(p): float(np.percentile(slope, p)) for p in [50, 90, 95, 99]},
    "cellsSteeperThan80Degrees": int((slope > 80).sum()),
    "example": {"location": [longitude[0], latitude[0]], "horizontalMetres": 5,
                "verticalRiseMetres": maximum_rise,
                "surfaceToPlanLengthRatio": float(np.hypot(5, maximum_rise) / 5)},
    "rendererEvidence": {
        "version": json.loads(Path("node_modules/maplibre-gl/package.json").read_text())["version"],
        "vertexSource": "node_modules/maplibre-gl/src/shaders/terrain.vertex.glsl",
        "fragmentSource": "node_modules/maplibre-gl/src/shaders/terrain.fragment.glsl",
        "interpretation": "Texture coordinates use horizontal XY while geometry height comes from the DEM. The terrain fragment shader samples that draped texture without a specular lighting term. A heightfield and plan orthophoto cannot resolve multiple surface points at the same horizontal coordinate or supply missing oblique face photographs."
    },
    "scope": "Quantifies actual steep source geometry and renderer projection; does not claim that cliff texture stretching has been eliminated."
}
output.write_text(json.dumps(receipt, indent=2) + "\n")
print(json.dumps({"output": str(output), "example": receipt["example"], "cellsSteeperThan80Degrees": receipt["cellsSteeperThan80Degrees"]}))
