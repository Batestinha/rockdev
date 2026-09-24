#!/usr/bin/env python3
"""Freeze LNEG's official 1:1M WMS raster as sparse local PMTiles.

GetMap responses remain content-addressed originals. The tile archive is a
derived display product; its zoom 11 pixels are reused at closer map zooms.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
import math
import os
from pathlib import Path
import sqlite3
import subprocess
import xml.etree.ElementTree as ET
import urllib.parse
import urllib.request

from PIL import Image


CAPABILITIES = "https://sig.lneg.pt/server/services/CGP1M/MapServer/WMSServer?request=GetCapabilities&service=WMS"
SERVICE = "https://sig.lneg.pt/server/services/CGP1M/MapServer/WMSServer"
EXPECTED = {"Unidades_Geológicas_da_Plataforma183", "Ilhas_Selvagens14176", "Ilhas_Desertas47481",
            "Ilha_de_Porto_Santo24889", "Ilha_da_Madeira6187", "Ilha_do_Corvo24957",
            "Ilha_das_Flores32782", "Ilha_de_S._Jorge35712", "Ilha_Terceira5494",
            "Ilha_de_Santa_Maria35119", "Ilha_de_S._Miguel59226", "Ilha_do_Faial17329",
            "Ilha_Graciosa42354", "Ilha_do_Pico53743", "Unidades_Geológicas421"}
MERCATOR = 20037508.342789244


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def retrieve(url, maximum):
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "RockDev-LNEG-1m-raster/1"}), timeout=60) as response:
                if response.url.split("?", 1)[0] != url.split("?", 1)[0]:
                    raise ValueError("LNEG WMS redirected outside its expected endpoint")
                if int(response.headers.get("Content-Length", "0")) > maximum:
                    raise ValueError("LNEG WMS response exceeds its byte bound")
                data = response.read(maximum + 1)
                if len(data) > maximum:
                    raise ValueError("LNEG WMS response exceeds its byte bound")
                return data
        except (OSError, TimeoutError):
            if attempt == 2:
                raise
    raise AssertionError("unreachable")


def retain(root, data, suffix):
    digest = sha256(data)
    path = root / f"{digest[:2]}/{digest}{suffix}"
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.is_symlink() or path.read_bytes() != data:
            raise ValueError("Retained LNEG WMS response changed")
    else:
        partial = path.with_suffix(path.suffix + ".partial")
        with partial.open("xb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(partial, 0o444)
        os.replace(partial, path)
    return {"sha256": digest, "byteSize": len(data), "file": str(path)}


def capabilities(root):
    xml = retrieve(CAPABILITIES, 2 * 1024 ** 2)
    source = retain(root, xml, ".xml")
    tree = ET.fromstring(xml)
    ns = {"w": "http://www.opengis.net/wms"}
    layers = {}
    for layer in tree.findall(".//w:Layer", ns):
        name = layer.findtext("w:Name", default="", namespaces=ns)
        if name not in EXPECTED:
            continue
        box = layer.find("w:EX_GeographicBoundingBox", ns)
        if box is None:
            raise ValueError("LNEG WMS unit layer lacks a geographic extent")
        values = [float(box.findtext("w:" + key, namespaces=ns)) for key in
                  ("westBoundLongitude", "southBoundLatitude", "eastBoundLongitude", "northBoundLatitude")]
        if not -180 < values[0] < values[2] < 180 or not -85 < values[1] < values[3] < 85:
            raise ValueError("LNEG WMS unit layer extent is invalid")
        layers[name] = values
    if set(layers) != EXPECTED:
        raise ValueError("LNEG WMS unit layer list differs from its reviewed set")
    return source, layers


def tile_box(z, x, y, span=1):
    n = 2 ** z
    return [(x / n * 2 - 1) * MERCATOR, (1 - (y + span) / n * 2) * MERCATOR,
            ((x + span) / n * 2 - 1) * MERCATOR, (1 - y / n * 2) * MERCATOR]


def tile_for(lon, lat, z):
    n = 2 ** z
    lat = max(-85.05112878, min(85.05112878, lat))
    return int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)


def groups(layers, z):
    keys = set()
    for west, south, east, north in layers.values():
        x0, y1 = tile_for(west, south, z)
        x1, y0 = tile_for(east, north, z)
        for y in range(y0 // 4 * 4, y1 // 4 * 4 + 1, 4):
            for x in range(x0 // 4 * 4, x1 // 4 * 4 + 1, 4):
                keys.add((x, y))
    return sorted(keys)


def fetch_group(root, z, x, y, layer_names):
    directory = root / "groups"
    directory.mkdir(parents=True, exist_ok=True)
    receipt = directory / f"{z}-{x}-{y}.json"
    if receipt.exists():
        value = json.loads(receipt.read_bytes())
        path = Path(value["file"])
        if path.is_symlink() or path.stat().st_size != value["byteSize"] or sha256(path.read_bytes()) != value["sha256"]:
            raise ValueError("Previously retained LNEG WMS tile changed")
        return value
    parameters = {"service": "WMS", "request": "GetMap", "version": "1.3.0",
                  "layers": ",".join(layer_names), "styles": ",".join([""] * len(layer_names)),
                  "crs": "EPSG:3857", "bbox": ",".join(map(str, tile_box(z, x, y, 4))),
                  "width": "1024", "height": "1024", "format": "image/png", "transparent": "TRUE"}
    url = SERVICE + "?" + urllib.parse.urlencode(parameters)
    data = retrieve(url, 16 * 1024 ** 2)
    if not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("LNEG WMS GetMap did not return PNG raster bytes")
    with Image.open(io.BytesIO(data)) as image:
        if image.size != (1024, 1024):
            raise ValueError("LNEG WMS GetMap changed its tile dimensions")
        image.verify()
    value = {**retain(root / "originals", data, ".png"), "url": url,
             "zoom": z, "x": x, "y": y}
    partial = receipt.with_suffix(".json.partial")
    partial.write_text(json.dumps(value, sort_keys=True) + "\n")
    os.replace(partial, receipt)
    return value


def mbtiles(path, receipts, z):
    if path.exists():
        path.unlink()
    db = sqlite3.connect(path)
    try:
        db.executescript("CREATE TABLE metadata(name TEXT, value TEXT);"
                         "CREATE TABLE tiles(zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB,"
                         " UNIQUE(zoom_level,tile_column,tile_row));")
        db.executemany("INSERT INTO metadata VALUES(?,?)", [("name", "LNEG CGP1M retained WMS"),
            ("type", "overlay"), ("version", "1"), ("description", "Official LNEG 1:1M WMS raster"),
            ("format", "png"), ("minzoom", "8"), ("maxzoom", str(z)),
            ("bounds", "-31.5,29.5,-6,42.5")])
        for item in receipts:
            with Image.open(item["file"]) as source:
                image = source.convert("RGBA")
                for row in range(4):
                    for column in range(4):
                        tile = image.crop((column * 256, row * 256, (column + 1) * 256, (row + 1) * 256))
                        if not tile.getchannel("A").getbbox():
                            continue
                        buffer = io.BytesIO()
                        tile.save(buffer, "PNG", optimize=True)
                        x, y = item["x"] + column, item["y"] + row
                        db.execute("INSERT OR REPLACE INTO tiles VALUES(?,?,?,?)",
                                   (z, x, 2 ** z - 1 - y, buffer.getvalue()))
        db.commit()
        for level in range(z - 1, 7, -1):
            children = [(r[0], 2 ** (level + 1) - 1 - r[1]) for r in
                        db.execute("SELECT tile_column,tile_row FROM tiles WHERE zoom_level=?", (level + 1,))]
            for x, y in sorted({(x // 2, y // 2) for x, y in children}):
                image = Image.new("RGBA", (512, 512))
                for row in range(2):
                    for column in range(2):
                        record = db.execute("SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?",
                                            (level + 1, x * 2 + column, 2 ** (level + 1) - 1 - (y * 2 + row))).fetchone()
                        if record:
                            with Image.open(io.BytesIO(record[0])) as child:
                                image.paste(child.convert("RGBA"), (column * 256, row * 256))
                reduced = image.resize((256, 256), Image.Resampling.LANCZOS)
                if reduced.getchannel("A").getbbox():
                    buffer = io.BytesIO()
                    reduced.save(buffer, "PNG", optimize=True)
                    db.execute("INSERT INTO tiles VALUES(?,?,?,?)",
                               (level, x, 2 ** level - 1 - y, buffer.getvalue()))
            db.commit()
        return db.execute("SELECT count(*) FROM tiles").fetchone()[0]
    finally:
        db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--pmtiles-bin", type=Path, required=True)
    parser.add_argument("--zoom", type=int, choices=[10, 11], default=11)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    source, layers = capabilities(args.output / "originals")
    keys = groups(layers, args.zoom)
    if len(keys) > 2000:
        raise ValueError("LNEG 1:1M WMS tile budget exceeded")
    with ThreadPoolExecutor(max_workers=4) as workers:
        records = list(workers.map(lambda key: fetch_group(args.output, args.zoom, *key, sorted(layers)), keys))
    count = mbtiles(args.output / "map.mbtiles", records, args.zoom)
    archive = args.output / "map.pmtiles"
    subprocess.run([str(args.pmtiles_bin), "convert", str(args.output / "map.mbtiles"), str(archive)], check=True)
    subprocess.run([str(args.pmtiles_bin), "verify", str(archive)], check=True)
    report = {"service": SERVICE, "capabilities": source, "layers": layers,
              "groupCount": len(records), "tileCount": count, "maximumZoom": args.zoom,
              "pmtilesSha256": sha256(archive.read_bytes()), "pmtilesBytes": archive.stat().st_size}
    (args.output / "build-report.json").write_text(json.dumps(report, sort_keys=True) + "\n")
    print(json.dumps({"groups": len(records), "tiles": count, "pmtilesSha256": report["pmtilesSha256"]}))
