#!/usr/bin/env python3
"""Publish bounded, resumable map tiles from a verified native discovery raster.

Numeric tiles are separate from colour images. Ownership is clipped to the scan
core; derivatives read the retained halo. Zero elevation is valid. Nothing is
fetched from a provider, and the original raster is never changed.
"""
from __future__ import annotations
import argparse
import hashlib
import io
import json
import math
import os
from pathlib import Path
import resource
import sqlite3
import time

import mercantile
import numpy as np
import rasterio
from PIL import Image
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from rasterio.enums import Resampling
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds, transform_geom, transform as transform_points
from rasterio.windows import Window

DERIVATION = "DISCOVERY_MAP_NATIVE_V1"
ELEVATION = [(-100,"253494"),(0,"2c7fb8"),(500,"41b6c4"),(1500,"ffffcc"),(3000,"a6611a")]
SLOPE = [(0,"edf8e9"),(15,"74c476"),(30,"ffff33"),(45,"fd8d3c"),(60,"bd0026"),(90,"54278f")]


RESERVE_FRACTION = float(os.environ.get("ROCKDEV_GEODATA_RESERVE_FRACTION", ".2"))


def admit(root, required=32*1024**2):
    disk = os.statvfs(root)
    if disk.f_bavail*disk.f_frsize-required < disk.f_blocks*disk.f_frsize*RESERVE_FRACTION:
        raise ValueError("Map publication reached the geodata free-space reserve")


def sha(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024*1024), b""): h.update(chunk)
    return h.hexdigest()


def artifact_path(root, artifact):
    digest = artifact["sha256"]
    key = f"discovery/artifacts/sha256/{digest[:2]}/{digest}"
    path = root / key
    if artifact["key"] != key or path.resolve() != path or not path.is_file():
        raise ValueError("Raster must be an immutable registered artifact")
    if path.stat().st_size != artifact["byteSize"] or not 0 < path.stat().st_size <= 2*1024**3 or sha(path) != digest:
        raise ValueError("Retained raster differs from its checksum")
    return path


def retain(root, path, media_type):
    limit = 1024**3 if media_type == "application/vnd.sqlite3" else 512*1024**2
    if not 0 < path.stat().st_size <= limit: raise ValueError("Map artifact exceeds its byte budget")
    with path.open("rb") as stream: os.fsync(stream.fileno())
    digest = sha(path)
    key = f"discovery/artifacts/sha256/{digest[:2]}/{digest}"
    target = root / key
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.parent.resolve() != target.parent: raise ValueError("Artifact directory is a symlink")
    try: os.link(path, target)
    except FileExistsError:
        if target.is_symlink() or sha(target) != digest: raise ValueError("Artifact collision")
    os.chmod(target, 0o640)
    return {"key":key,"sha256":digest,"byteSize":target.stat().st_size,"mediaType":media_type}


def png(pixels):
    output = io.BytesIO()
    Image.fromarray(pixels.astype(np.uint8), "RGBA").save(output, format="PNG", compress_level=4)
    return output.getvalue()


def numeric(values, valid, slope=False):
    safe = np.where(valid, values, 0)
    if np.any(valid & ((safe < (0 if slope else -32768)) | (safe > (90 if slope else 32767)))):
        raise ValueError("Numeric tile exceeds its declared encoding")
    packed = np.rint(safe * 1000 if slope else (safe + 32768)*256).astype(np.uint32)
    return png(np.stack([(packed>>16)&255,(packed>>8)&255,packed&255,valid*255],axis=-1))


def colours(values, valid, stops):
    positions = [item[0] for item in stops]
    channels = [[int(item[1][offset:offset+2],16) for item in stops] for offset in (0,2,4)]
    pixels = np.stack([np.interp(np.nan_to_num(values), positions, channel) for channel in channels] + [valid*255],axis=-1)
    return png(pixels)


def derivatives(heights, valid, resolution):
    """Horn derivative of a one-pixel halo. No interpolation across missing data."""
    a = np.where(valid, heights, 0)
    dx = (a[:-2,2:]+2*a[1:-1,2:]+a[2:,2:]-a[:-2,:-2]-2*a[1:-1,:-2]-a[2:,:-2])/(8*resolution)
    dy = (a[2:,:-2]+2*a[2:,1:-1]+a[2:,2:]-a[:-2,:-2]-2*a[:-2,1:-1]-a[:-2,2:])/(8*resolution)
    good = np.logical_and.reduce([valid[y:y+valid.shape[0]-2,x:x+valid.shape[1]-2] for y in range(3) for x in range(3)])
    slope = np.degrees(np.arctan(np.hypot(dx,dy)))
    # Unit surface normal dotted with a light at azimuth 315°, altitude 45°.
    shade = np.clip((.5*dx+.5*dy+math.sqrt(.5))/np.sqrt(dx*dx+dy*dy+1),0,1)*255
    return np.where(good,slope,np.nan).astype("float32"), np.where(good,shade,np.nan).astype("float32")


