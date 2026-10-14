"""Owned OSM source for the browser-triggered extraction/label regression."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys
import osmium

root, runtime = Path(sys.argv[1]), Path(sys.argv[2])
source, output = runtime / 'labels.osm.pbf', runtime / 'labels.geojsonseq'
header = osmium.io.Header()
header.set('osmosis_replication_timestamp', '2026-10-14T00:00:00Z')
writer = osmium.SimpleWriter(str(source), header=header)
nodes = [(-9.152, 38.748), (-9.148, 38.748), (-9.148, 38.752), (-9.152, 38.752),
         (-9.1504, 38.7496), (-9.1496, 38.7496), (-9.1496, 38.7504), (-9.1504, 38.7504)]
for identity, point in enumerate(nodes, 1):
    writer.add_node(osmium.osm.mutable.Node(id=identity, location=point))
for identity, (x, y) in enumerate(nodes[:4], 11):
    writer.add_node(osmium.osm.mutable.Node(id=identity, location=(x + .01, y)))
for identity, (x, y) in enumerate([(-9.1508,38.7497),(-9.1506,38.7497),(-9.1506,38.7499),(-9.1508,38.7499)], 21):
    writer.add_node(osmium.osm.mutable.Node(id=identity, location=(x,y)))
for identity, point, tags in [
    (50,(-9.15,38.75),{'place':'town','name':'Setúbal'}),
    (51,(-9.1506,38.7505),{'place':'town','name':'Setúbal'}),
    (60,(-9.1501,38.7499),{'natural':'beach','name':'Praia de teste'}),
    (70,(-9.1507,38.7498),{'amenity':'school','name':'Escola Árvore','addr:housenumber':'18'}),
    (80,(-9.15,38.75),{'place':'country','name':'Portugal'}),
    (81,(-9.15,38.75),{'place':'continent','name':'Europa'}),
]:
    writer.add_node(osmium.osm.mutable.Node(id=identity, location=point, tags=tags))
boundary = {'boundary':'administrative','admin_level':'6','name':'Setúbal'}
for identity, refs, tags in [
    (8,[1,2,3],boundary),(9,[3,4,1],boundary),(10,[5,6,7,8,5],{}),
    (11,[11,12,13,14,11],boundary),
    (71,[21,22,23,24,21],{'building':'school','amenity':'school','name':'Escola Árvore','addr:housenumber':'18'}),
]:
    writer.add_way(osmium.osm.mutable.Way(id=identity,nodes=refs,tags=tags))
writer.add_relation(osmium.osm.mutable.Relation(id=42,tags={'type':'boundary',**boundary},
    members=[('w',8,'outer'),('w',9,'outer'),('w',10,'inner')]))
writer.add_relation(osmium.osm.mutable.Relation(id=43,tags={'type':'boundary',**boundary},members=[('w',11,'outer')]))
writer.close()
subprocess.run([sys.executable,str(root/'scripts/extract-outdoor-features.py'),
    '--source',str(source),'--source-url','https://fixture.example.test/labels.osm.pbf',
    '--source-sha256',hashlib.sha256(source.read_bytes()).hexdigest(),
    '--output',str(output),'--receipt',str(runtime/'extraction-receipt.json'),
    '--node-index',str(runtime/'label-nodes.index')],check=True,stdout=subprocess.DEVNULL)
rows = [json.loads(line) for line in output.read_text().splitlines()]
assert any(row['properties'].get('@relation_id')=='42' for row in rows)
assert any(row['properties'].get('@label_suppressed') for row in rows)
print(json.dumps({'sourceBytes':source.stat().st_size,'extractedFeatures':len(rows)}))
