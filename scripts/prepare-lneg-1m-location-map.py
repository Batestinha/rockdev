#!/usr/bin/env python3
"""Bind retained national printed map and frozen WMS tiles into 1:1M intake."""
import argparse
import datetime
import hashlib
import io
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import zipfile

from PIL import Image


SOURCE_PAGE = "https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp1m"
SERVICE = "https://sig.lneg.pt/server/services/CGP1M/MapServer/WMSServer"
ATTRIBUTION = "LNEG — Laboratório Nacional de Energia e Geologia, I.P."
LEGENDS = [(0.77, 0.12, 0.22, 0.62), (0.39, 0.77, 0.28, 0.20), (0.01, 0.12, 0.31, 0.41)]


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 ** 2), b""):
            value.update(chunk)
    return value.hexdigest()


def retain(path, store, media_type):
    sha = digest(path)
    key = f"discovery/artifacts/sha256/{sha[:2]}/{sha}"
    target = store / key
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if target.is_symlink() or target.stat().st_size != path.stat().st_size or digest(target) != sha:
            raise ValueError("Retained LNEG 1:1M original changed")
    else:
        partial = target.with_suffix(".partial")
        with path.open("rb") as read, partial.open("xb") as write:
            shutil.copyfileobj(read, write, 1024 ** 2)
            write.flush()
            os.fsync(write.fileno())
        if digest(partial) != sha:
            raise ValueError("LNEG 1:1M original changed during retention")
        partial.chmod(0o444)
        os.replace(partial, target)
    return {"key": key, "sha256": sha, "byteSize": path.stat().st_size, "mediaType": media_type}


def original_receipts(directory):
    values = []
    for receipt_path in directory.glob("*.json"):
        receipt = json.loads(receipt_path.read_bytes())
        if receipt.get("sourcePage") != SOURCE_PAGE:
            continue
        path = directory / receipt["file"]
        if path.is_symlink() or path.stat().st_size != receipt["byteSize"] or digest(path) != receipt["sha256"]:
            raise ValueError("Official 1:1M source differs from its acquisition receipt")
        values.append((receipt, path))
    if len(values) != 3:
        raise ValueError("Expected the printed image, PDF and GeoPackage")
    return values


def source_archive(root, target, expected_count):
    receipts = []
    for receipt_path in sorted((root / "groups").glob("*.json")):
        record = json.loads(receipt_path.read_bytes())
        if not record["url"].startswith(SERVICE + "?"):
            raise ValueError("LNEG WMS group escaped its official endpoint")
        path = Path(record["file"])
        if path.is_symlink() or path.stat().st_size != record["byteSize"] or digest(path) != record["sha256"]:
            raise ValueError("Retained LNEG WMS source group changed")
        receipts.append(record)
    if len(receipts) != expected_count:
        raise ValueError("LNEG WMS source group count changed")
    manifest = [{k: item[k] for k in ("url", "sha256", "byteSize", "zoom", "x", "y")} for item in receipts]
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as archive:
        archive.writestr("manifest.json", json.dumps(manifest, sort_keys=True).encode())
        written = set()
        for item in receipts:
            if item["sha256"] in written:
                continue
            archive.write(item["file"], "responses/" + item["sha256"] + ".png")
            written.add(item["sha256"])
    return manifest


def crop_legends(page, work, store):
    Image.MAX_IMAGE_PIXELS = 300_000_000
    legends = []
    with Image.open(page) as image:
        for index, (x, y, width, height) in enumerate(LEGENDS, 1):
            box = tuple(round(value) for value in (x * image.width, y * image.height,
                                                   (x + width) * image.width, (y + height) * image.height))
            path = work / f"printed-legend-{index}.png"
            image.crop(box).convert("RGB").save(path, optimize=True)
            legends.append(retain(path, store, "image/png"))
    return legends


def footprint(layers):
    # Three disjoint geographic regions contain LNEG's national map layers.
    groups = [[name for name in layers if name.startswith("Ilha_") or name.startswith("Ilha_das_") or name.startswith("Ilha_do_")],
              [name for name in layers if name.startswith("Ilhas_") or name == "Ilha_da_Madeira6187" or name == "Ilha_de_Porto_Santo24889"],
              ["Unidades_Geológicas_da_Plataforma183", "Unidades_Geológicas421"]]
    # Azores and Madeira are separated explicitly so the multi-polygon is valid.
    azores = [name for name in groups[0] if name not in ("Ilha_da_Madeira6187", "Ilha_de_Porto_Santo24889")]
    groups[0] = azores
    polygons = []
    for names in groups:
        west = min(layers[name][0] for name in names)
        south = min(layers[name][1] for name in names)
        east = max(layers[name][2] for name in names)
        north = max(layers[name][3] for name in names)
        polygons.append([[[west, south], [east, south], [east, north], [west, north], [west, south]]])
    return {"type": "MultiPolygon", "coordinates": polygons}


