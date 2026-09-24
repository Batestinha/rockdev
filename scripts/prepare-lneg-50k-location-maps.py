#!/usr/bin/env python3
"""Convert retained 1:50k carta originals into LNEG location-map intake.

This is an operator staging tool. It keeps historical originals intact, adds
content-addressed printed legend crops, and defers insufficiently checked maps.
"""
import argparse
import datetime
import hashlib
import io
import json
import os
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from PIL import Image

Image.MAX_IMAGE_PIXELS = 500_000_000


CODE = re.compile(r"^[0-9]{2}-[A-D]{1,2}(?:_[0-9]{2}-[A-D])?$")
ATTRIBUTION = "LNEG — Laboratório Nacional de Energia e Geologia, I.P."
KIND = {"JPG": "RASTER", "ZIP": "RASTER", "JGW": "WORLD_FILE",
        "JGWX": "WORLD_FILE", "PDF": "PDF", "NOTES": "NOTES",
        "LEGEND_IMAGE": "LEGEND_IMAGE", "METADATA": "METADATA",
        "INDEX": "METADATA", "TERMS": "TERMS"}


def digest_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 ** 2), b""):
            digest.update(block)
    return digest.hexdigest()


def artifact_path(root, item):
    sha = item["sha256"]
    if not re.fullmatch(r"[a-f0-9]{64}", sha):
        raise ValueError("invalid retained artifact digest")
    key = f"discovery/artifacts/sha256/{sha[:2]}/{sha}"
    if item["key"] != key:
        raise ValueError("retained artifact path differs from its digest")
    path = root / key
    if path.is_symlink() or not path.is_file() or path.stat().st_size != item["byteSize"]:
        raise ValueError(f"retained artifact size differs: {sha}")
    return path


def verify(root, item, checked):
    sha = item["sha256"]
    if sha in checked:
        return
    path = artifact_path(root, item)
    if digest_file(path) != sha:
        raise ValueError(f"retained artifact hash differs: {sha}")
    checked.add(sha)


def retain_artifact(source, root, media_type):
    sha = digest_file(source)
    target = root / f"discovery/artifacts/sha256/{sha[:2]}/{sha}"
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if target.is_symlink() or target.stat().st_size != source.stat().st_size or digest_file(target) != sha:
            raise ValueError("retained printed legend changed")
    else:
        temporary = target.with_name(target.name + ".partial")
        with source.open("rb") as read, temporary.open("xb") as write:
            for block in iter(lambda: read.read(1024 ** 2), b""):
                write.write(block)
            write.flush()
            os.fsync(write.fileno())
        if digest_file(temporary) != sha:
            raise ValueError("printed legend changed during retention")
        os.chmod(temporary, 0o444)
        os.replace(temporary, target)
    return {"key": f"discovery/artifacts/sha256/{sha[:2]}/{sha}",
            "sha256": sha, "byteSize": source.stat().st_size, "mediaType": media_type}


def retain_image(source, root):
    return retain_artifact(source, root, "image/png")


def official_affine_review(sheet, profile, store):
    """Check official raster georeferencing plus at least one printed-frame fix."""
    originals = {item["kind"]: item["artifact"] for item in sheet["originals"]}
    world = originals.get("JGW") or originals.get("JGWX")
    raster, source_zip = originals.get("JPG"), originals.get("ZIP")
    if not world or not raster or not source_zip or profile["georeference"]["crs"] != "EPSG:3763":
        raise ValueError(f"{sheet['code']}: official georeferenced raster evidence is incomplete")
    with zipfile.ZipFile(artifact_path(store, source_zip)) as archive:
        names = archive.namelist()
        def single(suffixes):
            matches = [name for name in names if name.lower().endswith(suffixes)]
            if len(matches) != 1 or archive.getinfo(matches[0]).file_size > 256 * 1024 ** 2:
                raise ValueError(f"{sheet['code']}: official ZIP raster member is missing or oversized")
            return archive.read(matches[0])
        world_bytes = single((".jgw", ".jgwx"))
        image_bytes = single((".jpg", ".jpeg"))
        auxiliary = single((".jpg.aux.xml", ".jpeg.aux.xml"))
    if hashlib.sha256(world_bytes).hexdigest() != world["sha256"] or \
            hashlib.sha256(image_bytes).hexdigest() != raster["sha256"]:
        raise ValueError(f"{sheet['code']}: official ZIP differs from retained world file or image")
    crs = ElementTree.fromstring(auxiliary).findtext("SRS", default="")
    if 'AUTHORITY["EPSG","3763"]' not in crs:
        raise ValueError(f"{sheet['code']}: official ZIP has an unexpected source CRS")
    values = [float(line) for line in world_bytes.decode("ascii").split()]
    if len(values) != 6 or not 1 < values[0] < 10 or not -10 < values[3] < -1 or \
            abs(values[1]) > .1 or abs(values[2]) > .1:
        raise ValueError(f"{sheet['code']}: official raster affine is implausible")
    with Image.open(io.BytesIO(image_bytes)) as image:
        width, height = image.size
    if not 1000 <= width <= 30000 or not 1000 <= height <= 30000:
        raise ValueError(f"{sheet['code']}: official raster dimensions are implausible")
    def native(pixel):
        x, y = pixel
        return [values[0] * x + values[2] * y + values[4],
                values[1] * x + values[3] * y + values[5]]
    evidence = profile["georeference"]["evidence"]
    controls = [item for item in evidence["controls"] if item.get("detected")]
    if not controls or any(item["offsetMetres"] > 25 for item in controls):
        raise ValueError(f"{sheet['code']}: independent frame check is absent or misaligned")
    for item in evidence["controls"]:
        point = native(item.get("detectedPixel", item.get("expectedPixel")))
        reference = item.get("detectedNative", item["expectedNative"])
        if max(abs(point[i] - reference[i]) for i in (0, 1)) > .01:
            raise ValueError(f"{sheet['code']}: frame controls differ from official affine")
    corners = [native(pixel) for pixel in ((0, 0), (width - 1, 0),
                                          (width - 1, height - 1), (0, height - 1))]
    report = {"contract": "topomare.rockdev.lneg-official-affine-review.v1", "code": sheet["code"],
              "sourceCrs": "EPSG:3763", "worldFileSha256": world["sha256"],
              "rasterSha256": raster["sha256"], "zipSha256": source_zip["sha256"],
              "historicalProfileSha256": digest_file(profile["_path"]),
              "imageSize": [width, height], "affineCornersNative": corners,
              "checkedControlPoints": 4, "printedFrameControls": controls,
              "maximumPrintedOffsetMetres": max(item["offsetMetres"] for item in controls),
              "use": "local raster display only; not qualified scanning evidence"}
    with tempfile.TemporaryDirectory(prefix="lneg-affine-review-") as temporary:
        path = Path(temporary) / "report.json"
        path.write_text(json.dumps(report, ensure_ascii=False, sort_keys=True) + "\n")
        return retain_artifact(path, store, "application/json")


