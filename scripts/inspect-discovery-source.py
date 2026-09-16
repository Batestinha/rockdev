#!/usr/bin/env python3
"""Register native DGT terrain and imagery from a verified acquisition receipt."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import resource
import stat
import time

os.environ["GDAL_NUM_THREADS"]="1"
os.environ["OPENBLAS_NUM_THREADS"]="1"
import rasterio
from discovery_rgb import rgb_profile
from discovery_crs import matches_horizontal_crs


def verify(root:Path,item:dict):
    key=item["objectKey"]
    if key!=f"sha256/{item['sha256'][:2]}/{item['sha256']}":
        raise ValueError("acquisition object key differs from its checksum")
    path=root/key
    current=root
    for part in key.split("/"):
        current=current/part
        if current.is_symlink():raise ValueError("acquisition symlinks are forbidden")
    descriptor=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    with os.fdopen(descriptor,"rb") as stream:
        info=os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size!=item["byteSize"] or not 0<info.st_size<=2*1024**3:
            raise ValueError("acquired object differs from its verified size")
        digest=hashlib.sha256()
        while data:=stream.read(1024**2):digest.update(data)
        if digest.hexdigest()!=item["sha256"]:raise ValueError("acquired object differs from its verified checksum")
    return path


def inspect(work:dict,acquisition_root:Path,image_digest:str):
    started=time.monotonic()
    groups={"LIDAR":[],"VISUAL":[]}
    seen=set()
    objects=work["receipt"]["objects"]
    if not 1<=len(objects)<=200:raise ValueError("acquisition inventory exceeds its bound")
    for item in objects:
        if item["sha256"] in seen:continue
        seen.add(item["sha256"])
        profile=item["gdalProfile"]
        if profile not in ("DGT_MDT_50CM_GEOTIFF_V1","DGT_ORTOS_2025_GEOTIFF_V1"):
            raise ValueError("acquisition contains an unsupported native profile")
        modality="LIDAR" if profile=="DGT_MDT_50CM_GEOTIFF_V1" else "VISUAL"
        path=verify(acquisition_root,item)
        with rasterio.Env(GDAL_CACHEMAX=32*1024**2),rasterio.open(path) as source:
            resolution=.5 if modality=="LIDAR" else .25
            if not matches_horizontal_crs(source.crs,"EPSG:3763") or source.res!=(resolution,resolution) or source.transform.b!=0 or source.transform.d!=0:
                raise ValueError("acquired raster differs from its native metric profile")
            if source.width*source.height>1_000_000_000:
                raise ValueError("acquired raster dimensions exceed inspected product bounds")
            if modality=="LIDAR" and (source.count!=1 or source.nodata is None):
                raise ValueError("terrain profile needs one elevation band and nodata")
            if modality=="VISUAL":rgb_profile(source)
            groups[modality].append({"fileName":item["sha256"]+".tif","sha256":item["sha256"],"byteSize":item["byteSize"],
                "metricBounds":list(source.bounds),"acquisitionObjectKey":item["objectKey"]})
    sources=[]
    for modality,assets in groups.items():
        if not assets:continue
        source={"sourceId":f"dgt-mainland-{work['cellId']}-{modality.lower()}","sourceVersion":"receipt-"+work["receipt"]["receiptSha256"][:32],
            "nativeCrs":"EPSG:3763","resolutionMetres":.5 if modality=="LIDAR" else .25,"acquiredAt":None,
            "license":"CC BY 4.0","attribution":"© Direção-Geral do Território","analysisAllowed":True,
            "assets":sorted(assets,key=lambda asset:asset["fileName"])}
        if modality=="LIDAR":source["verticalDatum"]="Cascais height datum"
        sources.append({"source":source,"modality":modality,"territory":"MAINLAND","geography":work["geography"],"priority":0})
    if not sources:raise ValueError("acquisition contains no independently usable discovery source")
    return {"schemaVersion":1,"contract":"topomare.rockdev.discovery-source-receipt.v1","status":"COMPLETED","cellId":work["cellId"],
        "receiptSha256":work["receipt"]["receiptSha256"],"sources":sources,"imageDigest":image_digest,
        "resources":{"wallSeconds":time.monotonic()-started,"peakRssMiB":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,"cpuThreads":1}}


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--input",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--acquisition-root",type=Path,required=True)
    parser.add_argument("--image-digest",required=True)
    args=parser.parse_args()
    if args.input.stat().st_size>8*1024**2:raise ValueError("registration input exceeds its bound")
    result=inspect(json.loads(args.input.read_bytes()),args.acquisition_root,args.image_digest)
    temporary=args.output.with_name(args.output.name+".partial")
    temporary.write_text(json.dumps(result,separators=(",",":"),allow_nan=False));os.replace(temporary,args.output)
