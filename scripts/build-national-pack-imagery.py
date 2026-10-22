#!/usr/bin/env python3
"""Convert one bounded, retained orthophoto tile selection to PMTiles."""
import argparse
import hashlib
import json
import os
import sqlite3
from pathlib import Path
from pmtiles.writer import Writer
from pmtiles.tile import Compression, TileType, zxy_to_tileid

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--tiles",required=True,type=Path)
    parser.add_argument("--output",required=True,type=Path)
    parser.add_argument("--plan",required=True,type=Path)
    parser.add_argument("--source",default="ortofotos")
    args=parser.parse_args()
    if args.tiles.is_symlink() or args.tiles.stat().st_size>8*1024**3:raise ValueError("tile store exceeds its bound")
    if args.plan.is_symlink() or args.plan.stat().st_size>8*1024**2:raise ValueError("plan exceeds its bound")
    plan=json.loads(args.plan.read_text());bounds=plan['request']['bounds']
    selected=next(f for f in plan['files'] if f['sourceId']==args.source)
    layer=next((l for l in plan['mapLayers']['layers'] if l['id']==selected.get('layerId')),None)
    vector=selected['kind']=='DERIVED_RASTER' and layer and layer.get('vectorSourceLayer')=='units'
    connection=sqlite3.connect(f"file:{args.tiles}?mode=ro",uri=True)
    rows=list(connection.execute("SELECT z,x,y,sha256,length(data) FROM tiles LIMIT 20001"))
    if not 0<len(rows)<=20000 or sum(r[4] for r in rows)>8*1024**3:raise ValueError("tile inventory exceeds its bound")
    rows.sort(key=lambda r:zxy_to_tileid(*r[:3]))
    with args.output.open("xb") as output:
        writer=Writer(output)
        for z,x,y,sha,size in rows:
            if not (0<=size<=8*1024**2 and (size or vector)):raise ValueError("tile exceeds its bound")
            data=connection.execute("SELECT data FROM tiles WHERE z=? AND x=? AND y=?",(z,x,y)).fetchone()[0]
            if hashlib.sha256(data).hexdigest()!=sha:raise ValueError("retained tile digest mismatch")
            writer.write_tile(zxy_to_tileid(z,x,y),data)
        writer.finalize({'tile_type':TileType.MVT if vector else TileType.PNG,'tile_compression':Compression.NONE,
          'min_lon_e7':round(bounds['west']*1e7),'max_lon_e7':round(bounds['east']*1e7),
          'min_lat_e7':round(bounds['south']*1e7),'max_lat_e7':round(bounds['north']*1e7),
          'center_lon_e7':round((bounds['west']+bounds['east'])*5e6),'center_lat_e7':round((bounds['south']+bounds['north'])*5e6),
          'center_zoom':min(14,plan['request']['maximumZoom'])},
          {'name':args.source,'format':'pbf' if vector else 'png',**({'vector_layers':[{'id':'units','fields':{'name':'String','color':'String','kind':'String','scale':'Number'}}]} if vector else {}),'catalogVersion':plan['catalog']['catalogVersion'],'mapLayerRevision':plan['mapLayers']['revision']})
        output.flush();os.fsync(output.fileno())
    connection.close()

if __name__=='__main__':main()
