"""Development-only qualification of an actual retained DGT RGB source.

Checks original bytes, the acquisition bridge, RGB preparation and exact native
pixels. It does not issue or publish a scan, source registration or model result.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import resource
import sys
import time

os.environ["GDAL_NUM_THREADS"]="1"
os.environ["OPENBLAS_NUM_THREADS"]="1"
import numpy as np
import rasterio
from rasterio.warp import transform_geom
from rasterio.windows import from_bounds


def module(name,path):
    specification=importlib.util.spec_from_file_location(name,path)
    result=importlib.util.module_from_spec(specification);specification.loader.exec_module(result)
    return result


def sha(path):
    digest=hashlib.sha256()
    with path.open("rb") as source:
        while block:=source.read(1024**2):digest.update(block)
    return digest.hexdigest()


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--scripts",type=Path,default=Path(__file__).resolve().parents[1])
    parser.add_argument("--source-root",type=Path,required=True)
    parser.add_argument("--source-sha256",required=True)
    parser.add_argument("--original-receipt-sha256",required=True)
    parser.add_argument("--image-digest",required=True)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args();started=time.monotonic()
    sys.path.insert(0,str(args.scripts))
    inspector=module("inspect_discovery_source",args.scripts/"inspect-discovery-source.py")
    preparer=module("prepare_discovery_imagery",args.scripts/"prepare-discovery-imagery.py")
    source_key=f"sha256/{args.source_sha256[:2]}/{args.source_sha256}"
    source_path=args.source_root/source_key
    bounds=[-83632,-135912,-83568,-135848]
    ring=[[bounds[0],bounds[1]],[bounds[2],bounds[1]],[bounds[2],bounds[3]],[bounds[0],bounds[3]],[bounds[0],bounds[1]]]
    geography=transform_geom("EPSG:3763","EPSG:4326",{"type":"Polygon","coordinates":[ring]})
    work={"cellId":"00000000-0000-4000-8000-000000000464","geography":geography,
        "receipt":{"receiptSha256":args.original_receipt_sha256,
            "objects":[{"objectKey":source_key,"sha256":args.source_sha256,"byteSize":source_path.stat().st_size,
                "gdalProfile":"DGT_ORTOS_2025_GEOTIFF_V1"}]}}
    # The development cell ID above never enters a database. The retained byte
    # count, checksum and original acquisition receipt bind the actual input.
    inspected=inspector.inspect(work,args.source_root,args.image_digest)
    assert len(inspected["sources"])==1 and inspected["sources"][0]["modality"]=="VISUAL"
    source=inspected["sources"][0]["source"]
    manifest_sha=hashlib.sha256(json.dumps(source,sort_keys=True,separators=(",",":"),allow_nan=False).encode()).hexdigest()
    prepared=preparer.prepare({"source":source,"sourceManifestSha256":manifest_sha,"cell":{"bounds":bounds,"haloMetres":0}},
        args.source_root,args.output,args.source_root)
    with rasterio.open(source_path) as original,rasterio.open(prepared["analysisPath"]) as output:
        original_window=from_bounds(*bounds,transform=original.transform)
        rgb=original.read([1,2,3],window=original_window)
        alpha=original.read(5,window=original_window)>0
        assert tuple(color.name for color in original.colorinterp)==("red","green","blue","nir","alpha")
        assert tuple(color.name for color in output.colorinterp)==("red","green","blue","alpha")
        assert output.res==(.25,.25) and output.crs==original.crs
        assert np.array_equal(output.read(4),alpha.astype(np.uint8)*255)
        assert np.array_equal(output.read([1,2,3])[:,alpha],rgb[:,alpha])
        assert output.tags()["source_manifest_sha256"]==manifest_sha
        metadata={"width":original.width,"height":original.height,"crs":str(original.crs),"resolution":list(original.res),
            "bands":[{"band":index+1,"type":dtype,"colorInterpretation":color.name}
                for index,(dtype,color) in enumerate(zip(original.dtypes,original.colorinterp))]}
    cgroup=next(line[3:] for line in Path("/proc/self/cgroup").read_text().splitlines() if line.startswith("0::"))
    cgroup_root=Path("/sys/fs/cgroup")/cgroup.lstrip("/")
    read_limit=lambda name:(cgroup_root/name).read_text().strip()
    source_files=["discovery_rgb.py","inspect-discovery-source.py","prepare-discovery-imagery.py"]
    receipt={"contract":"topomare.rockdev.discovery-rgb-source-proof.v1","originalSourceSha256":args.source_sha256,
        "originalByteSize":source_path.stat().st_size,"originalAcquisitionReceiptSha256":args.original_receipt_sha256,
        "originalItemId":"ORTOS-2025-cog-25cm-464-4","imageDigest":args.image_digest,
        "scriptSha256s":{name:sha(args.scripts/name) for name in source_files},"qualificationScriptSha256":sha(Path(__file__)),
        "originalMetadata":metadata,"cropBounds":bounds,"cropPixels":[256,256],"coveredCells":prepared["coveredCells"],
        "outputSha256":sha(Path(prepared["analysisPath"])),"rgbPixelsUnchanged":True,"alphaValidityUnchanged":True,
        "nirExcludedFromRgbAndOpacity":True,"sourceInspectionVerifiedOriginalBytes":True,
        "durationSeconds":time.monotonic()-started,"nativeMaxRssKiB":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "cgroup":{"memoryPeakBytes":int(read_limit("memory.peak")),"memoryMaxBytes":int(read_limit("memory.max")),
            "memorySwapMaxBytes":int(read_limit("memory.swap.max")),"cpuMax":read_limit("cpu.max")},
        "scope":"Isolated development source inspection and preparation; no issued work, database writes or publication."}
    (args.output/"qualification.json").write_text(json.dumps(receipt,indent=2)+"\n")
    print(json.dumps(receipt))


if __name__=="__main__":main()
