#!/usr/bin/env python3
"""Development assembler: content-checked inputs for the immutable national seed image."""
import argparse,errno,hashlib,json,os,shutil,uuid
from pathlib import Path

def normalize(v):
    if isinstance(v,float) and v.is_integer():return int(v)
    if isinstance(v,dict):return {k:normalize(a) for k,a in v.items()}
    if isinstance(v,list):return [normalize(a) for a in v]
    return v
def canonical(v):return json.dumps(normalize(v),sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def sha(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def digest(v):return hashlib.sha256(canonical(v)).hexdigest()
def stable_uuid(value):
    b=bytearray(hashlib.sha256(value.encode()).digest()[:16]);b[6]=(b[6]&15)|80;b[8]=(b[8]&63)|128
    return str(uuid.UUID(bytes=bytes(b)))

def main():
    parser=argparse.ArgumentParser()
    for name in ['metadata','source-root','osm-root','boundary-root','output']:
        parser.add_argument('--'+name,type=Path,required=True)
    a=parser.parse_args();a.output.mkdir(mode=0o700,parents=True,exist_ok=False)
    inventory=json.loads((a.metadata/'national-dgt-inventory.json').read_bytes());access=json.loads((a.metadata/'access-receipt.json').read_bytes())
    configuration=json.loads((a.metadata/'configuration.json').read_bytes())
    script_root=Path(__file__).parent
    algorithm=digest({'generatorSha256':sha(script_root/'generate-cliff-toe-candidates.py'),'preparationSha256':sha(script_root/'prepare-national-detector-cell.py'),'gridVersion':2})
    acquisition=json.loads((a.metadata/'dgt-acquisition-receipt.json').read_bytes())
    verification=json.loads((a.metadata/'verification.json').read_bytes())
    source={'schemaVersion':1,'contract':'topomare.rockdev.national-detector-source.v1','sourceId':'dgt-mainland-preserved-arrabida',
      'sourceVersion':'native-20260829-'+sha(a.metadata/'national-dgt-inventory.json')[:24],'territory':'MAINLAND',
      'title':'DGT 0.5 m terrain · preserved Arrábida coverage','acquiredAt':acquisition['acquiredAt'],'product':'DTM','nativeCrs':'EPSG:3763',
      'verticalDatum':'Cascais height datum','resolutionMetres':0.5,'coverage':inventory['coverage'],'license':'CC BY 4.0',
      'attribution':'© Direção-Geral do Território','metadataUrl':'https://www.dgterritorio.gov.pt/descarregamento-de-dados-lidar-de-portugal-continental',
      'analysisAllowed':True,'sampleVerifiedAt':verification['sampleVerifiedAt'],'assets':inventory['assets'],'access':access}
    source['sourceVersion']='native-v1-'+digest({k:v for k,v in source.items() if k!='sourceVersion'})[:32]
    source_sha=digest(source)
    profile={'profileId':stable_uuid('national-bootstrap:'+source_sha+algorithm),'sourceManifestSha256':source_sha,'geography':inventory['coverage'],
      'algorithm':'CLIFF_TOE_APRON_GRID_V2','algorithmSha256':algorithm,'configuration':configuration,'configurationSha256':digest(configuration)}
    files=[]
    def add(path,target,expected=None):
        if path.is_symlink() or not path.is_file():raise ValueError('seed source must be a regular file')
        size=path.stat().st_size;checksum=sha(path)
        if not 0<size<=2*1024**3 or (expected and (expected['sha256']!=checksum or expected['byteSize']!=size)):raise ValueError('seed source differs from receipt')
        if not target.startswith('national/') or any(p in ('','..','.') for p in target.split('/')):raise ValueError('unsafe seed path')
        out=a.output/target;out.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        try:os.link(path,out)
        except OSError as error:
            if error.errno!=errno.EXDEV:raise
            with path.open('rb') as src,out.open('xb') as dst:
                shutil.copyfileobj(src,dst,8*1024**2);dst.flush();os.fsync(dst.fileno())
            if out.stat().st_size!=size or sha(out)!=checksum:raise ValueError('copied seed source differs from receipt')
        files.append({'path':target,'byteSize':size,'sha256':checksum})
    prefix='national/sources/'+source_sha+'/'
    for asset in source['assets']:add(a.source_root/asset['fileName'],prefix+asset['fileName'],asset)
    add(a.metadata/'access.geojson',prefix+'access.geojson',access)
    osm=json.loads((a.osm_root/'receipt.json').read_bytes())
    for shard in osm['shards']:add(a.osm_root/shard['fileName'],'national/osm/'+shard['fileName'],shard)
    add(a.osm_root/'receipt.json','national/osm/receipt.json')
    for name in ['mainland-boundary.geojson','receipt.json']:add(a.boundary_root/name,'national/bootstrap/caop-'+name)
    for name in ['national-dgt-inventory.json','dgt-acquisition-receipt.json','dgt-open-data.html','verification.json']:add(a.metadata/name,'national/bootstrap/'+name)
    bootstrap={'schemaVersion':1,'source':source,'profile':profile,'boundaryFile':'caop-mainland-boundary.geojson',
      'boundarySha256':sha(a.boundary_root/'mainland-boundary.geojson'),'licenseSha256':sha(a.metadata/'dgt-open-data.html'),
      'acquisitionConfiguration':{'algorithmSha256':algorithm,'configuration':configuration,'maximumQueuedCells':25,'maximumDownloadBytes':8*1024**3}}
    path=a.output/'bootstrap-input.json';path.write_bytes(canonical(bootstrap));add(path,'national/bootstrap/bootstrap.json');path.unlink()
    manifest={'schemaVersion':1,'contract':'topomare.rockdev.national-data-seed.v1','files':sorted(files,key=lambda f:f['path'])}
    (a.output/'seed.json').write_bytes(canonical(manifest))
    print(json.dumps({'manifestSha256':digest(manifest),'sourceManifestSha256':source_sha,'profileId':profile['profileId'],'algorithmSha256':algorithm,'files':len(files),'byteSize':sum(f['byteSize'] for f in files)}))
if __name__=='__main__':main()
