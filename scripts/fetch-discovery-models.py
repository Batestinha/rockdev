#!/usr/bin/env python3
"""Build-time-only download of checksum-pinned discovery models; inference is offline."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import urlopen


def acquire(manifest_path:Path,output:Path):
    if manifest_path.stat().st_size>1024**2:
        raise ValueError("model manifest exceeds bound")
    manifest=json.loads(manifest_path.read_bytes())
    for item in manifest["files"]:
        name=item["name"]
        if name.startswith("/") or any(part in ("", ".", "..") for part in name.split("/")):
            raise ValueError("invalid model asset name")
        url=item.get("url") or f"https://huggingface.co/google/owlvit-base-patch32/resolve/{manifest['owlvitRevision']}/{name.split('/')[-1]}"
        parsed=urlparse(url)
        if parsed.scheme!="https" or parsed.hostname not in ("huggingface.co","download.pytorch.org"):
            raise ValueError("model source is not a reviewed official host")
        path=output/name
        path.parent.mkdir(parents=True,exist_ok=True)
        temporary=path.with_name(path.name+".partial")
        temporary.unlink(missing_ok=True)
        sha=hashlib.sha256()
        count=0
        with urlopen(url,timeout=60) as response,open(temporary,"xb") as target:
            while data:=response.read(1024**2):
                count+=len(data)
                if count>item["byteSize"]: raise ValueError("model download exceeds expected size")
                sha.update(data)
                target.write(data)
            target.flush()
            os.fsync(target.fileno())
        if count!=item["byteSize"] or sha.hexdigest()!=item["sha256"]:
            temporary.unlink(missing_ok=True)
            raise ValueError("model checksum mismatch")
        os.replace(temporary,path)
    (output/"manifest.json").write_text(json.dumps(manifest,separators=(",",":")))


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--manifest",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    args=parser.parse_args()
    acquire(args.manifest,args.output)
