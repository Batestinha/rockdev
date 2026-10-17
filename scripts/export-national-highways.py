#!/usr/bin/env python3
"""Stream an immutable Portugal OSM extract into physical access/trail inputs."""
import argparse
import hashlib
import json
import math
import os
from collections import OrderedDict
from pathlib import Path
import osmium

TAGS={"highway","name","ref","surface","tracktype","smoothness","width","incline","sac_scale","trail_visibility",
      "via_ferrata_scale","ferrata","assisted_trail","safety_rope","ladder","rungs","stemples","handrail",
      "access","foot","foot:forward","foot:backward","bicycle","horse","motor_vehicle","bridge","tunnel","seasonal","opening_hours","oneway:foot","area"}
class Highways(osmium.SimpleHandler):
    """Bounded 0.25-degree shards. Whole ways cross seams without losing nodes."""
    def __init__(self,directory):
        super().__init__();self.directory=directory;self.count=0;self.bytes=0;self.shards={};self.handles=OrderedDict()
    def way(self,way):
        highway=way.tags.get("highway")
        if not highway or highway in {"motorway","motorway_link","construction","proposed","platform","planned","abandoned","disused","razed","demolished"} or way.tags.get("area")=="yes":return
        coordinates=[]
        for node in way.nodes:
            if not node.location.valid():raise ValueError("OSM extract omits a highway node")
            coordinates.append([node.lon,node.lat])
        if len(coordinates)<2:return
        feature={"type":"Feature","properties":{"@id":f"way/{way.id}","@version":way.version,"@nodes":[str(node.ref) for node in way.nodes],"@tags":{tag.k:tag.v for tag in way.tags},**{tag.k:tag.v for tag in way.tags if tag.k in TAGS}},
                 "geometry":{"type":"LineString","coordinates":coordinates}}
        data=(json.dumps(feature,separators=(",",":"),ensure_ascii=False)+"\n").encode()
        if len(data)>16*1024*1024:raise ValueError("highway feature exceeds bound")
        west=min(p[0] for p in coordinates);east=max(p[0] for p in coordinates)
        south=min(p[1] for p in coordinates);north=max(p[1] for p in coordinates)
        keys={(math.floor(x*4),math.floor(y*4)) for x,y in coordinates}
        # Cover every crossed cell, including long straight edges.
        for i in range(math.floor(west*4),math.floor(east*4)+1):
            for j in range(math.floor(south*4),math.floor(north*4)+1):keys.add((i,j))
        if len(keys)>64:raise ValueError("highway extent exceeds bounded shard fanout")
        self.count+=1
        for i,j in sorted(keys):
            key=f"{i}_{j}";entry=self.shards.setdefault(key,{"fileName":f"{key}.geojsonseq","bounds":[i/4,j/4,(i+1)/4,(j+1)/4],"features":0,"byteSize":0})
            entry["features"]+=1;entry["byteSize"]+=len(data);self.bytes+=len(data)
            if len(self.shards)>4096 or entry["byteSize"]>64*1024*1024 or self.bytes>2*1024**3:raise ValueError("national highway shards exceed storage bounds")
            stream=self.handles.pop(key,None)
            if stream is None:stream=(self.directory/entry["fileName"]).open("ab")
            self.handles[key]=stream;stream.write(data)
            if len(self.handles)>64:self.handles.popitem(last=False)[1].close()
    def close(self):
        for stream in self.handles.values():stream.close()
        self.handles.clear()

def digest_file(path):
    digest=hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda:source.read(8*1024*1024),b""):digest.update(chunk)
    return digest.hexdigest()

if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("--input",type=Path,required=True);parser.add_argument("--output",type=Path,required=True)
    parser.add_argument('--node-index',type=Path)
    args=parser.parse_args()
    if args.input.is_symlink() or not args.input.is_file() or args.input.stat().st_size>1024*1024*1024:parser.error("invalid bounded PBF")
    args.output.mkdir(mode=0o700) # No append/reuse of incomplete inputs.
    handler=Highways(args.output)
    try:handler.apply_file(str(args.input),locations=True,idx=f'sparse_file_array,{args.node_index}' if args.node_index else 'flex_mem')
    finally:
        handler.close()
        if args.node_index: args.node_index.unlink(missing_ok=True)
    with osmium.io.Reader(str(args.input)) as reader:timestamp=reader.header().get("osmosis_replication_timestamp")
    shards=[{**entry,"sha256":digest_file(args.output/entry["fileName"])} for key,entry in sorted(handler.shards.items())]
    receipt={"schemaVersion":2,"containsOriginalNodes":True,"inputSha256":digest_file(args.input),"inputByteSize":args.input.stat().st_size,"sourceSnapshot":timestamp,
             "features":handler.count,"outputByteSize":handler.bytes,"shards":shards,"license":"https://opendatacommons.org/licenses/odbl/1-0/"}
    (args.output/"receipt.json").write_text(json.dumps(receipt,indent=2)+"\n")
    print(json.dumps({"features":handler.count,"shards":len(shards),"byteSize":handler.bytes,"sourceSnapshot":timestamp}))
