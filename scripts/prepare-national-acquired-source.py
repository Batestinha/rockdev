#!/usr/bin/env python3
"""Inspect bounded verified DGT objects and clip a pinned OSM snapshot for a native cell."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import rasterio


def sha(path):
    h = hashlib.sha256()
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as source:
        while chunk := source.read(1024*1024):
            h.update(chunk)
    return h.hexdigest()


def prepare(work, root, osm_root, dgt_root):
    assets = []
    seen = set()
    for obj in work["receipt"]["objects"]:
        if obj["gdalProfile"] != "DGT_MDT_50CM_GEOTIFF_V1" or obj["sha256"] in seen:
            continue
        seen.add(obj["sha256"])
        path = dgt_root / "objects" / obj["objectKey"]
        if obj["objectKey"] != "sha256/" + obj["sha256"][:2] + "/" + obj["sha256"]:
            raise ValueError("DGT object key differs from its checksum")
        if path.stat().st_size != obj["byteSize"] or sha(path) != obj["sha256"]:
            raise ValueError("acquired native bytes differ from the DGT receipt")
        with rasterio.open(path) as ds:
            if ds.count != 1 or str(ds.crs) != "EPSG:3763" or ds.nodata is None or ds.res != (0.5, 0.5):
                raise ValueError("DGT source is not the verified native 0.5m DTM")
            if ds.width*ds.height > 100_000_000 or abs(ds.transform.b)+abs(ds.transform.d) > 0:
                raise ValueError("native tile is oversized or rotated")
            assets.append({"fileName": obj["sha256"] + ".tif","sha256":obj["sha256"],"byteSize":obj["byteSize"],
                           "metricBounds":list(ds.bounds),"downloadUrl":None,"acquisitionObjectKey":obj["objectKey"]})
    if not assets or len(assets)>200:
        raise ValueError("acquisition has no bounded fine-terrain inventory")
    return {"assets":sorted(assets,key=lambda a:a["fileName"]),"access":prepare_access(work["coverage"],root,osm_root)}


def prepare_access(coverage,root,osm_root):
    manifest_path = osm_root / "receipt.json"
    if manifest_path.stat().st_size > 2*1024*1024:
        raise ValueError("OSM snapshot manifest exceeds its bound")
    manifest = json.loads(manifest_path.read_bytes())
    points = coverage["coordinates"][0]
    w,s,e,n = min(p[0] for p in points)-.025,min(p[1] for p in points)-.025,max(p[0] for p in points)+.025,max(p[1] for p in points)+.025
    ways = {}
    for shard in manifest["shards"]:
        a,b,c,d = shard["bounds"]
        if a>e or c<w or b>n or d<s:
            continue
        name = shard["fileName"]
        if Path(name).name != name or not name.endswith(".geojsonseq"):
            raise ValueError("unsafe OSM shard name")
        path = osm_root / name
        if path.stat().st_size != shard["byteSize"] or path.stat().st_size > 64*1024**2 or sha(path) != shard["sha256"]:
            raise ValueError("OSM shard differs from its pinned snapshot")
        with path.open() as source:
            for line in source:
                if len(line)>2*1024**2:
                    raise ValueError("OSM feature exceeds its bound")
                f=json.loads(line)
                if f["geometry"]["type"] != "LineString":
                    continue
                pts=f["geometry"]["coordinates"]
                if not pts or max(p[0] for p in pts)<w or min(p[0] for p in pts)>e or max(p[1] for p in pts)<s or min(p[1] for p in pts)>n:
                    continue
                props=f.get("properties",{})
                way_id=str(props.get("way_id",props.get("osmWayId",props.get("osm_id",f.get("id",props.get("@id",""))))))
                way_id=way_id.removeprefix("way/")
                if not way_id.isdigit():
                    raise ValueError("OSM source is missing a stable way identity")
                props["way_id"]=way_id
                ways[way_id]=f
                if len(ways)>100000:
                    raise ValueError("cell access inventory exceeds its feature bound")
    access={"type":"FeatureCollection","features":[ways[k] for k in sorted(ways)]}
    encoded=json.dumps(access,separators=(",",":"),ensure_ascii=True,allow_nan=False).encode()
    if len(encoded)>64*1024**2:
        raise ValueError("cell access inventory exceeds its byte bound")
    (root/"access.geojson").write_bytes(encoded)
    return {"fileName":"access.geojson",
      "sha256":hashlib.sha256(encoded).hexdigest(),"byteSize":len(encoded),"snapshotAt":manifest["sourceSnapshot"],"crs":"EPSG:4326"}


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--work",required=True,type=Path)
    parser.add_argument("--root",required=True,type=Path)
    parser.add_argument("--osm-root",required=True,type=Path)
    parser.add_argument("--dgt-root",required=True,type=Path)
    a=parser.parse_args()
    if a.work.stat().st_size>8*1024**2:
        raise ValueError("acquisition work exceeds its bound")
    result=prepare(json.loads(a.work.read_bytes()),a.root,a.osm_root,a.dgt_root)
    (a.root/"native-inventory.json").write_text(json.dumps(result,separators=(",",":")))
