#!/usr/bin/env python3
"""Build cropped local 1:200k rasters from retained official LNEG sheets.

The printed page has legends outside its geological frame. LNEG's separate
per-sheet geology layer supplies the crop extent; the page index does not.
"""
import argparse
import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

from PIL import Image


LAYERS = {"1": 2, "2": 3, "4": 5, "6": 7, "7": 8, "8": 9}
LEGENDS = {"1": (0.01, 0.12, 0.47, 0.69), "2": (0.75, 0.10, 0.24, 0.84),
           "4": (0.76, 0.04, 0.23, 0.90), "6": (0.61, 0.08, 0.38, 0.86),
           "7": (0.01, 0.08, 0.25, 0.75), "8": (0.55, 0.08, 0.44, 0.84)}
ATTRIBUTION = "LNEG — Laboratório Nacional de Energia e Geologia, I.P."
SOURCE_PAGE = "https://geoportal.lneg.pt/dados_abertos/cartografia_geologica/cgp200k"


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 ** 2), b""):
            value.update(block)
    return value.hexdigest()


def retain(source, store, media_type):
    sha = digest(source)
    key = f"discovery/artifacts/sha256/{sha[:2]}/{sha}"
    target = store / key
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if target.is_symlink() or target.stat().st_size != source.stat().st_size or digest(target) != sha:
            raise ValueError("Retained LNEG 1:200k original changed")
    else:
        partial = target.with_suffix(".partial")
        with source.open("rb") as read, partial.open("xb") as write:
            shutil.copyfileobj(read, write, 1024 ** 2)
            write.flush()
            os.fsync(write.fileno())
        if digest(partial) != sha:
            raise ValueError("LNEG 1:200k original changed during retention")
        partial.chmod(0o444)
        os.replace(partial, target)
    return {"key": key, "sha256": sha, "byteSize": source.stat().st_size, "mediaType": media_type}


def receipts(directory):
    result = []
    for path in directory.glob("*.json"):
        record = json.loads(path.read_bytes())
        if not isinstance(record, dict) or record.get("sourcePage") != SOURCE_PAGE:
            continue
        original = directory / record["file"]
        if original.is_symlink() or original.stat().st_size != record["byteSize"] or digest(original) != record["sha256"]:
            raise ValueError("Official 1:200k acquisition receipt differs from its bytes")
        result.append((record, original))
    return result


def select(receipts, suffix, contains=None):
    values = [(r, p) for r, p in receipts if r["name"].lower().endswith(suffix) and
              (contains is None or contains(r["name"].lower()))]
    if len(values) != 1:
        raise ValueError("Expected exactly one official 1:200k " + suffix + " original")
    return values[0]


def unpack_archive(source, work):
    names = []
    with zipfile.ZipFile(source) as archive:
        members = archive.infolist()
        if len(members) > 32 or sum(m.file_size for m in members) > 2 * 1024 ** 3:
            raise ValueError("Official 1:200k archive exceeds extraction bounds")
        for item in members:
            if not re.fullmatch(r"[\wª.-]+", item.filename) or item.file_size > 1024 ** 3 or item.is_dir():
                raise ValueError("Official 1:200k archive has an unsafe member")
            target = work / item.filename
            if target.is_symlink():
                raise ValueError("Extracted source cannot be a symlink")
            if not target.exists():
                with archive.open(item) as read, target.open("xb") as write:
                    shutil.copyfileobj(read, write, 1024 ** 2)
            if target.stat().st_size != item.file_size:
                raise ValueError("Official 1:200k archive member is incomplete")
            names.append(item.filename)
    jpg = [name for name in names if name.lower().endswith(".jpg")]
    world = [name for name in names if name.lower().endswith(".jgw")]
    auxiliary = [name for name in names if name.lower().endswith(".aux.xml")]
    if len(jpg) != 1 or len(world) != 1 or len(auxiliary) != 1:
        raise ValueError("Official 1:200k archive lacks JPG, JGW or CRS metadata")
    return jpg[0], world[0], auxiliary[0]


