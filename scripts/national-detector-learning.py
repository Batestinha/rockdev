#!/usr/bin/env python3
"""Image-owned native work on one frozen national example or training snapshot."""
import argparse
import hashlib
import importlib.util
import json
import sys
from pathlib import Path


def module(name, filename):
    specification = importlib.util.spec_from_file_location(name, Path(__file__).with_name(filename))
    loaded = importlib.util.module_from_spec(specification)
    sys.modules[name] = loaded
    specification.loader.exec_module(loaded)
    return loaded


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("kind", choices=["manual", "training"])
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--analysis", type=Path)
    args = parser.parse_args()
    if args.input.stat().st_size > 32 * 1024**2:
        raise ValueError("learning input exceeds its bound")
    work = json.loads(args.input.read_bytes())
    if args.kind == "manual":
        import numpy as np
        import rasterio
        from rasterio.warp import transform
        from rasterio.windows import Window
        extractor = module("manual", "extract-manual-boulder-features.py")
        if args.analysis.stat().st_size > 256 * 1024**2:
            raise ValueError("manual analysis exceeds its bound")
        with rasterio.open(args.analysis) as source:
            crs = work["work"]["cell"]["crs"]
            if source.count != 1 or str(source.crs) != crs or source.res != (2, 2) or source.nodata is None:
                raise ValueError("manual example requires its native world-aligned 2m DTM")
            lon, lat = work["location"]["coordinates"]
            xx, yy = transform("EPSG:4326", crs, [lon], [lat])
            row, col = source.index(xx[0], yy[0])
            window = Window(col-9, row-9, 18, 18)
            if row < 9 or col < 9 or row+9 > source.height or col+9 > source.width:
                channels = None
            else:
                terrain = source.read(1, window=window, masked=True)
                elevation = np.asarray(terrain.filled(np.nan), dtype=np.float32)
                channels = extractor.normalized_channels(elevation, np.isfinite(elevation) & ~np.ma.getmaskarray(terrain))
        result = {"eligibility": "INCLUDED" if channels else "OUTSIDE_COVERAGE", "channels": channels}
    else:
        trainer = module("trainer", "train-terrain-detector.py")
        snapshot = {**work["snapshot"], "snapshotSha256": work["snapshotSha256"]}
        if not 300 <= len(snapshot["items"]) <= 2000:
            raise ValueError("training snapshot exceeds its admitted bounds")
        parameters, metrics = trainer.train(snapshot)
        result = {"model": {
            "schemaVersion": 1, "contract": "topomare.rockdev.terrain-cnn.v1",
            "modelVersion": "national-cnn-" + work["snapshotSha256"][:24],
            "inputSize": 16, "channelOrder": list(trainer.CHANNELS),
            "filters": [{"bias": float(parameters["filterBias"][index]), "kernels": {
                channel: [float(value) for value in parameters["kernels"][index, ch].reshape(-1)]
                for ch, channel in enumerate(trainer.CHANNELS)}} for index in range(trainer.FILTERS)],
            "denseWeights": [float(value) for value in parameters["dense"]],
            "denseBias": float(parameters["denseBias"][0]),
        }, "holdout": metrics, "seed": parameters["seed"]}
    encoded = json.dumps(result, separators=(",", ":"), allow_nan=False).encode()
    if len(encoded) > 256*1024:
        raise ValueError("learning result exceeds its bound")
    args.output.write_bytes(encoded)


if __name__ == "__main__":
    main()
