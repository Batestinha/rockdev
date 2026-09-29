#!/usr/bin/env python3
"""Retain source windows and previews for assisted, explicitly complete annotations."""
import argparse
import math
import os
from pathlib import Path

import numpy as np
import rasterio
from rasterio.windows import Window, from_bounds
from rasterio.warp import transform as transform_coordinates
from PIL import Image

from discovery_ml import read_json, atomic_json, digest, retain_artifact, resolve_artifact


def prepare(request:dict,root:Path,directory:Path):
    if request.get("modality")!="LIDAR":raise ValueError("Only LiDAR learning scenes can be prepared")
    source_path=resolve_artifact(root,request["raster"])
    maximum=int(request.get("maximumScenes",64))
    if not 1<=maximum<=128:
        raise ValueError("scene count exceeds its bound")
    scenes,artifacts=[],[]
    empty={"fullyReviewed":False,"reviewedRegions":[],"annotations":[]}
    directory.mkdir(parents=True,exist_ok=True)
    with rasterio.Env(GDAL_CACHEMAX=64*1024**2),rasterio.open(source_path) as source:
        source_tag=source.tags().get("source_manifest_sha256")
        if source_tag and source_tag!=request["sourceSha256"]:
            raise ValueError("scene source differs from retained raster provenance")
        extent=from_bounds(*request["coreBounds"],transform=source.transform)
        first_row=max(0,math.floor(extent.row_off));last_row=min(source.height,math.ceil(extent.row_off+extent.height))
        first_col=max(0,math.floor(extent.col_off));last_col=min(source.width,math.ceil(extent.col_off+extent.width))
        if request.get("regularGrid",True):
            windows=[Window(col,row,min(256,last_col-col),min(256,last_row-row))
                     for row in range(first_row,last_row,256) for col in range(first_col,last_col,256)
                     if min(256,last_col-col)>=16 and min(256,last_row-row)>=16]
        else:
            locations=request.get("candidateLocations",[])
            if len(locations)>2000:raise ValueError("candidate scene sample exceeds its bound")
            windows=[];seen=set()
            if locations:
                xs,ys=transform_coordinates("EPSG:4326",source.crs,[point[0] for point in locations],[point[1] for point in locations])
                for x,y in zip(xs,ys):
                    col,row=~source.transform*(x,y)
                    if not first_col<=col<last_col or not first_row<=row<last_row:continue
                    col=max(0,min(max(0,source.width-256),math.floor((col-128)/32)*32))
                    row=max(0,min(max(0,source.height-256),math.floor((row-128)/32)*32))
                    if (col,row) in seen:continue
                    seen.add((col,row))
                    windows.append(Window(col,row,min(256,source.width-col),min(256,source.height-row)))
                    if len(windows)>=maximum:break
        # A bounded, deterministic sample covers the complete requested geography;
        # empty regions are retained just like regions containing detections.
        if len(windows)>maximum:
            windows=[windows[index] for index in np.linspace(0,len(windows)-1,maximum,dtype=int)]
        for window in windows:
            data=source.read(1,window=window,masked=True)
            valid=~np.ma.getmaskarray(data)&np.isfinite(data.filled(np.nan))
            if not valid.any():continue
            elevation=np.where(valid,data.filled(np.nan),float(np.nanmedian(data.filled(np.nan)[valid])))
            dy,dx=np.gradient(elevation,*source.res)
            norm=np.sqrt(1+dx*dx+dy*dy)
            intensity=np.clip((.6*dx-.5*dy+.65)/norm,0,1)
            gray=np.clip(50+205*intensity,0,255).astype(np.uint8)
            rgb=np.repeat(gray[:,:,None],3,axis=2)
            if valid.mean()<.5:continue
            column,row,width,height=map(int,(window.col_off,window.row_off,window.width,window.height))
            # Keep only the review/training window. The complete analysis cell
            # is temporary; crop coordinates preserve its exact native grid.
            crop_transform=source.window_transform(window)
            crop_path=directory/f'window-{column}-{row}-{width}-{height}.tif'
            profile=source.profile.copy();profile.update(driver='GTiff',width=width,height=height,
                transform=crop_transform,count=1,tiled=True,blockxsize=256,blockysize=256,compress='deflate')
            crop_path.unlink(missing_ok=True)
            with rasterio.Env(GDAL_TIFF_INTERNAL_MASK=True),rasterio.open(crop_path,'w',**profile) as crop:
                crop.write(data.filled(source.nodata if source.nodata is not None else np.nan),1)
                crop.write_mask(valid.astype('uint8')*255)
                crop.update_tags(**source.tags(),original_raster_sha256=request['raster']['sha256'],
                    original_window_column=column,original_window_row=row)
            raster=retain_artifact(root,crop_path,'image/tiff');artifacts.append(raster)
            identity={"sourceId":request["sourceId"],"sourceSha256":request["sourceSha256"],"modality":request["modality"],"rasterSha256":raster['sha256'],
                      "window":{"column":0,"row":0,"width":width,"height":height}}
            scene_id=digest(identity)
            preview_path=directory/(scene_id+".png")
            rgba=np.concatenate((rgb,(valid.astype(np.uint8)*255)[:,:,None]),axis=2)
            temporary=preview_path.with_name(preview_path.name+".partial")
            temporary.unlink(missing_ok=True)
            with os.fdopen(os.open(temporary,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600),"wb") as output:
                Image.fromarray(rgba).save(output,"PNG",optimize=False)
                output.flush();os.fsync(output.fileno())
            os.replace(temporary,preview_path)
            preview=retain_artifact(root,preview_path,"image/png")
            artifacts.append(preview)
            native=[source.transform*point for point in ((column,row),(column+width,row),(column+width,row+height),(column,row+height),(column,row))]
            longitude,latitude=transform_coordinates(source.crs,"EPSG:4326",[point[0] for point in native],[point[1] for point in native])
            center_x,center_y=source.transform*(column+width/2,row+height/2)
            group=f"{source.crs}:{math.floor(center_x/2000)}:{math.floor(center_y/2000)}"
            scene={"sceneId":scene_id,"areaId":group,"spatialGroup":group,"partition":"TRAIN","modality":request["modality"],
                "sourceId":request["sourceId"],"sourceSha256":request["sourceSha256"],"annotationSha256":digest(empty),
                "raster":raster,"window":identity["window"],**empty}
            scenes.append({"scene":scene,"nativeCrs":str(source.crs),"transform":list(crop_transform)[:6],
                "bounds":{"type":"Polygon","coordinates":[[[lon,lat] for lon,lat in zip(longitude,latitude)]]},"preview":preview})
    return {"scenes":scenes,"artifacts":artifacts}


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--input",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--root",type=Path,required=True)
    args=parser.parse_args()
    atomic_json(args.output,prepare(read_json(args.input),args.root,args.output.parent/"scene-previews"))