def native_derivatives(source, directory):
    slope_path, shade_path = directory/"slope.tif", directory/"hillshade.tif"
    if slope_path.exists() and shade_path.exists(): return slope_path, shade_path
    profile = source.profile.copy()
    profile.update(driver="GTiff",count=1,dtype="float32",nodata=np.nan,tiled=True,blockxsize=256,blockysize=256,compress="deflate")
    # Native resolution is retained for slope. Hillshade is a display product.
    with rasterio.open(directory/"slope.partial.tif","w",**profile) as slopes, rasterio.open(directory/"hillshade.partial.tif","w",**profile) as shades:
        for row in range(0,source.height,512):
            for col in range(0,source.width,512):
                width,height=min(512,source.width-col),min(512,source.height-row)
                values=source.read(1,window=Window(col-1,row-1,width+2,height+2),boundless=True,masked=True)
                valid=~np.ma.getmaskarray(values)&np.isfinite(values.filled(np.nan))
                slope,shade=derivatives(values.filled(0),valid,abs(source.transform.a))
                window=Window(col,row,width,height)
                slopes.write(slope,1,window=window);shades.write(shade,1,window=window)
    os.replace(directory/"slope.partial.tif",slope_path);os.replace(directory/"hillshade.partial.tif",shade_path)
    return slope_path,shade_path


def core_statistics(source, core, modality):
    window=rasterio.windows.from_bounds(*core,source.transform).round_offsets().round_lengths()
    count=0
    for row in range(0,int(window.height),512):
        for col in range(0,int(window.width),512):
            part=Window(window.col_off+col,window.row_off+row,min(512,window.width-col),min(512,window.height-row))
            if modality=="VISUAL": valid=source.read(4,window=part)>0
            else:
                values=source.read(1,window=part,masked=True)
                valid=~np.ma.getmaskarray(values)&np.isfinite(values.filled(np.nan))
            count+=int(np.count_nonzero(valid))
    return count,int(window.width*window.height)


def terrain_statistics(source, slopes, core):
    """Mean native slope and RMS residual against the valid 3x3 local mean."""
    window=rasterio.windows.from_bounds(*core,source.transform).round_offsets().round_lengths()
    count=0; slope_sum=0.0; residual_sum=0.0
    for row in range(0,int(window.height),512):
        for col in range(0,int(window.width),512):
            width=int(min(512,window.width-col));height=int(min(512,window.height-row))
            part=Window(window.col_off+col,window.row_off+row,width,height)
            halo=Window(part.col_off-1,part.row_off-1,width+2,height+2)
            values=source.read(1,window=halo,masked=True,boundless=True).filled(np.nan).astype('float64')
            neighbours=[values[y:y+height,x:x+width] for y in range(3) for x in range(3)]
            mean=sum(neighbours)/9.0
            slope=slopes.read(1,window=part,masked=True).filled(np.nan)
            valid=np.isfinite(mean)&np.isfinite(slope)
            residual=values[1:height+1,1:width+1]-mean
            count+=int(np.count_nonzero(valid));slope_sum+=float(np.sum(slope[valid],dtype='float64'))
            residual_sum+=float(np.sum(np.square(residual[valid]),dtype='float64'))
    return {'meanSlopeDegrees':slope_sum/count,'roughnessMetres':math.sqrt(residual_sum/count),'validPixels':count} if count else None


def tile_pixels(dataset, bounds, core, native_crs, imagery=False, mask=False):
    affine=from_bounds(*bounds,256,256)
    with WarpedVRT(dataset,crs="EPSG:3857",transform=affine,width=256,height=256,
                   resampling=Resampling.nearest if mask else Resampling.bilinear,warp_mem_limit=32) as virtual:
        if imagery:
            values=virtual.read([1,2,3,4]);valid=values[3]>0
        else:
            values=virtual.read(1,masked=True);valid=~np.ma.getmaskarray(values)&np.isfinite(values.filled(np.nan));values=values.filled(np.nan)
    # Test target pixel centres in the native CRS for exact half-open core ownership.
    x=affine.c+(np.arange(256)+.5)*affine.a;y=affine.f+(np.arange(256)+.5)*affine.e
    xx,yy=np.meshgrid(x,y)
    nx,ny=transform_points("EPSG:3857",native_crs,xx.ravel().tolist(),yy.ravel().tolist())
    nx=np.asarray(nx).reshape(256,256);ny=np.asarray(ny).reshape(256,256)
    valid&=(nx>=core[0])&(nx<core[2])&(ny>=core[1])&(ny<core[3])
    return values,valid


