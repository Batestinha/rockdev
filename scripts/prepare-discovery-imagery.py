#!/usr/bin/env python3
"""Stream an RGB/alpha mosaic in native metric windows for independent visual scans."""
import argparse
import json
import os
from pathlib import Path

os.environ["GDAL_NUM_THREADS"]="1"
os.environ["OPENBLAS_NUM_THREADS"]="1"
import numpy as np
import rasterio
from discovery_crs import matches_horizontal_crs
from rasterio.enums import ColorInterp, Resampling
from rasterio.vrt import WarpedVRT
from rasterio.features import rasterize
from rasterio.warp import transform_geom
from rasterio.windows import Window
from discovery_rgb import rgb_profile


def prepare(work:dict,source_root:Path,output_root:Path,acquisition_root:Path):
    source=work["source"]
    resolution=float(source["resolutionMetres"])
    crs=source["nativeCrs"]
    if crs not in ("EPSG:3763","EPSG:5014","EPSG:5015","EPSG:5016") or not source.get("analysisAllowed"):
        raise ValueError("imagery needs native-metric, analysis-permitted source metadata")
    west,south,east,north=work["cell"]["bounds"]
    halo=work["cell"]["haloMetres"]
    bounds=(west-halo,south-halo,east+halo,north+halo)
    width,height=int(np.ceil((bounds[2]-bounds[0])/resolution)),int(np.ceil((bounds[3]-bounds[1])/resolution))
    if not .05<=resolution<=30 or not 0<width<=32768 or not 0<height<=32768 or width*height>268435456:
        raise ValueError("imagery mosaic exceeds its admitted extent")
    affine=rasterio.transform.from_origin(bounds[0],bounds[3],resolution,resolution)
    settlement=(work.get('scanPolicyMask') or {}).get('geometry', work.get('settlementMask'))
    settlement_native=transform_geom('EPSG:4326',crs,settlement,precision=-1) if settlement else None
    output_root.mkdir(parents=True,exist_ok=True)
    partial=output_root/"imagery.partial.tif"
    assets=[]
    used=[]
    for asset in source["assets"]:
        asset_w,asset_s,asset_e,asset_n=asset["metricBounds"]
        if not (asset_w<bounds[2] and asset_e>bounds[0] and asset_s<bounds[3] and asset_n>bounds[1]):continue
        path=source_root/asset["fileName"]
        if asset.get("acquisitionObjectKey"):
            key=asset["acquisitionObjectKey"]
            if key!=f"sha256/{asset['sha256'][:2]}/{asset['sha256']}": raise ValueError("invalid acquired image key")
            path=acquisition_root/key
        dataset=rasterio.open(path)
        if not matches_horizontal_crs(dataset.crs,crs):
            dataset.close()
            raise ValueError("imagery assets must be georeferenced 8-bit RGB in their declared CRS")
        try:rgb_bands,source_alpha=rgb_profile(dataset)
        except ValueError:
            dataset.close()
            raise
        if max(abs(a-b) for a,b in zip(dataset.bounds,asset["metricBounds"]))>.05:
            dataset.close()
            raise ValueError("imagery extent differs from source inventory")
        if abs(dataset.res[0]-resolution)>.00001 or abs(dataset.res[1]-resolution)>.00001 or dataset.transform.b!=0 or dataset.transform.d!=0:
            dataset.close()
            raise ValueError("imagery resolution or grid differs from source inventory")
        alpha_options={"src_alpha":source_alpha,"dst_alpha":source_alpha} if source_alpha else {"add_alpha":True}
        virtual=WarpedVRT(dataset,src_crs=crs,crs=crs,transform=affine,width=width,height=height,
            **alpha_options,resampling=Resampling.bilinear,warp_mem_limit=32)
        assets.append((dataset,virtual,rgb_bands,source_alpha or virtual.count))
        used.append(asset["sha256"])
    covered=0
    core_covered=0
    source_core_valid=0
    policy_core_excluded=0
    core_start=round(halo/resolution)
    core_width,core_height=round((east-west)/resolution),round((north-south)/resolution)
    try:
        with rasterio.Env(GDAL_CACHEMAX=64*1024**2,GDAL_NUM_THREADS="1"),rasterio.open(partial,"w",driver="GTiff",width=width,height=height,count=4,dtype="uint8",
            crs=crs,transform=affine,tiled=True,blockxsize=256,blockysize=256,compress="DEFLATE",interleave="pixel") as destination:
            destination.colorinterp=(ColorInterp.red,ColorInterp.green,ColorInterp.blue,ColorInterp.alpha)
            for row in range(0,height,512):
                for col in range(0,width,512):
                    window=Window(col,row,min(512,width-col),min(512,height-row))
                    array=np.zeros((4,int(window.height),int(window.width)),dtype=np.uint8)
                    for dataset,virtual,rgb_bands,alpha_band in assets:
                        candidate=np.zeros_like(array)
                        values=virtual.read(rgb_bands,window=window,masked=True)
                        candidate[:3]=values.filled(0)
                        # DGT originals can have RGB+NIR+alpha (five bands).
                        # Respect the actual band mask instead of assuming band4 is alpha.
                        valid=(virtual.read(alpha_band,window=window)>0)&~np.any(np.ma.getmaskarray(values),axis=0)
                        candidate[3]=valid.astype(np.uint8)*255
                        take=(array[3]==0)&(candidate[3]>0)
                        array[:,take]=candidate[:,take]
                    r0,r1=max(0,core_start-row),min(array.shape[1],core_start+core_height-row)
                    c0,c1=max(0,core_start-col),min(array.shape[2],core_start+core_width-col)
                    if r1>r0 and c1>c0:source_core_valid+=int(np.count_nonzero(array[3,r0:r1,c0:c1]))
                    if settlement_native:
                        hidden=rasterize([(settlement_native,1)],out_shape=array.shape[1:],
                            transform=rasterio.windows.transform(window,affine),fill=0,dtype='uint8')
                        array[:,hidden!=0]=0
                        if r1>r0 and c1>c0:policy_core_excluded+=int(np.count_nonzero(hidden[r0:r1,c0:c1]))
                    covered+=int(np.count_nonzero(array[3]))
                    r0,r1=max(0,core_start-row),min(array.shape[1],core_start+core_height-row)
                    c0,c1=max(0,core_start-col),min(array.shape[2],core_start+core_width-col)
                    if r1>r0 and c1>c0:core_covered+=int(np.count_nonzero(array[3,r0:r1,c0:c1]))
                    destination.write(array,window=window)
            if work.get('scanPolicyMask'):
                destination.update_tags(policy_mask_sha256=work['scanPolicyMask']['sha256'],source_valid_core_pixels=source_core_valid,
                    policy_excluded_core_pixels=policy_core_excluded,eligible_valid_core_pixels=core_covered)
            destination.update_tags(source_manifest_sha256=work["sourceManifestSha256"])
        if core_covered==0:
            partial.unlink(missing_ok=True)
            result={"schemaVersion":1,"contract":"topomare.rockdev.discovery-empty-cell.v1","modality":"VISUAL",
                "sourceId":source["sourceId"],"sourceSha256":work["sourceManifestSha256"],"crs":crs,
                "resolutionMetres":resolution,"coreBounds":[west,south,east,north],"sourceSha256s":used,"validCorePixels":0}
            if work.get('scanPolicyMask'):
                result['policyCoverage']={'maskSha256':work['scanPolicyMask']['sha256'],'sourceValidCorePixels':source_core_valid,
                    'policyExcludedCorePixels':policy_core_excluded,'eligibleValidCorePixels':core_covered}
            metadata_partial=output_root/"preparation.json.partial"
            metadata_partial.write_text(json.dumps(result,separators=(",",":")))
            os.replace(metadata_partial,output_root/"preparation.json")
            return result
        os.replace(partial,output_root/"imagery.tif")
    finally:
        for dataset,virtual,_rgb_bands,_alpha_band in assets:virtual.close();dataset.close()
    result={"schemaVersion":1,"contract":"topomare.rockdev.discovery-prepared.v1","sourceId":source["sourceId"],"sourceSha256":work["sourceManifestSha256"],
        "crs":crs,"resolutionMetres":resolution,"coreBounds":[west,south,east,north],"metricBounds":list(bounds),
        "sourceSha256s":[asset["sha256"] for asset in source["assets"]],"coveredCells":covered,"analysisPath":str(output_root/"imagery.tif")}
    (output_root/"preparation.json").write_text(json.dumps(result,separators=(",",":")))
    return result


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--work",type=Path,required=True)
    parser.add_argument("--source-root",type=Path,required=True)
    parser.add_argument("--output-root",type=Path,required=True)
    parser.add_argument("--acquisition-root",type=Path,default=Path("/var/lib/rockdev-dgt-acquisition/objects"))
    args=parser.parse_args()
    if args.work.stat().st_size>8*1024**2: raise ValueError("preparation input exceeds its bound")
    print(json.dumps(prepare(json.loads(args.work.read_bytes()),args.source_root,args.output_root,args.acquisition_root),separators=(",",":")))
