#!/usr/bin/env python3
"""Retain native scalar measurements, without creating any display raster."""
import argparse
import math
from pathlib import Path
import numpy as np
import rasterio
from rasterio.windows import Window, from_bounds
from discovery_ml import read_json, atomic_json, resolve_artifact


def measure(request, root):
    path=resolve_artifact(root,request['raster'])
    core=request['coreBounds'];resolution=request['resolutionMetres']
    count=stats_count=0;slope_sum=residual_sum=0.0
    with rasterio.Env(GDAL_CACHEMAX=64*1024**2),rasterio.open(path) as source:
        if str(source.crs)!=request['crs'] or source.tags().get('source_manifest_sha256')!=request['sourceSha256']:
            raise ValueError('Measurement raster differs from issued source')
        if any(abs(v-resolution)>1e-8 for v in source.res):raise ValueError('Measurement resolution differs')
        window=from_bounds(*core,source.transform).round_offsets().round_lengths()
        total=int(window.width*window.height)
        for row in range(0,int(window.height),512):
            for col in range(0,int(window.width),512):
                width=min(512,int(window.width)-col);height=min(512,int(window.height)-row)
                halo=Window(window.col_off+col-1,window.row_off+row-1,width+2,height+2)
                data=source.read(1,window=halo,masked=True,boundless=True)
                values=data.filled(np.nan).astype('float64');valid=np.isfinite(values)
                count+=int(valid[1:height+1,1:width+1].sum())
                neighbours=[values[y:y+height,x:x+width] for y in range(3) for x in range(3)]
                mean=sum(neighbours)/9.0
                # Same Horn slope and float32 rounding as the retired publisher.
                a=np.where(valid,data.filled(0),0)
                dx=(a[:-2,2:]+2*a[1:-1,2:]+a[2:,2:]-a[:-2,:-2]-2*a[1:-1,:-2]-a[2:,:-2])/(8*resolution)
                dy=(a[2:,:-2]+2*a[2:,1:-1]+a[2:,2:]-a[:-2,:-2]-2*a[:-2,1:-1]-a[:-2,2:])/(8*resolution)
                slope=np.degrees(np.arctan(np.hypot(dx,dy))).astype('float32')
                good=np.isfinite(mean)&np.isfinite(slope)
                residual=values[1:height+1,1:width+1]-mean
                stats_count+=int(good.sum());slope_sum+=float(np.sum(slope[good],dtype='float64'))
                residual_sum+=float(np.sum(np.square(residual[good]),dtype='float64'))
        tags=source.tags()
    result={'schemaVersion':1,'contract':'topomare.rockdev.discovery-scan-measurement.v1',
        'sourceId':request['sourceId'],'sourceSha256':request['sourceSha256'],'rasterSha256':request['raster']['sha256'],
        'crs':request['crs'],'resolutionMetres':resolution,'coreBounds':core,'validCorePixels':count,'totalCorePixels':total}
    if tags.get('policy_mask_sha256'):
        result['policyCoverage']={'maskSha256':tags['policy_mask_sha256'],'sourceValidCorePixels':int(tags['source_valid_core_pixels']),
            'policyExcludedCorePixels':int(tags['policy_excluded_core_pixels']),'eligibleValidCorePixels':count}
    if stats_count:result['terrainStatistics']={'meanSlopeDegrees':slope_sum/stats_count,
        'roughnessMetres':math.sqrt(residual_sum/stats_count),'validPixels':stats_count}
    return result

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--input',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True);parser.add_argument('--root',type=Path,required=True)
    args=parser.parse_args();atomic_json(args.output,measure(read_json(args.input),args.root))
