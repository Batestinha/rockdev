#!/usr/bin/env python3
"""Digest retained LNEG originals into immutable, independently versioned releases.

Per-sheet profiles bind pixel crops, printed symbols and georeferencing evidence.
OCR without such a profile remains unclassified text, never lithology evidence.
"""
from __future__ import annotations
import argparse
import csv
import datetime
from decimal import Decimal
import hashlib
import io
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid


def canonical(value):
    """Match contracts/canonical-json.ts, including expanded finite numbers.

    Python's JSON encoder retains integral .0 suffixes and exponent notation;
    both change the digest after the application parses the same JSON.
    """
    def serialize(item):
        if item is None:
            return "null"
        if isinstance(item, bool):
            return "true" if item else "false"
        if isinstance(item, str):
            return json.dumps(item, ensure_ascii=False)
        if isinstance(item, int):
            if abs(item) > 2**53 - 1:
                raise ValueError("integer exceeds the shared JSON exact range")
            return str(item)
        if isinstance(item, float):
            if not math.isfinite(item):
                raise ValueError("non-finite number is not valid JSON")
            if item == 0:
                return "0"
            text = format(Decimal(repr(item)), "f")
            return text.rstrip("0").rstrip(".") if "." in text else text
        if isinstance(item, (list, tuple)):
            return "[" + ",".join(serialize(child) for child in item) + "]"
        if isinstance(item, dict):
            if not all(isinstance(key, str) for key in item):
                raise TypeError("canonical JSON requires string object keys")
            return "{" + ",".join(serialize(key) + ":" + serialize(item[key]) for key in sorted(item)) + "}"
        raise TypeError("value is not representable as JSON")
    return serialize(value).encode("utf-8")


