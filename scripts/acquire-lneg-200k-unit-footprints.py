#!/usr/bin/env python3
"""Retain LNEG's per-sheet geology polygons and derive exact map footprints."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import urllib.parse
import urllib.request


LAYERS = {"1": 2, "2": 3, "4": 5, "6": 7, "7": 8, "8": 9}
BASE = "https://sig.lneg.pt/server/rest/services/CGP200k_vetor/MapServer"


def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "RockDev-LNEG-200k-footprints/1"}), timeout=40) as response:
        if not response.url.startswith(BASE + "/") or int(response.headers.get("Content-Length", "0")) > 8 * 1024 ** 2:
            raise ValueError("Official 1:200k geometry response escaped its bound")
        data = response.read(8 * 1024 ** 2 + 1)
        if len(data) > 8 * 1024 ** 2:
            raise ValueError("Official 1:200k geometry page exceeds 8 MiB")
        return data


def prepare(code, sources, work_root, image):
    layer = LAYERS[code]
    directory = sources / code
    work = work_root / code
    directory.mkdir(parents=True, exist_ok=True)
    work.mkdir(parents=True, exist_ok=True)
    work.chmod(0o777)
    layer_url = BASE + f"/{layer}?f=pjson"
    layer_bytes = fetch(layer_url)
    layer_data = json.loads(layer_bytes)
    if layer_data.get("id") != layer or layer_data.get("name") != "Folha " + code:
        raise ValueError("Official 1:200k geology layer identifies another sheet")
    layer_path = directory / "official-geology-layer.json"
    if layer_path.exists():
        if layer_path.is_symlink() or layer_path.read_bytes() != layer_bytes:
            raise ValueError("Retained official 1:200k geology layer changed")
    else:
        layer_path.write_bytes(layer_bytes)
        layer_path.chmod(0o444)
    count_url = BASE + f"/{layer}/query?" + urllib.parse.urlencode({"where": "1=1", "returnCountOnly": "true", "f": "json"})
    expected = json.loads(fetch(count_url))["count"]
    if not 1 <= expected <= 16000:
        raise ValueError("Official 1:200k sheet feature count exceeds its budget")
    all_features, receipts = [], []
    for offset in range(0, expected, 1000):
        params = {"where": "1=1", "outFields": "OBJECTID", "returnGeometry": "true",
                  "outSR": "4326", "geometryPrecision": "6", "maxAllowableOffset": "0.00001",
                  "resultOffset": str(offset), "resultRecordCount": "1000", "f": "geojson"}
        url = BASE + f"/{layer}/query?" + urllib.parse.urlencode(params)
        data = fetch(url)
        parsed = json.loads(data)
        features = parsed.get("features")
        if not isinstance(features, list) or len(features) > 1000:
            raise ValueError("Official 1:200k geology page changed")
        sha = hashlib.sha256(data).hexdigest()
        retained = directory / f"unit-page-{offset}-{sha}.geojson"
        if retained.exists():
            if retained.is_symlink() or retained.read_bytes() != data:
                raise ValueError("Retained 1:200k geology page changed")
        else:
            retained.write_bytes(data)
            retained.chmod(0o444)
        receipts.append({"url": url, "sha256": sha, "byteSize": len(data), "file": retained.name})
        all_features.extend(features)
    if len(all_features) != expected or len({f["id"] for f in all_features}) != expected:
        raise ValueError("Official 1:200k geology pages are missing or duplicated")
    features_file = work / "unit-features.geojson"
    features_file.write_text(json.dumps({"type": "FeatureCollection", "features": all_features}, separators=(",", ":")))
    script = """import json
from shapely.geometry import shape, mapping, Polygon, MultiPolygon
from shapely import make_valid
from shapely.ops import unary_union
value=json.load(open('/work/unit-features.geojson'))
union=make_valid(unary_union([make_valid(shape(f['geometry'])) for f in value['features']]))
union=union.simplify(0.00005,preserve_topology=True)
parts=[union] if union.geom_type=='Polygon' else list(union.geoms)
polygons=[p for p in parts if p.geom_type=='Polygon' and p.area>1e-9]
polygons=[Polygon(p.exterior,[ring for ring in p.interiors if Polygon(ring).area>=1e-8]) for p in polygons]
geometry=polygons[0] if len(polygons)==1 else MultiPolygon(polygons)
if not geometry.is_valid or len(polygons)>1000 or any(len(p.interiors)>999 or len(p.exterior.coords)>20000 for p in polygons):
    raise ValueError('Official unit footprint exceeds its polygon contract')
json.dump({'type':'FeatureCollection','features':[{'type':'Feature','properties':{},'geometry':mapping(geometry)}]},
          open('/work/official-unit-footprint.geojson','w'))
json.dump({'polygonCount':len(polygons),'holeCount':sum(len(p.interiors) for p in polygons),
           'areaSquareDegrees':geometry.area,'sourceFeatureCount':len(value['features'])},
          open('/work/unit-footprint-report.json','w'))
"""
    runtime = os.environ.get("ROCKDEV_CONTAINER_RUNTIME", "podman")
    if runtime not in ("podman", "docker"):
        raise ValueError("ROCKDEV_CONTAINER_RUNTIME must be podman or docker")
    subprocess.run([runtime, "run", "--rm", "--entrypoint", "/opt/geospatial/bin/python", "-v", f"{work}:/work:z",
                    image, "-c", script], check=True, timeout=1200)
    shutil.copyfile(work / "official-unit-footprint.geojson", directory / "official-unit-footprint.geojson")
    shutil.copyfile(work / "unit-footprint-report.json", directory / "unit-footprint-report.json")
    receipt = {"sourceCountUrl": count_url, "sourceFeatureCount": expected, "pages": receipts,
               "footprintSha256": hashlib.sha256((directory / "official-unit-footprint.geojson").read_bytes()).hexdigest(),
               "report": json.loads((directory / "unit-footprint-report.json").read_bytes())}
    (directory / "unit-footprint-receipt.json").write_text(json.dumps(receipt, sort_keys=True) + "\n")
    print("ready", code, expected, receipt["report"]["polygonCount"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--image", default="localhost/rockdev-lneg-vectorization:0.4.2")
    parser.add_argument("--sheets", nargs="*", default=list(LAYERS))
    args = parser.parse_args()
    for code in args.sheets:
        if code not in LAYERS:
            raise ValueError("Unknown official 1:200k sheet")
        prepare(code, args.sources, args.work, args.image)