def source_georeference(work, image, world, auxiliary, layer):
    source = (work / auxiliary).read_text(errors="replace")
    if "3763" not in source:
        raise ValueError("Official 1:200k raster is not declared in PT-TM06")
    lines = (work / world).read_text().splitlines()
    if len(lines) != 6:
        raise ValueError("Official 1:200k world file requires six affine values")
    affine = [float(line.replace(",", ".")) for line in lines]
    if any(not math.isfinite(value) for value in affine) or not 5 <= abs(affine[0]) <= 100 or not 5 <= abs(affine[3]) <= 100:
        raise ValueError("Official 1:200k world file has implausible pixel resolution")
    Image.MAX_IMAGE_PIXELS = 300_000_000
    with Image.open(work / image) as raster:
        if raster.width < 1000 or raster.height < 1000 or raster.width * raster.height > 300_000_000:
            raise ValueError("Official 1:200k raster dimensions are implausible")
        width, height = raster.size
    error = math.hypot(affine[0], affine[3]) / 2
    report = {"contract": "topomare.rockdev.lneg-georeference-check.v1", "scale": 200000,
              "sourceCrs": "EPSG:3763", "width": width, "height": height,
              "worldFileSha256": digest(work / world), "auxiliarySha256": digest(work / auxiliary),
              "geologyLayerSha256": digest(layer), "affine": affine,
              "checkedControlPoints": 4, "controlPointMethod": "official affine image corners",
              "alignmentErrorMetres": error,
              "alignmentErrorMeaning": "half-pixel sampling uncertainty; independent ground alignment remains to be staged"}
    return report


def build_tiles(work, image, image_name):
    archive = work / "unit-geology.pmtiles"
    if archive.exists():
        header = archive.open("rb").read(127)
        if header[:7] == b"PMTiles" and header[100:102] == bytes([8, 13]):
            return archive
        raise ValueError("Existing 1:200k display archive has unexpected zooms")
    # Preserve an interrupted derivation for diagnosis, then start with fresh
    # GDAL outputs. MBTiles partial databases cannot safely be resumed.
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    for name in ("unit-geology-cut.tif", "unit-geology.mbtiles", "unit-geology.mbtiles-journal",
                 "unit-geology.partial_tiles.db"):
        path = work / name
        if path.exists():
            os.replace(path, work / (name + ".incomplete-" + stamp))
    script = """set -e
gdalwarp -q -t_srs EPSG:3857 -tr 19.1092570713 19.1092570713 -r bilinear \
  -cutline /work/official-unit-footprint.geojson -crop_to_cutline -dstalpha \
  -co TILED=YES -co COMPRESS=DEFLATE "/work/$1" /work/unit-geology-cut.tif
gdal_translate -q -of MBTILES -co TILE_FORMAT=PNG /work/unit-geology-cut.tif /work/unit-geology.mbtiles
gdaladdo -q -r average /work/unit-geology.mbtiles 2 4 8 16 32
pmtiles convert /work/unit-geology.mbtiles /work/unit-geology.pmtiles >/work/pmtiles-convert.log 2>&1
pmtiles verify /work/unit-geology.pmtiles
"""
    runtime = os.environ.get("ROCKDEV_CONTAINER_RUNTIME", "podman")
    if runtime not in ("podman", "docker"):
        raise ValueError("ROCKDEV_CONTAINER_RUNTIME must be podman or docker")
    with (work / "build.log").open("wb") as log:
        subprocess.run([runtime, "run", "--rm", "--entrypoint", "sh", "-v", f"{work}:/work:z",
                        image_name, "-c", script, "sh", image], check=True, timeout=3600,
                       stdout=log, stderr=subprocess.STDOUT)
    return archive


def printed_legend(image, code, work, store):
    Image.MAX_IMAGE_PIXELS = 300_000_000
    x, y, width, height = LEGENDS[code]
    target = work / "printed-legend.png"
    with Image.open(image) as page:
        left, top = round(x * page.width), round(y * page.height)
        right, bottom = round((x + width) * page.width), round((y + height) * page.height)
        page.crop((left, top, right, bottom)).convert("RGB").save(target, optimize=True)
    return retain(target, store, "image/png")


