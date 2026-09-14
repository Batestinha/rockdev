#!/usr/bin/env python3
"""Bounded, resumable Copernicus GLO-30 visualization tiles for Portugal.

This builds a DSM, never analytical LiDAR. Every downloaded COG and output is
digest-bound. Ocean cells absent from the official tile list have height zero.
"""
from __future__ import annotations
import argparse
from collections import OrderedDict
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import urllib.request

BUCKET="https://copernicus-dem-30m.s3.amazonaws.com/"
EXTENTS=[(-9.7,36.8,-6.0,42.3),(-17.5,29.7,-15.7,33.3),(-31.7,36.8,-24.7,39.9)]
ATTRIBUTION=("produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH "
             "2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved")

def sha(path):
    value=hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda:stream.read(8*1024*1024),b""):value.update(chunk)
    return value.hexdigest()

def admit(root,required=256*1024*1024):
    disk=shutil.disk_usage(root)
    if disk.free-required<disk.total*0.2:raise RuntimeError("bulk storage reserve: processing paused")
    total=sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
    if total+required>512*1024**3:raise RuntimeError("managed geodata budget: processing paused")

def download(root,key,maximum):
    if not re.fullmatch(r"[A-Za-z0-9_.\-/]+",key) or ".." in key:raise ValueError("invalid source key")
    path=root/key.replace("/","_")
    if path.exists():
        if path.is_symlink() or not path.is_file() or not 0<path.stat().st_size<=maximum:raise ValueError("invalid retained source")
        return path
    admit(root,maximum)
    temporary=path.with_suffix(path.suffix+".partial")
    try:
        with urllib.request.urlopen(BUCKET+key,timeout=45) as response, temporary.open("wb") as output:
            count=0
            while data:=response.read(1024*1024):
                count+=len(data)
                if count>maximum:raise ValueError("source exceeds download bound")
                output.write(data)
            output.flush();os.fsync(output.fileno())
        temporary.replace(path)
    finally:temporary.unlink(missing_ok=True)
    return path

def intersects(a,b):return a[0]<b[2] and a[2]>b[0] and a[1]<b[3] and a[3]>b[1]

def encode_heights(heights):
    import numpy as np
    from PIL import Image
    packed=np.rint((np.clip(heights,-32768,32767.99609375)+32768)*256).astype("uint32")
    rgb=np.stack([(packed>>16)&255,(packed>>8)&255,packed&255],axis=-1).astype("uint8")
    target=io.BytesIO();Image.fromarray(rgb).save(target,format="PNG",compress_level=6);return target.getvalue()

