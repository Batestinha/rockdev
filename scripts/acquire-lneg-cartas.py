#!/usr/bin/env python3
"""Retain official carta originals and metadata; no live map API is used."""
import argparse
import datetime
import hashlib
import json
import os
import time
from pathlib import Path
import re
import urllib.parse
import urllib.request

CODE = re.compile(r"^[0-9]{2}-[A-D]{1,2}(?:_[0-9]{2}-[A-D])?$")
HOSTS = {"geoportal.lneg.pt", "www.lneg.pt"}


def hash_file(path):
    digest=hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda:source.read(1024**2),b''):digest.update(block)
    return digest.hexdigest()


def atomic(path, value):
    temporary = path.with_suffix(path.suffix + ".partial")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf8")
    os.replace(temporary, path)


def retain(url, path, maximum):
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or parsed.hostname not in HOSTS or parsed.username:
        raise ValueError("original URL is outside the official LNEG collection")
    receipt_path = path.with_suffix(path.suffix + ".receipt.json")
    if receipt_path.exists() and path.exists():
        receipt = json.loads(receipt_path.read_bytes())
        if receipt["url"] != url or path.stat().st_size != receipt["byteSize"] or hash_file(path) != receipt["sha256"]:
            raise ValueError("retained original changed")
        return receipt
    temporary = path.with_suffix(path.suffix + ".partial")
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "RockDev-local-cartas/1"}), timeout=45) as response, temporary.open("wb") as output:
        target = urllib.parse.urlsplit(response.url)
        if target.scheme != "https" or target.hostname not in HOSTS:
            raise ValueError("LNEG download redirected outside its official origin")
        if int(response.headers.get("Content-Length", "0")) > maximum:
            raise ValueError("original exceeds its retained byte bound")
        size, digest = 0, hashlib.sha256()
        started=time.monotonic()
        while chunk := response.read(1024**2):
            if time.monotonic()-started>180:raise TimeoutError("official source exceeded total read budget")
            size += len(chunk)
            if size > maximum:
                raise ValueError("original exceeds its retained byte bound")
            digest.update(chunk)
            output.write(chunk)
        media_type = response.headers.get("Content-Type", "").split(";")[0]
    if path.suffix == ".pdf" and not temporary.open('rb').read(5) == b"%PDF-":
        raise ValueError("LNEG returned a form/error instead of the requested PDF")
    if path.suffix == ".zip" and not temporary.open('rb').read(4) == b"PK\x03\x04":
        raise ValueError("LNEG returned a form/error instead of the requested ZIP")
    receipt = {"url": url, "sha256": digest.hexdigest(), "byteSize": size, "mediaType": media_type,
        "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "attribution": "LNEG — Laboratório Nacional de Energia e Geologia, I.P."}
    os.replace(temporary, path)
    atomic(receipt_path, receipt)
    return receipt


def acquire(sheet, root):
    code = sheet["code"]
    if not CODE.fullmatch(code):
        raise ValueError("invalid carta identifier")
    directory = root / code
    directory.mkdir(parents=True, exist_ok=True)
    manifest = {"schemaVersion": 1, "code": code, "title": sheet["title"], "year": sheet["year"],
                "sourcePage": sheet["sourcePage"], "status": "UNPUBLISHED", "originals": []}
    if not sheet.get("published"):
        atomic(directory / "acquisition.json", manifest)
        return manifest
    metadata = retain(sheet["sourcePage"], directory / "official-metadata.html", 4*1024**2)
    pdf = retain(sheet["sourcePdf"], directory / "map.pdf", 96*1024**2)
    page = (directory / "official-metadata.html").read_text(encoding="utf8")
    links = re.findall(r'["\']([^"\']*RequestDownload[^"\']*)["\']', page)
    # Normal terms/statistics download flow is recorded for the subsequent ZIP
    # acquisition. This script never synthesizes acceptance or a download URL.
    manifest.update(status="DOCUMENTS", originals=[{"kind": "METADATA", "file": "official-metadata.html", **metadata},
        {"kind": "PDF", "file": "map.pdf", **pdf}],
        downloadRequests=[urllib.parse.urljoin(sheet["sourcePage"], link.replace("&amp;", "&")) for link in links],
        spatialStatus="AWAITING_GEOREFERENCED_ORIGINAL",
        diagnostics=["Georeferenced ZIP and explanatory notes require the ordinary LNEG download form"])
    atomic(directory / "acquisition.json", manifest)
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--inventory", type=Path, required=True)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--sheets", nargs="*", default=[])
    arguments = parser.parse_args()
    if arguments.inventory.stat().st_size > 4*1024**2:
        raise ValueError("inventory exceeds its bound")
    sheets = json.loads(arguments.inventory.read_bytes())["sheets"]
    selected = [s for s in sheets if not arguments.sheets or s["code"] in arguments.sheets]
    selected.sort(key=lambda s: (s["code"] not in ("38-B", "34-B"), s["code"] != "38-B", s["code"]))
    for sheet in selected:
        result = acquire(sheet, arguments.root)
        print(json.dumps({"code": result["code"], "status": result["status"]}), flush=True)
