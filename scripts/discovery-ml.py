#!/usr/bin/env python3
"""Image-owned entrypoint for the current discovery worker's ML stages."""
import argparse
from pathlib import Path

import discovery_ml


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("kind",choices=["train","evaluate","scan"])
    parser.add_argument("--input",type=Path,required=True)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--root",type=Path,required=True)
    parser.add_argument("--models-root",type=Path,default=Path("/opt/rockdev-models"))
    parser.add_argument("--image-digest",required=True)
    arguments=parser.parse_args()
    for path in (arguments.input,arguments.output,arguments.root,arguments.models_root):
        if not path.is_absolute() or path!=path.resolve():
            raise ValueError("ML paths must be absolute, normalized and symlink-free")
    arguments.output.parent.mkdir(parents=True,exist_ok=True)
    request=discovery_ml.read_json(arguments.input)
    if arguments.kind=="train":
        receipt=discovery_ml.train(request,arguments.root,arguments.models_root,arguments.output.parent,arguments.image_digest)
    elif arguments.kind=="evaluate":
        receipt=discovery_ml.evaluate(request,arguments.root,arguments.models_root,arguments.output.parent,arguments.image_digest)
    else:
        receipt=discovery_ml.scan(request,arguments.root,arguments.models_root,arguments.output.parent,arguments.image_digest)
    discovery_ml.atomic_json(arguments.output,receipt)


if __name__=="__main__":
    main()