def build(root:Path,maximum_zoom:int):
    import mercantile
    import numpy as np
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.transform import from_bounds
    from rasterio.warp import reproject
    from pmtiles.writer import Writer
    from pmtiles.tile import Compression,TileType,zxy_to_tileid
    root.mkdir(parents=True,exist_ok=True)
    source_root=root/"sources";source_root.mkdir(exist_ok=True)
    listing=download(source_root,"tileList.txt",8*1024*1024)
    records=[]
    for key in listing.read_text().splitlines():
        key=key.strip().rstrip("/")
        match=re.fullmatch(r"Copernicus_DSM_COG_10_([NS])(\d{2})_00_([EW])(\d{3})_00_DEM",key)
        if not match:continue
        lat=int(match[2])*(1 if match[1]=="N" else -1);lon=int(match[4])*(1 if match[3]=="E" else -1)
        bounds=(lon,lat,lon+1,lat+1)
        if not any(intersects(bounds,extent) for extent in EXTENTS):continue
        path=download(source_root,f"{key}/{key}.tif",128*1024*1024)
        with rasterio.open(path) as dataset:
            if dataset.count!=1 or dataset.crs.to_epsg()!=4326:raise ValueError("unexpected Copernicus raster")
        records.append({"fileName":path.name,"bounds":bounds,"sha256":sha(path),"byteSize":path.stat().st_size,"url":BUCKET+f"{key}/{key}.tif"})
        print(json.dumps({"phase":"acquire","tiles":len(records),"tile":key}),flush=True)
    if not records:raise ValueError("official tile list contains no national coverage")
    binding={"algorithm":"COPERNICUS_TERRARIUM_BILINEAR_V1","maximumZoom":maximum_zoom,"inputs":records,
             "verticalDatum":"EPSG:3855","terrainModel":"DSM","sourceRelease":"Copernicus GLO-30 AWS 2021","attribution":ATTRIBUTION}
    canonical=json.dumps(binding,sort_keys=True,separators=(",",":"));revision=hashlib.sha256(canonical.encode()).hexdigest()
    state=sqlite3.connect(root/f"{revision}.sqlite");state.execute("PRAGMA journal_mode=WAL")
    state.execute("CREATE TABLE IF NOT EXISTS tiles(id INTEGER PRIMARY KEY,z INTEGER,x INTEGER,y INTEGER,data BLOB NOT NULL)")
    existing={row[0] for row in state.execute("SELECT id FROM tiles")}
    tiles=set()
    for extent in EXTENTS:
        for z in range(maximum_zoom+1):
            for tile in mercantile.tiles(*extent,z):tiles.add((z,tile.x,tile.y))
    # At most eight open raster handles, one warp at a time and a 32 MiB GDAL cache.
    handles=OrderedDict();processed=0
    try:
        with rasterio.Env(GDAL_CACHEMAX=32*1024*1024,GDAL_NUM_THREADS="1"):
            for z,x,y in sorted(tiles,key=lambda t:zxy_to_tileid(*t)):
                identifier=zxy_to_tileid(z,x,y)
                if identifier in existing:continue
                geographic=mercantile.bounds(x,y,z);projected=mercantile.xy_bounds(x,y,z)
                elevations=np.zeros((256,256),dtype="float32")
                for record in records:
                    if not intersects(record["bounds"],geographic):continue
                    path=str(source_root/record["fileName"])
                    if path not in handles:
                        if len(handles)>=8:handles.popitem(last=False)[1].close()
                        handles[path]=rasterio.open(path)
                    handles.move_to_end(path);dataset=handles[path]
                    part=np.full((256,256),np.nan,dtype="float32")
                    reproject(rasterio.band(dataset,1),part,dst_crs="EPSG:3857",dst_transform=from_bounds(*projected,256,256),
                              dst_nodata=np.nan,resampling=Resampling.bilinear,num_threads=1,warp_mem_limit=32)
                    valid=np.isfinite(part);elevations[valid]=part[valid]
                state.execute("INSERT INTO tiles VALUES(?,?,?,?,?)",(identifier,z,x,y,encode_heights(elevations)));processed+=1
                if processed%100==0:
                    state.commit();admit(root,32*1024*1024);print(json.dumps({"phase":"tile","completed":len(existing)+processed,"total":len(tiles)}),flush=True)
        state.commit()
        target=root/f"national-dsm-{revision}.pmtiles"
        if not target.exists():
            temporary=target.with_suffix(".partial")
            with temporary.open("wb") as output:
                writer=Writer(output)
                for identifier,data in state.execute("SELECT id,data FROM tiles ORDER BY id"):writer.write_tile(identifier,data)
                writer.finalize({"tile_type":TileType.PNG,"tile_compression":Compression.NONE,"min_lon_e7":-325000000,"min_lat_e7":285000000,
                                 "max_lon_e7":-52000000,"max_lat_e7":430000000,"center_zoom":6,"center_lon_e7":-90000000,"center_lat_e7":395000000},
                                {"name":"Portugal · Copernicus GLO-30 DSM","format":"png","encoding":"terrarium","attribution":ATTRIBUTION})
                output.flush();os.fsync(output.fileno())
            temporary.replace(target)
        receipt={**binding,"revision":revision,"fileName":target.name,"sha256":sha(target),"byteSize":target.stat().st_size,"tileCount":len(tiles)}
        (root/"national-terrain.receipt.json").write_text(json.dumps(receipt,indent=2)+"\n")
        print(json.dumps({"phase":"complete","fileName":target.name,"bytes":receipt["byteSize"],"tiles":len(tiles)}),flush=True)
    finally:
        state.close()
        for handle in handles.values():handle.close()

if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("--output",type=Path,required=True);parser.add_argument("--maximum-zoom",type=int,default=12)
    args=parser.parse_args()
    if not args.output.is_absolute() or args.output.resolve()!=args.output or args.output==Path("/") or not 0<=args.maximum_zoom<=13:parser.error("invalid bounded output or zoom")
    build(args.output,args.maximum_zoom)