def prepare(code, sources, work_root, store, image_name):
    directory = sources / code
    available = receipts(directory)
    raster, raster_path = select(available, ".zip")
    pdf, pdf_path = select(available, ".pdf", lambda name: "nota" not in name)
    jpg, jpg_path = select(available, ".jpg")
    work = work_root / code
    work.mkdir(parents=True, exist_ok=True)
    work.chmod(0o777)  # The pinned geospatial image uses an unprivileged UID.
    image, world, auxiliary = unpack_archive(raster_path, work)
    layer = directory / "official-geology-layer.json"
    footprint = directory / "official-unit-footprint.geojson"
    unit_receipt = directory / "unit-footprint-receipt.json"
    if not layer.is_file() or not footprint.is_file() or not unit_receipt.is_file():
        raise ValueError("Retained official geology layer and unit footprint are required")
    layer_data = json.loads(layer.read_bytes())
    if layer_data.get("id") != LAYERS[code] or layer_data.get("name") != "Folha " + code:
        raise ValueError("Official 1:200k geology layer identifies another sheet")
    unit_sources = json.loads(unit_receipt.read_bytes())
    if unit_sources["footprintSha256"] != digest(footprint) or unit_sources["sourceFeatureCount"] < 1:
        raise ValueError("Official 1:200k unit footprint differs from its retained source pages")
    for page in unit_sources["pages"]:
        path = directory / page["file"]
        if path.is_symlink() or path.stat().st_size != page["byteSize"] or digest(path) != page["sha256"]:
            raise ValueError("Official 1:200k unit source page changed")
    temporary_cutline = work / (footprint.name + ".partial")
    shutil.copyfile(footprint, temporary_cutline)
    os.replace(temporary_cutline, work / footprint.name)
    report = source_georeference(work, image, world, auxiliary, layer)
    report["unitFootprintSha256"] = digest(footprint)
    report["unitFootprintReceiptSha256"] = digest(unit_receipt)
    report_path = work / "georeference-report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, sort_keys=True) + "\n")
    archive = build_tiles(work, image, image_name)
    header = archive.open("rb").read(127)
    if header[:7] != b"PMTiles" or header[100:102] != bytes([8, 13]):
        raise ValueError("1:200k raster archive differs from zoom 8–13")
    legend = printed_legend(jpg_path, code, work, store)
    originals = []
    for record, path in available:
        suffix = record["name"].lower()
        kind = "PDF" if path == pdf_path else "NOTES" if suffix.endswith(".pdf") else "RASTER"
        originals.append({"kind": kind, "artifact": retain(path, store, record["mediaType"]),
                          "url": record["url"], "acquiredAt": record["acquiredAt"]})
    originals.append({"kind": "LEGEND_IMAGE", "artifact": legend, "url": jpg["url"],
                      "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    originals.append({"kind": "METADATA", "artifact": retain(layer, store, "application/json"),
                      "url": f"https://sig.lneg.pt/server/rest/services/CGP200k_vetor/MapServer/{LAYERS[code]}?f=pjson",
                      "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    for path, url, media_type in [(footprint, unit_sources["sourceCountUrl"], "application/geo+json"),
                                   (unit_receipt, unit_sources["sourceCountUrl"], "application/json")]:
        originals.append({"kind": "METADATA", "artifact": retain(path, store, media_type),
                          "url": url, "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    for page in unit_sources["pages"]:
        originals.append({"kind": "METADATA", "artifact": retain(directory / page["file"], store, "application/geo+json"),
                          "url": page["url"], "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    rights_receipt = json.loads((sources.parent / "rights-receipt.json").read_bytes())
    rights_path = sources.parent / rights_receipt["file"]
    if rights_path.is_symlink() or rights_path.stat().st_size != rights_receipt["byteSize"] or digest(rights_path) != rights_receipt["sha256"]:
        raise ValueError("LNEG 1:200k rights evidence changed")
    originals.append({"kind": "TERMS", "artifact": retain(rights_path, store, "text/html"),
                      "url": rights_receipt["url"], "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    geometry = json.loads(footprint.read_bytes())["features"][0]["geometry"]
    return {"id": f"cgp200k-folha-{code}", "scale": 200000,
            "title": f"Folha {code} — Carta Geológica de Portugal 1:200 000",
            "sourcePage": SOURCE_PAGE, "footprint": geometry,
            "alignmentErrorMetres": report["alignmentErrorMetres"],
            "georeference": {"sourceCrs": "EPSG:3763", "checkedControlPoints": 4,
                             "report": retain(report_path, store, "application/json")},
            "rights": {"attribution": ATTRIBUTION, "expression": "CC BY 4.0", "offlineAllowed": True},
            "originals": originals, "printedLegends": [legend],
            "tiles": {"artifact": retain(archive, store, "application/vnd.pmtiles"),
                      "minimumZoom": 8, "maximumZoom": 13}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, required=True)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--store", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--image", default="localhost/rockdev-lneg-vectorization:0.4.2")
    parser.add_argument("--sheets", nargs="*", default=list(LAYERS))
    args = parser.parse_args()
    maps = []
    for code in args.sheets:
        if code not in LAYERS:
            raise ValueError("Unknown official 1:200k sheet")
        maps.append(prepare(code, args.sources, args.work, args.store, args.image))
        print("ready", code, flush=True)
    bound_sources = "".join(digest(args.sources / code / "unit-footprint-receipt.json") for code in args.sheets)
    packet = {"schemaVersion": 1, "contract": "topomare.rockdev.lneg-map-intake.v1", "maps": maps,
              "sourceReleaseSha256": hashlib.sha256(bound_sources.encode()).hexdigest(), "deferred": []}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(packet, ensure_ascii=False, sort_keys=True) + "\n")
    print(json.dumps({"ready": len(maps)}))
