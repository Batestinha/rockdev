#!/usr/bin/env python3
"""Read-only inventory and sample validation of preserved official DGT inputs.

Run in the pinned GIS development image; this neither registers production
sources nor creates places. The receipt binds every byte used for bootstrap.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import rasterio
from rasterio.warp import transform_geom

def inventory(root):
    paths=sorted(root.glob("*.tif"))
    if not paths or len(paths)>10000:raise ValueError("unbounded or empty source inventory")
    assets=[]
    for path in paths:
        handle=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
        with os.fdopen(handle,"rb") as stream:
            size=os.fstat(stream.fileno()).st_size
            if not 1<=size<=2*1024**3:raise ValueError("source tile exceeds byte budget")
            sha=hashlib.file_digest(stream,"sha256").hexdigest()
        with rasterio.open(path) as ds:
            if ds.driver!="GTiff" or ds.count!=1 or ds.crs.to_epsg()!=3763 or ds.nodata is None or ds.res!=(0.5,0.5):
                raise ValueError("DGT source is not the expected native 0.5 m DTM")
            bounds=list(ds.bounds)
            sample=ds.read(1,out_shape=(32,32),masked=True)
            if sample.count()==0:raise ValueError("source tile has no usable sampled terrain")
            assets.append({"fileName":path.name,"sha256":sha,"byteSize":size,"metricBounds":bounds,"downloadUrl":None})
    w=min(a["metricBounds"][0] for a in assets);s=min(a["metricBounds"][1] for a in assets)
    e=max(a["metricBounds"][2] for a in assets);n=max(a["metricBounds"][3] for a in assets)
    geometry={"type":"Polygon","coordinates":[[[w,s],[e,s],[e,n],[w,n],[w,s]]]}
    return {"schemaVersion":1,"assets":assets,"nativeCrs":"EPSG:3763","resolutionMetres":0.5,
            "metricBounds":[w,s,e,n],"coverage":transform_geom("EPSG:3763","EPSG:4326",geometry),
            "totalBytes":sum(a["byteSize"] for a in assets)}

if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("--source-root",type=Path,required=True);parser.add_argument("--output",type=Path,required=True)
    a=parser.parse_args();result=inventory(a.source_root)
    with a.output.open("x") as out:json.dump(result,out,separators=(",",":"))
    print(json.dumps({"tiles":len(result["assets"]),"bytes":result["totalBytes"],"bounds":result["metricBounds"]}))