def printed_legend(sheet, profile, cartas, store, checked):
    originals = sheet["originals"]
    old = next((o for o in originals if o["kind"] == "LEGEND_IMAGE"), None)
    if old:
        verify(store, old["artifact"], checked)
        return old["artifact"], old["acquiredAt"]
    pdf = next(o for o in originals if o["kind"] == "PDF")
    pdf_path = artifact_path(store, pdf["artifact"])
    crop = profile["legendCropFraction"]
    if len(crop) != 4 or not all(isinstance(v, (float, int)) and 0 <= v <= 1 for v in crop):
        raise ValueError(f"{sheet['code']}: invalid printed legend crop")
    x, y, width, height = crop
    if width <= 0 or height <= 0 or x + width > 1 or y + height > 1:
        raise ValueError(f"{sheet['code']}: printed legend crop leaves its source")
    # PDF image coordinates are the profile's reviewed reference frame.
    with tempfile.TemporaryDirectory(prefix="lneg-printed-legend-") as temporary:
        root = Path(temporary)
        subprocess.run(["pdfimages", "-f", "1", "-l", "1", "-j", str(pdf_path), str(root / "image")],
                       check=True, timeout=120, stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        candidates = list(root.glob("image-*.jpg")) + list(root.glob("image-*.ppm"))
        if not candidates or max(p.stat().st_size for p in candidates) > 1024 ** 3:
            raise ValueError(f"{sheet['code']}: printed PDF image is unavailable or oversized")
        with Image.open(max(candidates, key=lambda p: p.stat().st_size)) as image:
            if image.width * image.height > 500_000_000:
                raise ValueError(f"{sheet['code']}: printed PDF image exceeds its pixel bound")
            left = round(x * image.width)
            top = round(y * image.height)
            right = min(image.width, left + max(1, round(width * image.width)))
            bottom = min(image.height, top + max(1, round(height * image.height)))
            image.crop((left, top, right, bottom)).convert("RGB").save(root / "legend.png", optimize=True)
        return retain_image(root / "legend.png", store), datetime.datetime.now(datetime.timezone.utc).isoformat()


def convert(sheet, profile, cartas, store, checked):
    code = sheet["code"]
    if not CODE.fullmatch(code) or not sheet.get("tiles") or not sheet.get("footprint"):
        raise ValueError(f"{code}: expected one retained spatial sheet")
    report = profile["georeference"]
    controls = [control for control in report["evidence"]["controls"] if control.get("detected")]
    if not controls:
        return None, {"code": code, "reason": "no independently detected printed-frame control",
                      "confirmedControls": len(controls)}
    profile_sha = digest_file(profile["_path"])
    evidence = next((o["artifact"] for o in sheet["originals"] if o["kind"] == "METADATA"
                     and o["artifact"]["sha256"] == profile_sha), None)
    if not evidence:
        raise ValueError(f"{code}: georeference report is absent from retained originals")
    display_report = evidence if len(controls) >= 3 else official_affine_review(sheet, profile, store)
    checked_control_points = len(controls) if len(controls) >= 3 else 4
    receipt_path = cartas / code / "acquisition.json"
    if receipt_path.is_symlink() or not receipt_path.is_file():
        raise ValueError(f"{code}: official acquisition receipt is missing")
    receipt = json.loads(receipt_path.read_bytes())
    if receipt.get("code") != code or receipt.get("sourcePage") != sheet["sourcePage"]:
        raise ValueError(f"{code}: acquisition receipt identifies a different sheet")
    received = {(o["sha256"], o["url"]) for o in receipt["originals"]}
    for original in sheet["originals"]:
        if original["kind"] in {"PDF", "JPG", "ZIP", "JGW", "JGWX", "NOTES", "TERMS"} and (
                original["artifact"]["sha256"], original["url"]) not in received:
            raise ValueError(f"{code}: retained original differs from its acquisition receipt")
    for original in sheet["originals"]:
        if original["kind"] in KIND:
            verify(store, original["artifact"], checked)
    verify(store, sheet["tiles"]["artifact"], checked)
    legend, acquired = printed_legend(sheet, profile, cartas, store, checked)
    verify(store, legend, checked)
    originals = [{"kind": KIND[original["kind"]], "artifact": original["artifact"],
                  "url": original["url"], "acquiredAt": original["acquiredAt"]}
                 for original in sheet["originals"] if original["kind"] in KIND]
    if not any(o["kind"] == "LEGEND_IMAGE" and o["artifact"]["sha256"] == legend["sha256"]
               for o in originals):
        pdf = next(o for o in sheet["originals"] if o["kind"] == "PDF")
        originals.append({"kind": "LEGEND_IMAGE", "artifact": legend,
                          "url": pdf["url"], "acquiredAt": acquired})
    identity = "cgp50k-" + code.lower().replace("_", "-")
    return {"id": identity, "scale": 50000, "title": sheet["title"],
            "sourcePage": sheet["sourcePage"], "footprint": sheet["footprint"],
            "alignmentErrorMetres": sheet["alignmentErrorMetres"],
            "georeference": {"sourceCrs": report["crs"], "checkedControlPoints": checked_control_points,
                             "report": display_report},
            "rights": {"attribution": ATTRIBUTION, "expression": "CC BY 4.0", "offlineAllowed": True},
            "originals": originals, "printedLegends": [legend], "tiles": sheet["tiles"]}, None


def release_profile(sheet, profiles, store, checked):
    path = profiles / f"{sheet['code']}.json"
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"{sheet['code']}: retained profile is missing")
    candidates = {o["artifact"]["sha256"]: o["artifact"] for o in sheet["originals"] if o["kind"] == "METADATA"}
    digest = digest_file(path)
    if digest not in candidates:
        # The working profile may have changed after the historical release.
        # Bind to the immutable copy actually used to derive its raster tiles.
        for artifact in candidates.values():
            if artifact["byteSize"] > 1024 ** 2 or artifact.get("mediaType") != "application/json":
                continue
            verify(store, artifact, checked)
            original_path = artifact_path(store, artifact)
            try:
                value = json.loads(original_path.read_bytes())
            except (ValueError, UnicodeError):
                continue
            if value.get("code") == sheet["code"] and "georeference" in value:
                path = original_path
                break
        else:
            raise ValueError(f"{sheet['code']}: release-bound georeference profile is missing")
    profile = json.loads(path.read_bytes())
    if profile.get("code") != sheet["code"]:
        raise ValueError("profile and sheet identities differ")
    profile["_path"] = path
    return profile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, required=True)
    parser.add_argument("--profiles", type=Path, required=True)
    parser.add_argument("--cartas", type=Path, required=True)
    parser.add_argument("--store", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--sheets", nargs="*", default=[])
    args = parser.parse_args()
    if args.release.stat().st_size > 16 * 1024 ** 2:
        raise ValueError("historical release exceeds 16 MiB")
    release = json.loads(args.release.read_bytes())
    if release.get("contract") != "topomare.rockdev.local-cartas.v1":
        raise ValueError("expected an immutable historical carta release")
    maps, deferred, checked = [], [], set()
    for sheet in sorted(release["sheets"], key=lambda value: value["code"]):
        if args.sheets and sheet["code"] not in args.sheets:
            continue
        if not sheet.get("tiles"):
            continue
        profile = release_profile(sheet, args.profiles, args.store, checked)
        mapped, pending = convert(sheet, profile, args.cartas, args.store, checked)
        if mapped:
            maps.append(mapped)
            print(f"ready {sheet['code']}", flush=True)
        if pending:
            deferred.append(pending)
            print(f"deferred {sheet['code']}: {pending['reason']}", flush=True)
    packet = {"schemaVersion": 1, "contract": "topomare.rockdev.lneg-map-intake.v1",
              "sourceReleaseSha256": release["manifestSha256"], "maps": maps, "deferred": deferred}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(args.output.suffix + ".partial")
    with temporary.open("x", encoding="utf8") as output:
        json.dump(packet, output, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        output.write("\n")
        output.flush()
        os.fsync(output.fileno())
    os.replace(temporary, args.output)
    print(json.dumps({"ready": len(maps), "deferred": len(deferred), "verifiedArtifacts": len(checked)}))


if __name__ == "__main__":
    main()
