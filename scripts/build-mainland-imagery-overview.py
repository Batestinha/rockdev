#!/usr/bin/env python3
"""Development builder: retain reviewed DGT WMTS tiles, reproject, then seal a PMTiles overview.

Runs in a bounded geospatial container. It does not publish or alter the map catalog.
Interrupted downloads resume only after each retained tile's digest is rechecked.
"""
import argparse, concurrent.futures, hashlib, io, json, math, os, sqlite3, threading, time
from pathlib import Path
from xml.etree import ElementTree as ET
import numpy as np
import rasterio
from rasterio.transform import from_origin
from rasterio.warp import transform_geom
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window
from rasterio.enums import Resampling, ColorInterp
from rasterio.features import geometry_mask
from PIL import Image
import requests
from shapely.geometry import shape, box, mapping
from shapely.prepared import prep
from pmtiles.writer import Writer
from pmtiles.tile import Compression, TileType, zxy_to_tileid

URL='https://cartografia.dgterritorio.gov.pt/ortos2018/service'
MAX_TILE=2*1024**2
NS={'w':'http://www.opengis.net/wmts/1.0','o':'http://www.opengis.net/ows/1.1'}
def sha(data):return hashlib.sha256(data).hexdigest()
def emit(**v):print(json.dumps(v),flush=True)
def digest(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',required=True,type=Path)
    parser.add_argument('--capabilities',required=True,type=Path)
    parser.add_argument('--boundary',required=True,type=Path)
    parser.add_argument('--samples-only',action='store_true')
    args=parser.parse_args();root=args.root;root.mkdir(exist_ok=True,mode=0o700)
    if args.capabilities.stat().st_size>1024**2 or args.boundary.stat().st_size>16*1024**2:raise ValueError('Input limit')
    doc=ET.fromstring(args.capabilities.read_bytes())
    layer=next(l for l in doc.findall('.//w:Layer',NS) if l.findtext('o:Identifier',namespaces=NS)=='Ortos2018-RGB')
    assert layer.findtext('w:TileMatrixSetLink/w:TileMatrixSet',namespaces=NS)=='PTTM_06'
    matrix=next(m for s in doc.findall('.//w:Contents/w:TileMatrixSet',NS) for m in s.findall('w:TileMatrix',NS)
                if s.findtext('o:SupportedCRS',namespaces=NS)=='EPSG:3763' and m.findtext('o:Identifier',namespaces=NS)=='07')
    res=float(matrix.findtext('w:ScaleDenominator',namespaces=NS))*.00028
    assert abs(res-18.7683105469)<.001
    left,top=map(float,matrix.findtext('w:TopLeftCorner',namespaces=NS).split())
    width,height=int(matrix.findtext('w:MatrixWidth',namespaces=NS)),int(matrix.findtext('w:MatrixHeight',namespaces=NS))
    assert (width,height)==(73,128) and (left,top)==(-170000,290000)
    b=json.loads(args.boundary.read_bytes());b=b.get('geometry',b)
    if b['type']=='FeatureCollection':b=b['features'][0]['geometry']
    land=shape(transform_geom('EPSG:4326','EPSG:3763',b));prepared=prep(land);span=res*256
    inventory=[(col,row) for row in range(height) for col in range(width)
               if prepared.intersects(box(left+col*span,top-(row+1)*span,left+(col+1)*span,top-row*span))]
    assert 1000<len(inventory)<6000
    thread=threading.local();tiles=root/'native-tiles';tiles.mkdir(exist_ok=True)
    def fetch(coord):
        col,row=coord;path=tiles/f'{col}-{row}.png';receipt=path.with_suffix('.sha256')
        if path.exists():
            assert path.stat().st_size<=MAX_TILE and digest(path)==receipt.read_text().strip()
            return coord,path
        if not hasattr(thread,'session'):thread.session=requests.Session()
        query=dict(SERVICE='WMTS',REQUEST='GetTile',VERSION='1.0.0',LAYER='Ortos2018-RGB',STYLE='default',FORMAT='image/png',
                   TILEMATRIXSET='PTTM_06',TILEMATRIX='07',TILEROW=row,TILECOL=col)
        for attempt in range(4):
            try:
                with thread.session.get(URL,params=query,stream=True,timeout=(45,45),allow_redirects=False) as r:
                    r.raise_for_status();assert r.headers.get('content-type','').startswith('image/png')
                    chunks=[];size=0
                    for data in r.iter_content(65536):
                        size+=len(data)
                        if size>MAX_TILE:raise ValueError('Tile too large')
                        chunks.append(data)
                    data=b''.join(chunks)
                image=Image.open(io.BytesIO(data));assert image.size==(256,256);image.load()
                temporary=path.with_suffix('.partial');temporary.write_bytes(data)
                receipt.write_text(sha(data)+'\n');temporary.replace(path);time.sleep(.3)
                return coord,path
            except (requests.RequestException,AssertionError):
                if attempt==3:raise
                time.sleep(5*2**attempt)
    samples=[]
    for name,lon,lat in [('Porto',-8.63,41.17),('Evora',-7.91,38.57),('Faro',-7.94,37.02),('Sesimbra',-9.09,38.44)]:
        point=transform_geom('EPSG:4326','EPSG:3763',{'type':'Point','coordinates':[lon,lat]})['coordinates']
        coord=(int((point[0]-left)/span),int((top-point[1])/span));_,path=fetch(coord)
        pixels=np.array(Image.open(path).convert('RGBA'))
        assert np.count_nonzero(pixels[:,:,3])>256*256*.1 and pixels[:,:,:3].std()>8,'Blank overview sample'
        samples.append({'name':name,'col':coord[0],'row':coord[1],'sha256':digest(path),'opaquePixels':int(np.count_nonzero(pixels[:,:,3]))})
        Image.open(path).save(root/(name+'.png'))
    (root/'qualification.json').write_text(json.dumps({'passed':True,'year':2018,'nativeResolutionMetres':res,'samples':samples,
        'capabilitiesSha256':digest(args.capabilities),'boundarySha256':digest(args.boundary)},indent=2)+'\n')
    emit(qualified=True,sourceTiles=len(inventory),nativeResolutionMetres=res)
    if args.samples_only:return
    native=root/'mainland-2018-native.tif'
    with rasterio.Env(GDAL_CACHEMAX=64*1024**2),rasterio.open(native,'w',driver='GTiff',width=width*256,height=height*256,count=4,
        dtype='uint8',crs='EPSG:3763',transform=from_origin(left,top,res,res),tiled=True,blockxsize=256,blockysize=256,
        compress='deflate',BIGTIFF='IF_SAFER',SPARSE_OK=True) as output:
        output.colorinterp=(ColorInterp.red,ColorInterp.green,ColorInterp.blue,ColorInterp.alpha)
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            for index,((col,row),path) in enumerate(executor.map(fetch,inventory)):
                pixels=np.array(Image.open(path).convert('RGBA'));output.write(pixels.transpose(2,0,1),window=Window(col*256,row*256,256,256))
                if index%100==0:emit(downloaded=index+1,total=len(inventory))
        output.build_overviews([2,4,8,16,32,64],Resampling.average)
    db=sqlite3.connect(root/'overview.mbtiles');db.execute('CREATE TABLE tiles(z integer,x integer,y integer,data blob,PRIMARY KEY(z,x,y))')
    bounds=shape(b).bounds;scale=2**13;radius=20037508.342789244;pixel=radius*2/(scale*256)
    def xy(lon,lat):return (lon+180)/360*scale,(1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*scale
    x0,y1=xy(bounds[0],bounds[1]);x1,y0=xy(bounds[2],bounds[3]);x0,y0,x1,y1=math.floor(x0),math.floor(y0),math.floor(x1),math.floor(y1)
    mercator_land=shape(transform_geom('EPSG:4326','EPSG:3857',b));land_tiles=prep(mercator_land)
    def store(z,x,y,pixels):
        if not pixels[:,:,3].any():return
        data=io.BytesIO();Image.fromarray(pixels,'RGBA').save(data,format='PNG',compress_level=3)
        db.execute('INSERT INTO tiles VALUES(?,?,?,?)',(z,x,y,data.getvalue()))
    with rasterio.Env(GDAL_CACHEMAX=64*1024**2),rasterio.open(native) as src, WarpedVRT(src,crs='EPSG:3857',
         transform=from_origin(-radius+x0*256*pixel,radius-y0*256*pixel,pixel,pixel),width=(x1-x0+1)*256,height=(y1-y0+1)*256,
         resampling=Resampling.bilinear,warp_mem_limit=64) as vrt:
        for y in range(y0,y1+1):
            for x in range(x0,x1+1):
                l,t=-radius+x*256*pixel,radius-y*256*pixel
                tile=box(l,t-256*pixel,l+256*pixel,t)
                if not land_tiles.intersects(tile):continue
                pixels=vrt.read(window=Window((x-x0)*256,(y-y0)*256,256,256)).transpose(1,2,0)
                mask=geometry_mask([mapping(mercator_land.intersection(tile))],out_shape=(256,256),transform=from_origin(l,t,pixel,pixel),invert=True)
                pixels[:,:,3]=np.where(mask,pixels[:,:,3],0);store(13,x,y,pixels)
            db.commit()
            if y%10==0:emit(reprojectedRow=y-y0+1,totalRows=y1-y0+1)
    for z in range(12,-1,-1):
        parents=db.execute('SELECT DISTINCT x/2,y/2 FROM tiles WHERE z=?',(z+1,)).fetchall()
        for x,y in parents:
            image=Image.new('RGBA',(512,512))
            for cx,cy,data in db.execute('SELECT x,y,data FROM tiles WHERE z=? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?',
                                        (z+1,x*2,x*2+1,y*2,y*2+1)):
                image.paste(Image.open(io.BytesIO(data)),((cx%2)*256,(cy%2)*256))
            store(z,x,y,np.array(image.resize((256,256),Image.Resampling.LANCZOS)))
        db.commit();emit(overviewZoom=z,tiles=len(parents))
    archive=root/'mainland-dgt-2018-overview.pmtiles'
    rows=db.execute('SELECT z,x,y FROM tiles').fetchall();assert len(rows)<20000
    with archive.open('xb') as file:
        writer=Writer(file)
        for z,x,y in sorted(rows,key=lambda r:zxy_to_tileid(*r)):
            writer.write_tile(zxy_to_tileid(z,x,y),db.execute('SELECT data FROM tiles WHERE z=? AND x=? AND y=?',(z,x,y)).fetchone()[0])
        writer.finalize({'tile_type':TileType.PNG,'tile_compression':Compression.NONE,'min_lon_e7':round(bounds[0]*1e7),'min_lat_e7':round(bounds[1]*1e7),
            'max_lon_e7':round(bounds[2]*1e7),'max_lat_e7':round(bounds[3]*1e7),'center_lon_e7':round(-8*1e7),'center_lat_e7':round(39.5*1e7),'center_zoom':7},
            {'name':'DGT 2018 · Portugal mainland overview','attribution':'Informação geográfica cedida pela Direção-Geral do Território · Ortofotos 2018 · CC BY 4.0','year':2018,'nativeResolutionMetres':res,'format':'png'})
        file.flush();os.fsync(file.fileno())
    receipt={'passed':True,'archiveSha256':digest(archive),'archiveByteSize':archive.stat().st_size,'minimumZoom':0,'maximumZoom':13,
        'bounds':bounds,'qualificationSha256':digest(root/'qualification.json'),'sourceTiles':len(inventory),'tiles':len(rows),
        'zoomInventory':db.execute('SELECT z,count(*) FROM tiles GROUP BY z ORDER BY z').fetchall(),'nativeSha256':digest(native)}
    (root/'receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');emit(**receipt);db.close()

if __name__=='__main__':main()
