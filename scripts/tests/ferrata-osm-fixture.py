"""Small owned OSM source; exercise the production extractor, including a route approach."""
from pathlib import Path
import hashlib,json,subprocess,sys,osmium
root,runtime=map(Path,sys.argv[1:3]);source=runtime/'ferrata.osm.pbf'
header=osmium.io.Header();header.set('osmosis_replication_timestamp','2026-10-14T00:00:00Z')
w=osmium.SimpleWriter(str(source),header=header)
cases=[('Explicit ferrata',{'highway':'via_ferrata'}),('Graded ferrata',{'highway':'path','via_ferrata_scale':'2+'}),('Legacy ferrata',{'highway':'path','ferrata':'yes'}),('Difficult ordinary trail',{'highway':'path','sac_scale':'difficult_alpine_hiking','safety_rope':'yes','ladder':'yes'}),('Ferrata approach',{'highway':'path'}),('Invalid grade',{'highway':'path','via_ferrata_scale':'unknown'})]
for i,_ in enumerate(cases):
 for j in range(2):w.add_node(osmium.osm.mutable.Node(id=i*2+j+1,location=(-9.1508+j*.0016,38.7495+i*.0002)))
for i,(name,tags) in enumerate(cases):w.add_way(osmium.osm.mutable.Way(id=i+1,nodes=[i*2+1,i*2+2],tags={'name':name,**tags}))
w.add_relation(osmium.osm.mutable.Relation(id=90,tags={'type':'route','route':'via_ferrata','name':'Route with approach'},members=[('w',1,''),('w',5,'approach')]))
w.close()
subprocess.run([sys.executable,str(root/'scripts/extract-outdoor-features.py'),'--source',str(source),'--source-url','https://fixture.example.test/ferrata.osm.pbf','--source-sha256',hashlib.sha256(source.read_bytes()).hexdigest(),'--output',str(runtime/'ferrata.geojsonseq'),'--receipt',str(runtime/'ferrata-extraction.json'),'--node-index',str(runtime/'ferrata-nodes.idx')],check=True,stdout=subprocess.DEVNULL)
print(json.dumps({'sourceBytes':source.stat().st_size,'cases':len(cases)}))
