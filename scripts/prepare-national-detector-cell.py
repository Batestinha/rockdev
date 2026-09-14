#!/usr/bin/env python3
"""Bounded native-metric, world-aligned DTM mosaic for one national cell."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.warp import reproject, transform_geom


def checked_json(path, maximum):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as source:
        if os.fstat(source.fileno()).st_size > maximum:
            raise ValueError("input exceeds its byte bound")
        return json.load(source)


def prepare(work, source_root, output_root, dgt_root=Path("/var/lib/rockdev-dgt-acquisition/objects")):
    cell, source = work["cell"], work["source"]
    crs = cell["crs"]
    if crs not in ("EPSG:3763", "EPSG:5014", "EPSG:5015", "EPSG:5016") or source["nativeCrs"] != crs:
        raise ValueError("fine DTM must retain its declared native metric CRS")
    halo = cell["haloMetres"]
    if not 256 <= halo <= 2048 or halo % 2:
        raise ValueError("invalid metric halo")
    w, s, e, n = cell["bounds"]
    if e-w != 2000 or n-s != 2000 or w % 2000 or s % 2000:
        raise ValueError("invalid stable metric cell")
    bounds = (w-halo, s-halo, e+halo, n+halo)
    shape = ((2000+2*halo)//2, (2000+2*halo)//2)
    affine = rasterio.transform.from_origin(bounds[0], bounds[3], 2, 2)
    mosaic = np.full(shape, -9999, dtype=np.float32)
    used = []
    with rasterio.Env(GDAL_CACHEMAX=64*1024*1024, GDAL_NUM_THREADS="1", VSI_CACHE=False):
        for asset in sorted(source["assets"], key=lambda a: a["fileName"]):
            aw, ass, ae, an = asset["metricBounds"]
            if aw >= bounds[2] or ae <= bounds[0] or ass >= bounds[3] or an <= bounds[1]:
                continue
            path = source_root / asset["fileName"]
            if asset.get("acquisitionObjectKey"):
                key = asset["acquisitionObjectKey"]
                if key != "sha256/" + asset["sha256"][:2] + "/" + asset["sha256"]:
                    raise ValueError("acquired object differs from its checksum")
                path = dgt_root / key
            with rasterio.open(path) as dataset:
                if (dataset.count != 1 or dataset.crs is None or dataset.crs.to_epsg() != int(crs[5:]) or
                        dataset.nodata is None or abs(dataset.res[0]-source["resolutionMetres"]) > 0.00001 or
                        abs(dataset.res[1]-source["resolutionMetres"]) > 0.00001 or
                        max(abs(a-b) for a,b in zip(dataset.bounds,asset["metricBounds"])) > 0.01):
                    raise ValueError("source raster does not match reviewed DTM metadata")
                projected = np.full(shape, -9999, dtype=np.float32)
                reproject(rasterio.band(dataset,1), projected, src_nodata=dataset.nodata,
                          dst_transform=affine, dst_crs=crs, dst_nodata=-9999,
                          resampling=Resampling.average, num_threads=1, warp_mem_limit=64)
                valid = np.isfinite(projected) & (projected != -9999) & (mosaic == -9999)
                mosaic[valid] = projected[valid]
                used.append(asset["sha256"])
        if not used:
            raise ValueError("cell has no verified fine DTM coverage")
        partial = output_root / "analysis.partial.tif"
        with rasterio.open(partial,"w",driver="GTiff",width=shape[1],height=shape[0],count=1,dtype="float32",
                           crs=crs,transform=affine,nodata=-9999,tiled=True,compress="DEFLATE",
                           blockxsize=256,blockysize=256) as output:
            output.write(mosaic,1)
            output.update_tags(vertical_datum=source["verticalDatum"], source_manifest_sha256=work["profile"]["sourceManifestSha256"])
        os.replace(partial,output_root/"analysis.tif")
    access = checked_json(source_root/source["access"]["fileName"],64*1024*1024)
    if access.get("type") != "FeatureCollection" or len(access.get("features",[])) > 100000:
        raise ValueError("access input exceeds its feature bound")
    for feature in access["features"]:
        feature["geometry"] = transform_geom("EPSG:4326",crs,feature["geometry"],precision=-1)
    for name, document in [("access.geojson",access),("aoi.geojson",work["profile"]["geography"]),
                           ("configuration.json",work["profile"]["configuration"])]:
        encoded = json.dumps(document,separators=(",", ":"),allow_nan=False).encode()
        if len(encoded)>64*1024*1024:
            raise ValueError("prepared artifact exceeds its byte bound")
        temporary=output_root/(name+".partial")
        temporary.write_bytes(encoded)
        os.replace(temporary,output_root/name)
    return {"schemaVersion":1,"crs":crs,"verticalDatum":source["verticalDatum"],"metricBounds":bounds,
            "resolutionMetres":2,"sourceSha256s":used,"coveredCells":int(np.count_nonzero(mosaic!=-9999))}


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--work",type=Path,required=True)
    parser.add_argument("--source-root",type=Path,required=True)
    parser.add_argument("--output-root",type=Path,required=True)
    arguments=parser.parse_args()
    work=checked_json(arguments.work,8*1024*1024)
    result=prepare(work,arguments.source_root,arguments.output_root)
    print(json.dumps(result,separators=(",", ":")))
