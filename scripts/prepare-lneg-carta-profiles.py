#!/usr/bin/env python3
"""Prepare bounded raster-first profiles for every retained LNEG 1:50k sheet.

The generated profiles place the original JPG from its world file, measure the
printed frame against the independently retained LNEG index, and identify a
side-margin legend crop. They deliberately make no geological unit claim. A
separate reviewed profile may later add source-bound unit templates or vectors.
"""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import re
import xml.etree.ElementTree as ET


def sha(path):
    digest=hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda:source.read(1024**2),b''):digest.update(chunk)
    return digest.hexdigest()


def world_values(path):
    values=[float(value.replace(',','.')) for value in path.read_text().split()]
    if len(values)!=6 or not all(math.isfinite(value) for value in values):
        raise ValueError('world file requires six finite numbers')
    return values


def sheet_geometry(code,by_code):
    from shapely.ops import unary_union
    pieces=by_code.get(code,[])
    if not pieces:return None
    geometry=unary_union(pieces)
    if geometry.is_empty or not geometry.is_valid or geometry.geom_type not in ('Polygon','MultiPolygon'):
        raise ValueError('official index contains an invalid sheet footprint')
    return geometry


def corners(geometry):
    from shapely.geometry import box
    left,bottom,right,top=geometry.bounds
    targets=[(left,bottom),(right,bottom),(right,top),(left,top)]
    points=[]
    for target in targets:
        point=min((p for polygon in ([geometry] if geometry.geom_type=='Polygon' else geometry.geoms)
                   for p in polygon.exterior.coords),key=lambda p:(p[0]-target[0])**2+(p[1]-target[1])**2)
        points.append(point)
    if box(*geometry.bounds).area and geometry.area/box(*geometry.bounds).area<.7:
        raise ValueError('sheet footprint is not one bounded cartographic frame')
    return points