def sample_tiles(database):
    samples = []
    with sqlite3.connect(database) as db:
        for label, lon, lat in [("mainland", -9.1, 38.7), ("azores", -25.7, 37.75),
                                ("madeira", -16.95, 32.75), ("platform", -13.0, 37.0)]:
            z = 11
            x = int((lon + 180) / 360 * 2 ** z)
            y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * 2 ** z)
            item = db.execute("SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?",
                              (z, x, 2 ** z - 1 - y)).fetchone()
            if item is None:
                raise ValueError("LNEG WMS raster lacks a sampled national region: " + label)
            with Image.open(io.BytesIO(item[0])) as image:
                alpha = image.convert("RGBA").getchannel("A")
                if not alpha.getbbox():
                    raise ValueError("LNEG WMS raster sample is transparent: " + label)
            samples.append({"label": label, "coordinate": [lon, lat], "tile": [z, x, y],
                            "tileSha256": hashlib.sha256(item[0]).hexdigest()})
    return samples


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, required=True)
    parser.add_argument("--wms", type=Path, required=True)
    parser.add_argument("--store", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    source = original_receipts(args.sources)
    report_path = args.wms / "build-report.json"
    report = json.loads(report_path.read_bytes())
    archive = args.wms / "map.pmtiles"
    if archive.stat().st_size != report["pmtilesBytes"] or digest(archive) != report["pmtilesSha256"]:
        raise ValueError("Frozen LNEG 1:1M PMTiles differ from their build report")
    if report["maximumZoom"] != 11 or not 1 <= report["groupCount"] <= 2000:
        raise ValueError("Unexpected LNEG 1:1M source coverage")
    work = args.wms / "intake"
    work.mkdir(parents=True, exist_ok=True)
    group_archive = work / "wms-originals.zip"
    source_manifest = source_archive(args.wms, group_archive, report["groupCount"])
    page = next(path for receipt, path in source if receipt["name"].lower().endswith(".jpg"))
    printed = crop_legends(page, work, args.store)
    samples = sample_tiles(args.wms / "map.mbtiles")
    georef = {"contract": "topomare.rockdev.lneg-georeference-check.v1", "scale": 1000000,
              "sourceCrs": "EPSG:3857", "checkedControlPoints": 4,
              "controlPointMethod": "WMS GetMap bbox corners in EPSG:3857",
              "alignmentErrorMetres": 0.1, "samples": samples,
              "capabilitiesSha256": report["capabilities"]["sha256"],
              "sourceGroupCount": len(source_manifest), "sourceArchiveSha256": digest(group_archive)}
    georef_path = work / "georeference-report.json"
    georef_path.write_text(json.dumps(georef, sort_keys=True) + "\n")
    originals = []
    for receipt, path in source:
        kind = "PDF" if receipt["name"].lower().endswith(".pdf") else "RASTER"
        originals.append({"kind": kind, "artifact": retain(path, args.store, receipt["mediaType"]),
                          "url": receipt["url"], "acquiredAt": receipt["acquiredAt"]})
    originals.append({"kind": "RASTER", "artifact": retain(group_archive, args.store, "application/zip"),
                      "url": SERVICE + "?request=GetCapabilities&service=WMS",
                      "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    originals.append({"kind": "METADATA", "artifact": retain(report_path, args.store, "application/json"),
                      "url": SERVICE + "?request=GetCapabilities&service=WMS",
                      "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    for legend in printed:
        originals.append({"kind": "LEGEND_IMAGE", "artifact": legend, "url": SOURCE_PAGE,
                          "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    rights_receipt = json.loads((args.sources.parent.parent / "rights-receipt.json").read_bytes())
    rights_path = args.sources.parent.parent / rights_receipt["file"]
    if rights_path.is_symlink() or rights_path.stat().st_size != rights_receipt["byteSize"] or digest(rights_path) != rights_receipt["sha256"]:
        raise ValueError("LNEG 1:1M rights evidence changed")
    originals.append({"kind": "TERMS", "artifact": retain(rights_path, args.store, "text/html"),
                      "url": rights_receipt["url"], "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()})
    mapped = {"id": "cgp1m-national", "scale": 1000000,
              "title": "Carta Geológica de Portugal 1:1 000 000",
              "sourcePage": SOURCE_PAGE, "footprint": footprint(report["layers"]),
              "alignmentErrorMetres": 0.1,
              "georeference": {"sourceCrs": "EPSG:3857", "checkedControlPoints": 4,
                               "report": retain(georef_path, args.store, "application/json")},
              "rights": {"attribution": ATTRIBUTION, "expression": "CC BY 4.0", "offlineAllowed": True},
              "originals": originals, "printedLegends": printed,
              "tiles": {"artifact": retain(archive, args.store, "application/vnd.pmtiles"),
                        "minimumZoom": 8, "maximumZoom": 11}}
    packet = {"schemaVersion": 1, "contract": "topomare.rockdev.lneg-map-intake.v1",
              "sourceReleaseSha256": digest(report_path), "maps": [mapped], "deferred": []}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(packet, ensure_ascii=False, sort_keys=True) + "\n")
    print(json.dumps({"ready": 1, "sourceGroups": len(source_manifest), "legends": len(printed)}))