def publish(work, root, directory, image_digest, maximum_seconds=840):
    start=time.monotonic();payload=work
    if payload["derivation"]!=DERIVATION:raise ValueError("Unknown map derivation")
    preparation=payload["preparation"];metadata=preparation["source"];core=preparation["cell"]["bounds"]
    if core[2]-core[0]!=512 or core[3]-core[1]!=512:raise ValueError("Map products require native 512 m ownership")
    source_path=artifact_path(root,payload["raster"])
    admit(root)
    directory.mkdir(parents=True,exist_ok=True)
    expected=hashlib.sha256(json.dumps(work,sort_keys=True,separators=(",",":")).encode()).hexdigest()
    database=directory/"map-products.sqlite"
    state=sqlite3.connect(database)
    state.execute("CREATE TABLE IF NOT EXISTS binding(id TEXT PRIMARY KEY)")
    binding=state.execute("SELECT id FROM binding").fetchone()
    if binding and binding[0]!=expected:raise ValueError("Map checkpoint belongs to different inputs")
    state.execute("INSERT OR IGNORE INTO binding VALUES(?)",(expected,))
    state.execute("CREATE TABLE IF NOT EXISTS tiles(kind TEXT,id INTEGER,display BLOB,values_data BLOB,PRIMARY KEY(kind,id))")
    products=[];status="COMPLETED";checkpoint=None
    try:
        with rasterio.Env(GDAL_CACHEMAX=64*1024*1024,GDAL_NUM_THREADS="1"), rasterio.open(source_path) as source:
            resolution=metadata["resolutionMetres"];crs=metadata["nativeCrs"]
            if source.crs.to_epsg()!=int(crs.split(":")[1]) or abs(source.transform.a-resolution)>1e-8 or abs(source.transform.e+resolution)>1e-8 or source.transform.b!=0 or source.transform.d!=0:
                raise ValueError("Raster resolution or CRS differs from discovery inputs")
            if source.width>16384 or source.height>16384 or source.count!=(4 if payload["modality"]=="VISUAL" else 1):
                raise ValueError("Raster exceeds publication bounds or modality")
            if any(v<0 for v in (core[0]-source.bounds.left,core[1]-source.bounds.bottom,source.bounds.right-core[2],source.bounds.top-core[3])):
                raise ValueError("Raster does not contain its owned core")
            statistics=None
            policy_coverage=None
            if preparation.get('scanPolicyMask'):
                tags=source.tags()
                if tags.get('policy_mask_sha256')!=preparation['scanPolicyMask']['sha256']:
                    raise ValueError('Raster differs from its frozen policy mask')
                policy_coverage={'maskSha256':tags['policy_mask_sha256'],'sourceValidCorePixels':int(tags['source_valid_core_pixels']),
                    'policyExcludedCorePixels':int(tags['policy_excluded_core_pixels']),'eligibleValidCorePixels':int(tags['eligible_valid_core_pixels'])}
            valid_count,total_count=core_statistics(source,core,payload["modality"])
            footprint=transform_geom(crs,"EPSG:4326",{"type":"Polygon","coordinates":[[[core[0],core[1]],[core[2],core[1]],[core[2],core[3]],[core[0],core[3]],[core[0],core[1]]]]})
            bounds=transform_bounds(crs,"EPSG:4326",*core,densify_pts=21)
            datasets={"IMAGERY":source} if payload["modality"]=="VISUAL" else {"ELEVATION":source}
            if valid_count and payload["modality"]=="LIDAR":
                admit(root,source.width*source.height*8+32*1024**2)
                slope,shade=native_derivatives(source,directory)
                datasets.update(SLOPE=rasterio.open(slope),HILLSHADE=rasterio.open(shade))
                statistics=terrain_statistics(source,datasets["SLOPE"],core)
            datasets["COVERAGE"]=source
            try:
                if valid_count:
                    tiles=sorted({(t.z,t.x,t.y) for z in range(13,20) for t in mercantile.tiles(*bounds,z)},key=lambda t:zxy_to_tileid(*t))
                    if len(tiles)>5000:raise ValueError("Publication exceeds tile budget")
                    for kind,dataset in datasets.items():
                        for z,x,y in tiles:
                            admit(root)
                            if database.stat().st_size>1024**3:raise ValueError("Map checkpoint exceeds its byte budget")
                            identifier=zxy_to_tileid(z,x,y)
                            if state.execute("SELECT 1 FROM tiles WHERE kind=? AND id=?",(kind,identifier)).fetchone():continue
                            values,valid=tile_pixels(dataset,mercantile.xy_bounds(x,y,z),core,crs,
                                imagery=payload["modality"]=="VISUAL",mask=kind=="COVERAGE")
                            encoded=None
                            if kind=="IMAGERY": pixels=np.moveaxis(values,0,-1);pixels[:,:,3]=valid*255;display=png(pixels)
                            elif kind=="COVERAGE":
                                pixels=np.zeros((256,256,4),dtype="uint8");pixels[:,:,:3]=[18,102,211] if payload["modality"]=="LIDAR" else [198,106,10];pixels[:,:,3]=valid*255;display=png(pixels)
                            elif kind in ("SLOPE","ELEVATION"):
                                display=colours(values,valid,SLOPE if kind=="SLOPE" else ELEVATION);encoded=numeric(values,valid,kind=="SLOPE")
                            else:
                                gray=np.nan_to_num(values).clip(0,255);display=png(np.stack([gray,gray,gray,valid*255],axis=-1))
                            state.execute("INSERT INTO tiles VALUES(?,?,?,?)",(kind,identifier,display,encoded));state.commit()
                            if time.monotonic()-start>maximum_seconds:status="CHECKPOINT";break
                        if status=="CHECKPOINT":break
                    if status=="COMPLETED":
                        for kind in datasets:
                            product={"kind":kind,"minimumZoom":13,"maximumZoom":19,"resolutionMetres":resolution}
                            for column,key in [("display","display"),("values_data","values")]:
                                if key=="values" and kind not in ("SLOPE","ELEVATION"):continue
                                target=directory/f"{kind}-{key}.pmtiles"
                                temporary=target.with_suffix(".partial")
                                admit(root,database.stat().st_size+32*1024**2)
                                with temporary.open("wb") as out:
                                    writer=Writer(out)
                                    for identifier,data in state.execute(f"SELECT id,{column} FROM tiles WHERE kind=? ORDER BY id",(kind,)):writer.write_tile(identifier,data)
                                    writer.finalize({"tile_type":TileType.PNG,"tile_compression":Compression.NONE,
                                        "min_lon_e7":int(bounds[0]*1e7),"min_lat_e7":int(bounds[1]*1e7),"max_lon_e7":int(bounds[2]*1e7),"max_lat_e7":int(bounds[3]*1e7),
                                        "center_zoom":15,"center_lon_e7":int((bounds[0]+bounds[2])*5e6),"center_lat_e7":int((bounds[1]+bounds[3])*5e6)},
                                        {"name":kind,"source":preparation["sourceManifestSha256"],"derivation":DERIVATION,
                                         "raster":payload["raster"]["sha256"],"core":core,
                                         "encoding":("TERRARIUM" if kind=="ELEVATION" else "SLOPE_MILLIDEGREES") if key=="values" else "DISPLAY_RGBA"})
                                os.replace(temporary,target)
                                product[key]=retain(root,target,"application/vnd.pmtiles")
                            if kind in ("ELEVATION","SLOPE"):product["encoding"]="TERRARIUM" if kind=="ELEVATION" else "SLOPE_MILLIDEGREES"
                            products.append(product)
            finally:
                for dataset in datasets.values():
                    if dataset is not source:dataset.close()
        state.commit()
        if status=="CHECKPOINT":
            admit(root,database.stat().st_size+32*1024**2)
            copy=directory/"map-checkpoint.sqlite"
            copy.unlink(missing_ok=True)
            with sqlite3.connect(copy) as target:state.backup(target)
            checkpoint=retain(root,copy,"application/vnd.sqlite3")
        return {"schemaVersion":1,"contract":"topomare.rockdev.map-publication.v1","status":status,
            **({"checkpoint":checkpoint} if checkpoint else {}),"scanJobId":payload["scanJobId"],"sourceSha256":preparation["sourceManifestSha256"],
            "rasterSha256":payload["raster"]["sha256"],"derivation":DERIVATION,"modality":payload["modality"],"coreBounds":core,"footprint":footprint,
            "validCorePixels":valid_count,"totalCorePixels":total_count,**({"policyCoverage":policy_coverage} if policy_coverage else {}),"products":products,**({"terrainStatistics":statistics} if statistics else {}),"imageDigest":image_digest,
            "resources":{"wallSeconds":time.monotonic()-start,"peakRssMiB":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,"cpuThreads":1}}
    finally:state.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("--input",type=Path,required=True);parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--root",type=Path,required=True);parser.add_argument("--image-digest",required=True)
    args=parser.parse_args()
    if args.input.stat().st_size>8*1024**2:raise ValueError("Publication input exceeds bound")
    result=publish(json.loads(args.input.read_text()),args.root,args.output.parent,args.image_digest)
    temporary=args.output.with_suffix(".partial");temporary.write_text(json.dumps(result,allow_nan=False));os.replace(temporary,args.output)