def retained_gcps(directory,source):
    for original in source['originals']:
        if original['kind']!='METADATA' or not original['file'].lower().endswith('.xml'):continue
        path=directory/original['file']
        try:root=ET.parse(path).getroot()
        except ET.ParseError:continue
        points=root.findall('.//GCP')
        if len(points)<4:continue
        values=[(float(point.attrib['X']),float(point.attrib['Y'])) for point in points]
        return original,values
    return None,None


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--originals',type=Path,required=True)
    parser.add_argument('--index',type=Path,required=True)
    parser.add_argument('--receipt',type=Path,required=True)
    parser.add_argument('--base-profiles',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    parser.add_argument('--sheets',nargs='*',default=[])
    args=parser.parse_args()
    from PIL import Image
    Image.MAX_IMAGE_PIXELS=180_000_000
    import numpy as np
    from affine import Affine
    from pyproj import Transformer
    from shapely.geometry import shape,mapping,box
    from shapely.ops import transform
    receipt=json.loads(args.receipt.read_bytes())
    if sha(args.index)!=receipt.get('sha256') or args.index.stat().st_size!=receipt.get('byteSize'):
        raise ValueError('official index differs from its retained receipt')
    index=json.loads(args.index.read_bytes())
    if index.get('exceededTransferLimit') or not index.get('features'):
        raise ValueError('official index is incomplete')
    by_code={}
    for feature in index['features']:
        by_code.setdefault(feature['properties']['Codigo'].strip(),[]).append(shape(feature['geometry']))
    args.output.mkdir(parents=True,exist_ok=True)
    wanted=set(args.sheets)
    for directory in sorted(args.originals.iterdir()):
        manifest=directory/'acquisition.json'
        if not manifest.exists():continue
        source=json.loads(manifest.read_bytes());code=source['code']
        if wanted and code not in wanted:continue
        if source['status']=='UNPUBLISHED':continue
        pdf=next(o for o in source['originals'] if o['kind']=='PDF')
        jpg=next(o for o in source['originals'] if o['kind']=='JPG')
        world=next((o for o in source['originals'] if o['kind'] in ('JGW','JGWX') or o['file'].lower().endswith(('.jgw','.jgwx'))),None)
        base=args.base_profiles/(code+'.json')
        profile=json.loads(base.read_bytes()) if base.exists() else {'schemaVersion':1,'code':code,'printedEntries':[]}
        profile['sourcePdfSha256']=pdf['sha256'];profile.pop('georeference',None);profile.pop('classification',None)
        if world is None:
            profile['notes']='Retained map and legend; no retained world file is available.'
            (args.output/(code+'.json')).write_bytes(json.dumps(profile,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode())
            print(json.dumps({'code':code,'status':'DOCUMENTS','reason':'WORLD_FILE_MISSING'}),flush=True);continue
        world_path=directory/world['file'];image_path=directory/jpg['file']
        if sha(world_path)!=world['sha256'] or sha(image_path)!=jpg['sha256']:
            raise ValueError(code+' original differs from its receipt')
        crs='ESRI:102164' if world_path.suffix.lower()=='.jgwx' else 'EPSG:3763'
        to_native=Transformer.from_crs(4326,crs,always_xy=True).transform
        frame_wgs=sheet_geometry(code,by_code);subset=None
        if frame_wgs is None and code=='29-A':
            # The current index retains this area under the replacement
            # 25-CD/29-A publication. The older sheet is exactly its southern,
            # western 32 x 20 km member and its printed coordinates confirm it.
            replacement=transform(to_native,sheet_geometry('25-CD_29-A',by_code))
            left,bottom,_,_=replacement.bounds
            native=replacement.intersection(box(left,bottom,left+32000,bottom+20000));subset='SUPERSEDED_INDEX_MEMBER'
            frame_wgs=transform(Transformer.from_crs(crs,4326,always_xy=True).transform,native)
        elif frame_wgs is None:
            profile['notes']='Retained map and legend; the current official index has no footprint that can be bound to this sheet.'
            (args.output/(code+'.json')).write_bytes(json.dumps(profile,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode())
            print(json.dumps({'code':code,'status':'DOCUMENTS','reason':'INDEX_FOOTPRINT_MISSING'}),flush=True);continue
        else:native=transform(to_native,frame_wgs)
        auxiliary,gcps=retained_gcps(directory,source)
        if gcps:
            xs=[point[0] for point in gcps];ys=[point[1] for point in gcps]
            controlled=native.intersection(box(min(xs),min(ys),max(xs),max(ys)).buffer(1))
            if controlled.area>1e6 and controlled.area<native.area*.99:
                native=controlled;subset='AUXILIARY_GCP_EXTENT'
        a,d,b,e,c,f=world_values(world_path);affine=Affine(a,b,c,d,e,f);inverse=~affine
        with Image.open(image_path) as image:
            width,height=image.size;gray=np.asarray(image.convert('L'))
        native_pixels=[inverse*point for point in corners(native)]
        if any(not 100<x<width-100 or not 100<y<height-100 for x,y in native_pixels):
            profile['notes']='Retained map and legend; the official index footprint falls outside this raster affine and requires sheet-specific georeferencing review.'
            (args.output/(code+'.json')).write_bytes(json.dumps(profile,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode())
            print(json.dumps({'code':code,'status':'DOCUMENTS','reason':'INDEX_FRAME_OUTSIDE_RASTER'}),flush=True);continue
        controls=[]
        for expected,(px,py) in zip(corners(native),native_pixels):
            ix,iy=round(px),round(py)
            horizontal=gray[iy-24:iy+25,ix-100:ix+101]
            vertical=gray[iy-100:iy+101,ix-24:ix+25]
            candidate=None
            for threshold in (135,165):
                hs=(horizontal<threshold).sum(axis=1)
                vs=(vertical<threshold).sum(axis=0)
                if hs.max()<35 or vs.max()<35:
                    continue
                hx=min(np.flatnonzero(vs>=vs.max()*.85),key=lambda n:abs(ix-24+n-px))+ix-24
                hy=min(np.flatnonzero(hs>=hs.max()*.85),key=lambda n:abs(iy-24+n-py))+iy-24
                observed=affine*(hx,hy)
                offset=math.hypot(observed[0]-expected[0],observed[1]-expected[1])
                if threshold==165 and offset>25:
                    continue
                candidate=(hx,hy,observed,offset)
                break
            if candidate is None:
                controls.append({'expectedNative':list(expected),'expectedPixel':[px,py],
                    'detected':False,'reason':'No unambiguous dark printed-frame line in the bounded search window'})
                continue
            hx,hy,observed,offset=candidate
            controls.append({'expectedNative':list(expected),'detectedPixel':[int(hx),int(hy)],
                'detectedNative':list(observed),'detected':True,'offsetMetres':offset})
        pixel=max(math.hypot(a,d),math.hypot(b,e));detected=[item['offsetMetres'] for item in controls if item['detected']]
        # A missing printed line is an unresolved alignment check, not evidence
        # that the official world file is wrong. Keep a conservative display
        # allowance and retain the missing control in the profile diagnostics.
        allowance=max(75,math.ceil(max(detected,default=0)+2*pixel)) if len(detected)<4 else math.ceil(max(detected)+2*pixel)
        if allowance>200:raise ValueError(code+' printed frame exceeds the generated alignment bound')
        xs=[point[0] for point in native_pixels];ys=[point[1] for point in native_pixels]
        left=max(0,min(xs));right=max(0,width-max(xs));side='left' if left>=right else 'right'
        margin=max(left,right);crop_width=max(1,min(margin-40,width*.22))
        crop_x=20 if side=='left' else width-crop_width-20
        profile.pop('legendCrop',None)
        profile['legendCropFraction']=[crop_x/width,40/height,crop_width/width,(height-80)/height]
        profile['georeference']={'crs':crs,'sourceWorldFileSha256':world['sha256'],
            'alignmentErrorMetres':allowance,'mapBoundary':mapping(native),'evidence':{
                'kind':'OFFICIAL_INDEX_PRINTED_FRAME','officialIndexSha256':receipt['sha256'],
                'controls':controls,'independentGroundValidation':False,
                'sourceMetadataStatement':'LNEG sheet index and retained georeferenced raster'}}
        if auxiliary:profile['georeference']['evidence']['sourceAuxiliarySha256']=auxiliary['sha256']
        if subset:profile['georeference']['evidence']['publishedSubset']=subset
        step=math.ceil(max(width,height)/2048)
        profile['classification']={'sourceJpgSha256':jpg['sha256'],'symbols':[],
            'maximumAnalysisDimension':2048,'extractionErrorMetres':math.ceil(pixel*step*math.sqrt(2))}
        profile['notes']='Raster-first local digestion. Placement is checked against the official index; printed unit boundaries remain unresolved and cannot rank or exclude scanning.'
        payload=json.dumps(profile,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
        (args.output/(code+'.json')).write_bytes(payload)
        print(json.dumps({'code':code,'status':'PROVISIONAL','crs':crs,'alignmentAllowanceMetres':allowance,
            'legendSide':side,'profileSha256':hashlib.sha256(payload).hexdigest()}),flush=True)


if __name__=='__main__':main()