def file_sha(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for part in iter(lambda: source.read(1024**2), b""):
            digest.update(part)
    return digest.hexdigest()


def retain(path, store, media_type):
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 2 * 1024**3:
        raise ValueError("derived artifact is not one bounded regular file")
    digest = file_sha(path)
    key = "discovery/artifacts/sha256/" + digest[:2] + "/" + digest
    target = store / key
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if file_sha(target) != digest:
            raise ValueError("retained artifact checksum changed")
    else:
        partial = target.with_suffix(".partial")
        shutil.copyfile(path, partial)
        os.replace(partial, target)
        target.chmod(0o444)
    return {"key": key, "sha256": digest, "byteSize": path.stat().st_size, "mediaType": media_type}


def run(command, timeout=600):
    result = subprocess.run(command, capture_output=True, timeout=timeout, text=True)
    if result.returncode:
        stderr = result.stderr.strip()
        stdout = result.stdout.strip()
        detail = stderr or stdout or "no diagnostic output"
        raise RuntimeError(f"{command[0]} failed with exit code {result.returncode}: {detail[-4000:]}")
    return result.stdout


def profile_crop(profile, width, height):
    """Resolve an absolute reviewed crop or a generated normalized crop."""
    crop = profile.get("legendCrop")
    if crop is None and profile.get("legendCropFraction"):
        values = profile["legendCropFraction"]
        if len(values) != 4 or any(type(value) not in (int,float) or not math.isfinite(value) for value in values):
            raise ValueError("legend crop fraction must contain four finite numbers")
        x,y,w,h = values
        if min(x,y)<0 or min(w,h)<=0 or x+w>1 or y+h>1:
            raise ValueError("legend crop fraction is outside its original")
        crop = [round(x*width),round(y*height),max(1,round(w*width)),max(1,round(h*height))]
    return crop


def ocr_lines(tsv):
    """Keep source coordinates and confidence; PT source text is never translated in place."""
    groups = {}
    for row in csv.DictReader(io.StringIO(tsv), delimiter="\t", quoting=csv.QUOTE_NONE):
        if row.get("level") != "5" or not row.get("text", "").strip():
            continue
        key = tuple(row[k] for k in ("page_num", "block_num", "par_num", "line_num"))
        groups.setdefault(key, []).append(row)
    result = []
    for rows in groups.values():
        text = " ".join(r["text"] for r in rows).strip()
        if len(text) < 3:
            continue
        left, top = min(int(r["left"]) for r in rows), min(int(r["top"]) for r in rows)
        right = max(int(r["left"])+int(r["width"]) for r in rows)
        bottom = max(int(r["top"])+int(r["height"]) for r in rows)
        result.append({"text": text[:4000], "box": [left, top, max(1,right-left), max(1,bottom-top)],
                       "confidence": max(0,min(1,sum(float(r["conf"]) for r in rows)/len(rows)/100))})
    return result


def digest_sheet(directory, store, output, profile=None, ocr=True):
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = 180_000_000
    source = json.loads((directory / "acquisition.json").read_bytes())
    code = source["code"]
    sheet = {"code": code, "title": source["title"], "edition": str(source.get("year") or "unknown"),
        "year": source.get("year"), "sourcePage": source["sourcePage"], "status": source["status"],
        "originals": [], "legend": [], "footprint": None, "tiles": None, "alignmentErrorMetres": None,
        "diagnostics": list(source.get("diagnostics", []))}
    if source["status"] == "UNPUBLISHED":
        return sheet, []
    for original in source["originals"]:
        path = directory / original["file"]
        if path.resolve().parent != directory.resolve() or file_sha(path) != original["sha256"] or path.stat().st_size != original["byteSize"]:
            raise ValueError("retained carta original differs from its receipt")
        artifact = retain(path, store, original["mediaType"] or "application/octet-stream")
        kind="JGWX" if original["file"].lower().endswith(".jgwx") else original["kind"]
        sheet["originals"].append({k: original[k] for k in ("url", "acquiredAt", "attribution")} | {"kind":kind,"artifact": artifact})
    acquisition_artifact=retain(directory/"acquisition.json",store,"application/json")
    sheet["originals"].append({"kind":"METADATA","artifact":acquisition_artifact,"url":source["sourcePage"],
        "acquiredAt":max(original["acquiredAt"] for original in source["originals"]),
        "attribution":"RockDev — complete retained LNEG acquisition inventory and source receipts"})
    if any(original["kind"] in ("ZIP","NOTES") for original in source["originals"]):
        sheet["diagnostics"].append("Complete ZIP and auxiliary notes retained with their hash-bound acquisition inventory")
    pdf = next((o for o in source["originals"] if o["kind"] == "PDF"), None)
    if pdf is None:
        raise ValueError("published sheet is missing its retained original PDF")
    if profile and profile.get("sourcePdfSha256") != pdf["sha256"]:
        raise ValueError("sheet profile belongs to another original")
    work = output / code
    work.mkdir(parents=True, exist_ok=True)
    if profile:
        profile_bytes=canonical(profile);profile_path=work/("profile-"+hashlib.sha256(profile_bytes).hexdigest()+".json")
        if not profile_path.exists():profile_path.write_bytes(profile_bytes)
        artifact=retain(profile_path,store,"application/json")
        if not any(item["artifact"]["sha256"]==artifact["sha256"] for item in sheet["originals"]):
            sheet["originals"].append({"kind":"METADATA","artifact":artifact,"url":source["sourcePage"],
                "acquiredAt":max(item["acquiredAt"] for item in sheet["originals"]),
                "attribution":"RockDev — retained sheet-specific digestion profile derived from the bound LNEG originals"})
    # Profiles and OCR caches are tied to the exact PDF and profile digest.
    profile_sha = hashlib.sha256(canonical(profile)).hexdigest()
    identity = {"pdfSha256": pdf["sha256"], "profileSha256": profile_sha, "engine": "tesseract-por-eng-v1"}
    ocr_path = work / (hashlib.sha256(canonical(identity)).hexdigest()+".tsv")
    image_path = work / "sheet-preview.png"
    if ocr and not ocr_path.exists():
        with tempfile.TemporaryDirectory(prefix="carta-ocr-") as temporary:
            root = Path(temporary)
            run(["pdfimages", "-f", "1", "-l", "1", "-j", str(directory/pdf["file"]), str(root/"image")])
            images = list(root.glob("image-*.jpg")) + list(root.glob("image-*.ppm"))
            if not images:
                run(["pdftoppm", "-f", "1", "-l", "1", "-singlefile", "-r", "200", "-png", str(directory/pdf["file"]), str(root/"page")])
                images = [root/"page.png"]
            chosen = max(images, key=lambda p: p.stat().st_size)
            with Image.open(chosen) as raw:
                image = raw.convert("RGB")
            preview = image.copy()
            preview.thumbnail((1800,1800))
            preview.save(image_path)
            if profile:
                if profile.get("sourcePdfSha256") != pdf["sha256"]:
                    raise ValueError("sheet profile belongs to another original")
                crop = profile_crop(profile,image.width,image.height)
                if crop:
                    x,y,w,h = crop
                    if min(x,y)<0 or min(w,h)<=0 or x+w>image.width or y+h>image.height:
                        raise ValueError("legend crop is outside its bound original")
                    image = image.crop((x,y,x+w,y+h))
            image.save(root/"ocr.png")
            text = run(["tesseract",str(root/"ocr.png"),"stdout","-l","por+eng","--psm","3","tsv"],900)
            if len(text.encode()) > 16*1024**2:
                raise ValueError("OCR output exceeds its byte bound")
            partial = ocr_path.with_suffix(".partial")
            partial.write_text(text)
            os.replace(partial,ocr_path)
    if ocr_path.exists():
        artifact = retain(ocr_path,store,"text/tab-separated-values")
        sheet["originals"].append({"kind":"OCR","artifact":artifact,"url":pdf["url"],"acquiredAt":pdf["acquiredAt"],"attribution":pdf["attribution"]})
        lines = ocr_lines(ocr_path.read_text())
        # Only a bound per-sheet legend crop is described as legend text.
        # Whole-sheet OCR contains coordinate labels and settlement names too.
        crop = profile_crop(profile,1,1) if profile and profile.get("legendCrop") else None
        # A normalized crop is resolved against the native PDF below; OCR line
        # coordinates are already relative to the cropped image here.
        if profile and (profile.get("legendCrop") or profile.get("legendCropFraction")):
            if profile.get("legendCropFraction"):
                with tempfile.TemporaryDirectory(prefix="carta-crop-size-") as temporary:
                    root=Path(temporary)
                    run(["pdfimages","-f","1","-l","1","-j",str(directory/pdf["file"]),str(root/"image")])
                    images=list(root.glob("image-*.jpg"))+list(root.glob("image-*.ppm"))
                    if not images:raise ValueError("Legend crop requires the bound native PDF image")
                    with Image.open(max(images,key=lambda p:p.stat().st_size)) as native:
                        crop=profile_crop(profile,native.width,native.height)
            else:crop=profile["legendCrop"]
            for index,line in enumerate(lines[:500]):
                sheet["legend"].append({"symbolId":"ocr-"+str(index+1),"category":"UNCLASSIFIED","originalPt":line["text"],
                    "english":None,"status":"OCR","swatch":None,"colour":None,"pattern":None,
                    "sourceBox":[line["box"][0]+crop[0],line["box"][1]+crop[1],*line["box"][2:]],"confidence":line["confidence"]})
        else:
            sheet["diagnostics"].append("Whole-sheet OCR retained; legend crop and printed symbol association await sheet-specific review")
    if profile and profile.get("entries"):
        # An operator-reviewed profile retains Portuguese and English separately.
        sheet["legend"] = profile["entries"]
    if profile and profile.get("printedEntries"):
        # Source coordinates and literal transcriptions are sheet-specific. These
        # assisted entries remain OCR/unqualified until an independent review.
        with tempfile.TemporaryDirectory(prefix="carta-printed-legend-") as temporary:
            root = Path(temporary)
            run(["pdfimages", "-f", "1", "-l", "1", "-j", str(directory/pdf["file"]), str(root/"image")])
            images = list(root.glob("image-*.jpg")) + list(root.glob("image-*.ppm"))
            if not images:
                raise ValueError("Printed legend profile requires the bound native PDF image")
            with Image.open(max(images, key=lambda p:p.stat().st_size)) as native:
                original = native.convert("RGB")
            def extract(box, target):
                x,y,w,h = box
                if any(type(v) is not int for v in box) or min(x,y)<0 or min(w,h)<=0 or x+w>original.width or y+h>original.height:
                    raise ValueError("Printed legend crop is outside its original")
                original.crop((x,y,x+w,y+h)).save(target)
                return retain(target,store,"image/png")
            legend_crop=profile_crop(profile,original.width,original.height)
            legend_image = extract(legend_crop, root/"legend.png")
            sheet["originals"].append({"kind":"LEGEND_IMAGE","artifact":legend_image,
                **{k:pdf[k] for k in ("url","acquiredAt","attribution")}})
            if len(profile["printedEntries"])>500:
                raise ValueError("Printed legend exceeds its entry bound")
            sheet["legend"] = []
            for index,entry in enumerate(profile["printedEntries"]):
                sheet["legend"].append({"symbolId":entry["symbolId"],"category":entry["category"],
                    "originalPt":entry["originalPt"],"english":entry.get("english"),"status":"OCR",
                    "swatch":extract(entry["swatchBox"],root/(str(index)+".png")),"colour":None,
                    "pattern":entry.get("pattern"),"sourceBox":entry["sourceBox"],"confidence":entry.get("confidence",0.9)})
            sheet["diagnostics"].append("Printed legend transcription and translations are assisted and await independent review; shared swatches preserve their complete printed symbol groups")
    regions = []
    if profile and profile.get("georeference"):
        sheet,regions = spatial_digest(sheet,source,directory,store,work,profile)
    return sheet, regions


def complete_geographic_regions(regions,footprint,unknown):
    """Normalize in the published CRS, then retain every remaining frame gap."""
    from shapely import make_valid,set_precision
    from shapely.geometry import shape,mapping,Polygon,MultiPolygon,box
    from shapely.ops import unary_union
    # A shared, sub-millimetre grid avoids unstable near-collinear overlays
    # between the ingestion and database GEOS versions.
    grid=1e-11
    frame=set_precision(shape(footprint),grid)
    if frame.is_empty or not frame.is_valid or frame.geom_type not in ('Polygon','MultiPolygon'):
        raise ValueError('Published map frame must be a valid polygon')
    def polygons(geometry):
        geometry=make_valid(geometry)
        if geometry.geom_type in ('Polygon','MultiPolygon'):return set_precision(geometry,grid)
        parts=[polygons(part) for part in getattr(geometry,'geoms',[])]
        return unary_union([part for part in parts if not part.is_empty]) if parts else Polygon()
    def fits(geometry):
        members=[geometry] if geometry.geom_type=='Polygon' else list(geometry.geoms)
        return len(members)<=1000 and all(len(p.interiors)<1000 and
            all(len(r.coords)<=20000 for r in [p.exterior,*p.interiors]) for p in members)
    def bounded(geometry,depth=0):
        if fits(geometry):return [geometry]
        if depth>=32:raise ValueError('Carta region cannot be subdivided within its geometry budget')
        if geometry.geom_type=='MultiPolygon':
            simple=[];parts=[]
            for member in geometry.geoms:
                if fits(member):simple.append(member)
                else:parts.extend(bounded(member,depth+1))
            for start in range(0,len(simple),1000):
                group=simple[start:start+1000]
                parts.append(group[0] if len(group)==1 else MultiPolygon(group))
            return parts
        left,bottom,right,top=geometry.bounds
        if right-left>=top-bottom:
            middle=round((left+right)/(2*grid))*grid
            if not left<middle<right:raise ValueError('Carta subdivision exhausted its precision grid')
            cutters=[box(left,bottom,middle,top),box(middle,bottom,right,top)]
        else:
            middle=round((bottom+top)/(2*grid))*grid
            if not bottom<middle<top:raise ValueError('Carta subdivision exhausted its precision grid')
            cutters=[box(left,bottom,right,middle),box(left,middle,right,top)]
        parts=[]
        for cutter in cutters:
            piece=polygons(geometry.intersection(set_precision(cutter,grid)))
            if not piece.is_empty:parts.extend(bounded(piece,depth+1))
        return parts
    result=[];retained=[]
    def append(region,geometry):
        parts=bounded(geometry)
        for index,part in enumerate(parts):
            result.append({**region,'id':region['id'] if len(parts)==1 else region['id']+'-part-'+str(index+1),
                'geometry':mapping(part)})
            if len(result)>100000:raise ValueError('Sheet subdivision exceeds the retained region budget')
    for region in regions:
        geometry=polygons(polygons(shape(region['geometry'])).intersection(frame))
        if geometry.is_empty:continue
        if not geometry.is_valid:raise ValueError('Published carta region is invalid')
        append(region,geometry);retained.append(geometry)
    # Projection and coordinate rounding can open slivers or make a native
    # remainder self-intersect. Compute the remainder in the final CRS instead.
    missing=polygons(frame.difference(unary_union(retained)))
    if not missing.is_empty:append(unknown,missing)
    return result


def spatial_digest(sheet,source,directory,store,work,profile):
    import numpy as np
    import rasterio
    from rasterio.features import shapes
    from rasterio.transform import Affine
    from rasterio.warp import transform_geom
    from shapely.geometry import shape,mapping,Polygon
    from shapely import make_valid
    import importlib.util
    spec=importlib.util.spec_from_file_location("raster_build",Path(__file__).with_name("build-lneg-geology-raster.py"))
    builder=importlib.util.module_from_spec(spec);spec.loader.exec_module(builder)
    geo=profile["georeference"]
    if geo.get("crs") not in ("EPSG:3763","ESRI:102164") or not geo.get("evidence") or not 0<=geo.get("alignmentErrorMetres",-1)<=1000:
        raise ValueError("carta requires explicit CRS and checked alignment evidence")
    image=next(o for o in source["originals"] if o["kind"]=="JPG" and o["sha256"]==profile.get("classification",{}).get("sourceJpgSha256"))
    world_sha=geo.get("sourceWorldFileSha256",geo.get("sourceJgwSha256"))
    world=next(o for o in source["originals"] if (o["kind"] in ("JGW","JGWX") or o["file"].lower().endswith(".jgwx")) and o["sha256"]==world_sha)
    world_bytes=(directory/world["file"]).read_bytes()
    if world["kind"]=="JGWX" or world["file"].lower().endswith(".jgwx"):world_bytes=world_bytes.replace(b',',b'.')
    affine=builder.parse_world_file(world_bytes)
    transform=Affine(affine["a"],affine["b"],affine["c"]-(affine["a"]+affine["b"])/2,
                     affine["d"],affine["e"],affine["f"]-(affine["d"]+affine["e"])/2)
    maximum_dimension=profile.get("classification",{}).get("maximumAnalysisDimension",4096)
    if type(maximum_dimension) is not int or not 512<=maximum_dimension<=4096:
        raise ValueError("classification analysis dimension must be an integer from 512 to 4096")
    with rasterio.open(directory/image["file"]) as src:
        # Bound memory; the coarser analysis pixel size is included in uncertainty.
        # Raster tiles below continue to use the original JPG/JGW at full size.
        step=max(1,int(np.ceil(max(src.width,src.height)/maximum_dimension)))
        rgb=src.read([1,2,3],out_shape=(3,src.height//step,src.width//step))
        transform=transform*Affine.scale(src.width/rgb.shape[2],src.height/rgb.shape[1])
    native_footprint=shape(geo.get("mapBoundary",geo.get("mapBoundary3763")))
    if not native_footprint.is_valid or native_footprint.is_empty:
        raise ValueError("reviewed map frame must be a valid native polygon")
    raster_frame=Polygon([transform*(0,0),transform*(rgb.shape[2],0),transform*(rgb.shape[2],rgb.shape[1]),transform*(0,rgb.shape[1])])
    if native_footprint.difference(raster_frame).area>max(.01,native_footprint.area*1e-8):
        raise ValueError('The retained JPG/JGW does not cover its declared map frame')
    from rasterio.features import geometry_mask
    frame=geometry_mask([mapping(native_footprint)],out_shape=rgb.shape[1:],transform=transform,invert=True)
    footprint=transform_geom(geo["crs"],"EPSG:4326",mapping(native_footprint),precision=9)
    labels=np.zeros(rgb.shape[1:],dtype=np.uint16)
    conflict=np.zeros_like(frame)
    pixels=np.moveaxis(rgb,0,2).astype(np.float32)
    # Every colour/pattern template belongs to this sheet's exact JPG and symbol.
    templates=profile.get("classification",{})
    if templates.get("sourceJpgSha256") != image["sha256"]:
        raise ValueError("segmentation templates do not bind this sheet's JPG")
    if len(templates.get("symbols", [])) > 500:
        raise ValueError("sheet classification supports at most 500 bound symbol templates")
    entries={e["symbolId"]:e for e in sheet["legend"]}
    symbols=[]
    for index,template in enumerate(templates.get("symbols",[]),1):
        if template["symbolId"] not in entries or not 0<template["colourTolerance"]<=30:
            raise ValueError("each template needs its printed sheet symbol and bounded tolerance")
        colour=np.asarray(template["rgb"],dtype=np.float32)
        if colour.shape!=(3,) or not np.all(np.isfinite(colour)) or np.any(colour<0) or np.any(colour>255):
            raise ValueError("sheet colour must be one bounded RGB sample")
        mask=np.linalg.norm(pixels-colour,axis=2)<=template["colourTolerance"]
        # Patterned units require explicit, retained masks produced from that
        # sheet's texture classifier; never reinterpret a common colour globally.
        if template.get("patternMask"):
            binding=template["patternMask"];path=directory/binding["file"]
            if path.resolve().parent!=directory.resolve() or file_sha(path)!=binding["sha256"]:
                raise ValueError("sheet pattern mask changed")
            with rasterio.open(path) as ds:
                if ds.shape!=frame.shape or ds.transform!=transform:raise ValueError("pattern mask grid differs from source")
                mask &= ds.read(1)>0
        mask &= frame
        conflict |= mask & (labels>0)
        labels[mask]=index
        symbols.append(template["symbolId"])
    labels[conflict]=65535
    # Unmatched pixels, lettering, contacts and overlapping classes remain explicit.
    regions=[]
    uncertainty=max(25,25+geo["alignmentErrorMetres"]+max(float(templates.get("extractionErrorMetres",0)),affine["nativePixelMetres"]*step*2**.5))
    # Vectorize only classified/conflicting pixels. One normalized UNKNOWN
    # remainder below represents all unmatched paper, labels and contacts; this
    # avoids thousands of one-pixel unknown fragments and keeps raster-only
    # sheets to one honest coverage region.
    for geometry,value in shapes(labels,mask=frame & (labels!=0),transform=transform,connectivity=4):
        polygon=make_valid(shape(geometry)).intersection(native_footprint)
        if polygon.is_empty or polygon.area<25:continue
        # Keep contact uncertainty as metadata; this provisional release is never
        # eligible for scanning prevention, even when a colour match is strong.
        symbol=symbols[int(value)-1] if 0<int(value)<65535 else None
        entry=entries.get(symbol,{})
        polygon=polygon.simplify(max(1,affine["nativePixelMetres"]),preserve_topology=True)
        if polygon.geom_type not in ("Polygon","MultiPolygon"):continue
        geometry=transform_geom(geo["crs"],"EPSG:4326",mapping(polygon),precision=9)
        regions.append({"code":sheet["code"],"id":str(len(regions)+1),"symbolId":symbol,
            "confidence":"CONFLICT" if int(value)==65535 else "PROVISIONAL" if symbol else "UNKNOWN",
            "uncertaintyMetres":uncertainty,"geometry":geometry,
            "properties":{"name":entry.get("originalPt","Unknown printed map region"),"lithology":None,"age":None,
                "method":"sheet-specific colour/pattern segmentation; unverified","sourceSha256":image["sha256"]}})
        if len(regions)>100000:raise ValueError("sheet segmentation exceeds the retained region budget")
    regions=complete_geographic_regions(regions,footprint,
        {"code":sheet["code"],"id":"unmapped","symbolId":None,"confidence":"UNKNOWN",
         "uncertaintyMetres":uncertainty,
         "properties":{"name":"Unclassified printed map area","lithology":None,"age":None,
             "method":"remaining published map frame after bounded sheet-specific segmentation","sourceSha256":image["sha256"]}})
    cutline=work/"map-frame.json";cutline.write_bytes(canonical({"type":"Feature","properties":{},"geometry":footprint}))
    tile_identity=hashlib.sha256(canonical({"jpg":image["sha256"],"jgw":world["sha256"],"georeference":geo,"engine":"gdal-local-carta-v1"})).hexdigest()
    pmtiles=work/("map-"+tile_identity+".pmtiles")
    if not pmtiles.exists():
        with tempfile.TemporaryDirectory(prefix="carta-tiles-") as temporary:
            warped=Path(temporary)/"map.tif";mbtiles=Path(temporary)/"map.mbtiles"
            # Give GDAL the exact retained world file, including rotated grids.
            bound_image=Path(temporary)/"map.jpg";bound_world=Path(temporary)/"map.jgw"
            shutil.copyfile(directory/image["file"],bound_image)
            bound_world.write_bytes(world_bytes)
            resolution=156543.03392804097/(2**15)
            run(["gdalwarp","-q","-s_srs",geo["crs"],"-t_srs","EPSG:3857","-dstalpha","-cutline",str(cutline),"-crop_to_cutline",
                 "-tr",str(resolution),str(resolution),"-tap","-co","COMPRESS=DEFLATE",str(bound_image),str(warped)])
            run(["gdal_translate","-q","-of","MBTILES","-co","TILE_FORMAT=PNG",str(warped),str(mbtiles)])
            run(["gdaladdo","-q","-r","average",str(mbtiles),"2","4","8","16","32","64","128"])
            run(["pmtiles","convert",str(mbtiles),str(pmtiles)])
            run(["pmtiles","verify",str(pmtiles)])
    with pmtiles.open('rb') as archive:header=archive.read(127)
    if len(header)!=127 or not 8<=header[100]<=header[101]<=15:raise ValueError('Carta tiles exceed their supported zoom range')
    builder.inspect_pmtiles(pmtiles,header[100],header[101])
    sheet.update(status="PROVISIONAL",footprint=footprint,alignmentErrorMetres=geo["alignmentErrorMetres"],
        tiles={"artifact":retain(pmtiles,store,"application/vnd.pmtiles"),"minimumZoom":header[100],"maximumZoom":header[101]})
    sheet["diagnostics"].append(("Raster-only local sheet; printed unit boundaries remain unknown and eligible for scanning" if not symbols else
        "Provisional sheet-specific extraction; contacts, unknowns and conflicts remain eligible for scanning"))
    return sheet,regions


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--originals",type=Path,required=True)
    parser.add_argument("--store",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--profiles",type=Path)
    parser.add_argument("--sheets",nargs="*",default=[])
    parser.add_argument("--without-ocr",action="store_true")
    args=parser.parse_args();args.output.mkdir(parents=True,exist_ok=True)
    sheets,regions=[],[]
    paths=sorted(args.originals.glob("*/acquisition.json"),key=lambda p:(p.parent.name not in ("38-B","34-B"),p.parent.name!="38-B",p.parent.name))
    for path in paths:
        if args.sheets and path.parent.name not in args.sheets:continue
        profile_path=args.profiles/(path.parent.name+".json") if args.profiles else None
        profile=json.loads(profile_path.read_bytes()) if profile_path and profile_path.exists() else None
        sheet,parts=digest_sheet(path.parent,args.store,args.output,profile,not args.without_ocr)
        sheets.append(sheet);regions.extend(parts)
        print(json.dumps({"code":sheet["code"],"status":sheet["status"],"legendEntries":len(sheet["legend"]),"regions":len(parts)}),flush=True)
    if not sheets:raise ValueError("no retained cartas selected")
    release={"schemaVersion":1,"contract":"topomare.rockdev.local-cartas.v1","derivation":"LNEG_SHEET_DIGEST_V1",
        "createdAt":max(o["acquiredAt"] for s in sheets for o in s["originals"]),
        "status":"PROVISIONAL" if any(s["tiles"] for s in sheets) else "DOCUMENTS",
        "rankingAllowed":False,"exclusionAllowed":False,"sheets":sheets,"regions":regions}
    digest=hashlib.sha256(canonical(release)).hexdigest()
    release.update(id=str(uuid.uuid5(uuid.NAMESPACE_URL,"lneg-carta:"+digest)),manifestSha256=digest)
    (args.output/(digest+".json")).write_bytes(canonical(release))
    print(json.dumps({"releaseId":release["id"],"manifestSha256":digest,"sheets":len(sheets),"regions":len(regions)}),flush=True)


if __name__=="__main__":main()
