#!/usr/bin/env python3
"""Register native DGT terrain from a verified acquisition receipt."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import resource
import stat
import time
import subprocess
import math

os.environ["GDAL_NUM_THREADS"]="1"
os.environ["OPENBLAS_NUM_THREADS"]="1"
import rasterio
from discovery_crs import matches_horizontal_crs
from verified_raw import open_raw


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
    groups={"LIDAR":[]}
    point_count=0
    cloud_mode=any(item["gdalProfile"]=="DGT_LAZ_14_V1" for item in work["receipt"]["objects"])
    if cloud_mode and any(item["gdalProfile"]=="DGT_MDT_50CM_GEOTIFF_V1" for item in work["receipt"]["objects"]):
        raise ValueError("one source cannot mix point clouds and raster terrain")
    seen=set()
    objects=work["receipt"]["objects"]
    if not 1<=len(objects)<=200:raise ValueError("acquisition inventory exceeds its bound")
    for item in objects:
        if item["sha256"] in seen:continue
        seen.add(item["sha256"])
        profile=item["gdalProfile"]
        if profile not in ("DGT_MDT_50CM_GEOTIFF_V1","DGT_ORTOS_2025_GEOTIFF_V1","DGT_LAZ_14_V1"):
            raise ValueError("acquisition contains an unsupported native profile")
        if profile=="DGT_ORTOS_2025_GEOTIFF_V1":
            # Old mixed acquisitions retain these objects in their original receipt.
            continue
        modality="LIDAR"
        if profile=="DGT_LAZ_14_V1":
            if item["objectKey"]!=f"sha256/{item['sha256'][:2]}/{item['sha256']}":
                raise ValueError("acquisition object key differs from its checksum")
            with open_raw(acquisition_root,item["objectKey"],item,work.get("verifiedInputs",[]),[acquisition_root/"verification"]) as (descriptor,record):
                native=record.get("native") if record else None
                if native:
                    if native["profile"]!=profile or native["nativeCrs"]!="EPSG:3763" or native["pointFormat"]!=8 or native["lasVersion"]!="1.4" or native["compressed"] is not True:
                        raise ValueError("retained native metadata differs from its reviewed profile")
                    count,bounds=native["pointCount"],native["metricBounds"]
                else:
                    result=subprocess.run(["pdal","info","--driver","readers.las","--metadata",f"/proc/self/fd/{descriptor}"],pass_fds=(descriptor,),check=True,timeout=120,capture_output=True)
                    if len(result.stdout)>2*1024**2:raise ValueError("LAZ metadata exceeds its bound")
                    metadata=json.loads(result.stdout)["metadata"]
                    crs=rasterio.crs.CRS.from_wkt(metadata["srs"]["wkt"])
                    if not matches_horizontal_crs(crs,"EPSG:3763") or metadata["major_version"]!=1 or metadata["minor_version"]!=4 or metadata["dataformat_id"]!=8 or metadata["compressed"] is not True:
                        raise ValueError("raw LiDAR differs from its reviewed native profile")
                    count=metadata["count"]
                    bounds=[metadata[k] for k in ("minx","miny","maxx","maxy")]
                if not 0<count<=50_000_000 or not all(math.isfinite(v) for v in bounds) or not 0<(bounds[2]-bounds[0])*(bounds[3]-bounds[1])<=4_000_000:
                    raise ValueError("raw LiDAR exceeds its point or spatial bounds")
            point_count+=count
            groups[modality].append({"fileName":item["sha256"]+".laz","sha256":item["sha256"],"byteSize":item["byteSize"],
                "metricBounds":bounds,"acquisitionObjectKey":item["objectKey"]})
            continue
        path=verify(acquisition_root,item)
        with rasterio.Env(GDAL_CACHEMAX=32*1024**2),rasterio.open(path) as source:
            resolution=.5
            if not matches_horizontal_crs(source.crs,"EPSG:3763") or source.res!=(resolution,resolution) or source.transform.b!=0 or source.transform.d!=0:
                raise ValueError("acquired raster differs from its native metric profile")
            if source.width*source.height>1_000_000_000:
                raise ValueError("acquired raster dimensions exceed inspected product bounds")
            if modality=="LIDAR" and (source.count!=1 or source.nodata is None):
                raise ValueError("terrain profile needs one elevation band and nodata")
            groups[modality].append({"fileName":item["sha256"]+".tif","sha256":item["sha256"],"byteSize":item["byteSize"],
                "metricBounds":list(source.bounds),"acquisitionObjectKey":item["objectKey"]})
    sources=[]
    for modality,assets in groups.items():
        if not assets:continue
        source={"sourceId":f"dgt-mainland-{work['cellId']}-{modality.lower()}","sourceVersion":"receipt-"+work["receipt"]["receiptSha256"][:32],
            "nativeCrs":"EPSG:3763","resolutionMetres":.5,"acquiredAt":None,
            "license":"CC BY 4.0","attribution":"© Direção-Geral do Território","analysisAllowed":True,
            "assets":sorted(assets,key=lambda asset:asset["fileName"])}
        if modality=="LIDAR":source["verticalDatum"]="Cascais height datum"
        if cloud_mode:
            area=sum((a["metricBounds"][2]-a["metricBounds"][0])*(a["metricBounds"][3]-a["metricBounds"][1]) for a in assets)
            source.update({"format":"LAS_LAZ","resolutionMetres":math.sqrt(area/point_count),
                "pointCloud":{"pointCount":point_count,"pointFormat":8,"lasVersion":"1.4","compressed":True}})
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
