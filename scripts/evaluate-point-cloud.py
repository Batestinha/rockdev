#!/usr/bin/env python3
"""Evaluate the native detector against reviewed, geographically disjoint LAZ cells.

The manifest supplies fully reviewed cells, source-bound worker payloads and
human object footprints. It never supplies predictions or pass/fail metrics.
Masked positives are reported separately. A failing receipt cannot activate
production. The raw files are verified by the same native detector as workers.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import tempfile
from shapely.geometry import shape, box
from shapely.ops import transform
from discovery_crs import PointTransformer as Transformer

KINDS = ('BOULDER', 'LOW_CLIFF', 'CLIFF_TO_APRON')
PARTITIONS = ('TRAIN', 'VALIDATION', 'TEST')
MAX_JSON = 16 * 1024**2


def read_json(path):
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= MAX_JSON:
        raise ValueError('Evaluation input must be a bounded regular file')
    return json.loads(path.read_bytes())


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def retained(directory, name, value):
    data = canonical(value)
    path = directory / name
    if path.exists():
        if path.is_symlink() or path.read_bytes() != data:
            raise ValueError('Retained evaluation evidence changed')
        return
    with path.open('xb') as output:
        output.write(data)


def evaluate(manifest, root, source_root, acquisition_root, worker_image, evidence_directory):
    if manifest.get('contract') != 'topomare.rockdev.point-cloud-ground-truth.v1':
        raise ValueError('A versioned, reviewed ground-truth manifest is required')
    cases = manifest.get('cases', [])
    if not 1 <= len(cases) <= 1000:
        raise ValueError('Evaluation needs 1–1000 reviewed cells')
    spec = importlib.util.spec_from_file_location('point_detector', Path(__file__).with_name('discover-point-cloud.py'))
    native = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(native)
    evidence_directory.mkdir(mode=0o700)
    retained(evidence_directory, hashlib.sha256(canonical(manifest)).hexdigest()+'.manifest.json', manifest)
    groups, objects, regions, issued = {}, set(), [], []
    project = Transformer.from_crs('EPSG:4326', 'EPSG:3763', always_xy=True)
    for case in cases:
        group, partition = case['spatialGroup'], case['partition']
        if not isinstance(group, str) or not 1 <= len(group) <= 200 or partition not in PARTITIONS or case.get('fullyReviewed') is not True:
            raise ValueError('Each cell needs its geographic group, partition and complete human review')
        if group in groups and groups[group] != partition:
            raise ValueError('A geographic group crosses data partitions')
        groups[group] = partition
        relative = Path(case['workFile'])
        if relative.is_absolute() or '..' in relative.parts:
            raise ValueError('Worker input must stay inside the manifest directory')
        path = root / relative
        if path.resolve().is_relative_to(root.resolve()) is False:
            raise ValueError('Worker input escaped its manifest directory')
        work = read_json(path)
        work_sha = hashlib.sha256(canonical(work)).hexdigest()
        if work_sha != case['workSha256'] or work.get('configuration', {}).get('engine') != 'POINT_CLOUD_V1':
            raise ValueError('Evaluation source differs from the reviewed worker payload')
        terrain = work['terrain']
        if terrain['source']['nativeCrs'] != 'EPSG:3763':
            raise ValueError('This quality release evaluates the mainland metric CRS')
        core = box(*terrain['cell']['bounds'])
        for previous, prior_partition in regions:
            if partition != prior_partition and core.distance(previous) < 1000:
                raise ValueError('Training, validation and test cells require at least 1 km geographic separation')
        regions.append((core, partition))
        annotations = case.get('annotations', [])
        if len(annotations) > 2000 or not case.get('reviewReceiptSha256') or not re.fullmatch('[a-f0-9]{64}', case['reviewReceiptSha256']):
            raise ValueError('Bounded annotations need their immutable human review receipt')
        annotations_sha = hashlib.sha256(canonical(annotations)).hexdigest()
        if annotations_sha != case.get('annotationsSha256'):
            raise ValueError('Annotations differ from the reviewed manifest')
        review_path = Path(case['reviewReceiptFile'])
        if review_path.is_absolute() or '..' in review_path.parts or not (root/review_path).resolve().is_relative_to(root.resolve()):
            raise ValueError('Human review receipt must stay inside the manifest directory')
        review = read_json(root/review_path)
        if (hashlib.sha256(canonical(review)).hexdigest() != case['reviewReceiptSha256']
                or review.get('contract') != 'topomare.rockdev.point-cloud-review.v1'
                or review.get('workSha256') != work_sha or review.get('annotationsSha256') != annotations_sha
                or review.get('fullyReviewed') is not True or not review.get('reviewerSubjectId') or not review.get('reviewedAt')):
            raise ValueError('Human review receipt does not bind this complete review and source')
        retained(evidence_directory, work_sha+'.work.json', work)
        retained(evidence_directory, annotations_sha+'.annotations.json', annotations)
        retained(evidence_directory, case['reviewReceiptSha256']+'.review.json', review)
        for annotation in annotations:
            identity = annotation['objectId']
            if identity in objects or annotation['kind'] not in KINDS or not isinstance(annotation['presence'], bool):
                raise ValueError('Each reviewed object must have one identity, class and explicit presence')
            objects.add(identity)
            polygon = transform(project.transform, shape(annotation['footprint']))
            if polygon.geom_type not in ('Polygon', 'MultiPolygon') or not polygon.is_valid or polygon.is_empty or not core.covers(polygon.centroid):
                raise ValueError('An annotation must be a valid footprint owned by its reviewed cell')
        issued.append((case, work, core, work_sha))
    classes = {kind: {'positives': 0, 'negatives': 0, 'positiveGroups': 0, 'maskedPositives': 0,
        'partitions': {p: {'positives': 0, 'negatives': 0, 'truePositives': 0, 'falsePositives': 0, 'falseNegatives': 0, 'maskedPositives': 0} for p in PARTITIONS}} for kind in KINDS}
    positive_groups = {kind: set() for kind in KINDS}
    evidence = []
    for ordinal, (case, work, core, work_sha) in enumerate(issued):
        # Exact TemporaryDirectory ownership is recorded by the runtime and
        # removed on success/failure. No source file or retained receipt is deleted.
        with tempfile.TemporaryDirectory(prefix=f'rockdev-point-evaluation-{ordinal}-') as scratch:
            directory = Path(scratch)
            for attempt in range(128):
                result = native.run(work, source_root, acquisition_root, directory, 'pdal', 900)
                if result['status'] == 'COMPLETED':
                    break
            else:
                raise ValueError('Evaluation exceeded its bounded continuation count')
            predictions = result['run']['candidates']
            mask_geometry = work['terrain']['scanPolicyMask'].get('geometry')
            excluded = transform(project.transform, shape(mask_geometry)) if mask_geometry else None
            for kind in KINDS:
                counts = classes[kind]['partitions'][case['partition']]
                positives, negatives = [], []
                for annotation in case['annotations']:
                    if annotation['kind'] != kind:
                        continue
                    polygon = transform(project.transform, shape(annotation['footprint']))
                    if annotation['presence'] and excluded is not None and polygon.intersects(excluded):
                        counts['maskedPositives'] += 1
                        classes[kind]['maskedPositives'] += 1
                        continue
                    if annotation['presence']:
                        positives.append(polygon)
                        positive_groups[kind].add(case['spatialGroup'])
                        classes[kind]['positives'] += 1
                    else:
                        negatives.append(polygon)
                        classes[kind]['negatives'] += 1
                counts['positives'] += len(positives)
                counts['negatives'] += len(negatives)
                matched = set()
                for candidate in sorted((c for c in predictions if c['kind'] == kind), key=lambda c: (-c['score'], c['stableKey'])):
                    footprint = transform(project.transform, shape(candidate['footprint']))
                    choices = [(footprint.intersection(p).area / max(footprint.union(p).area, .001), i) for i, p in enumerate(positives) if i not in matched]
                    overlap, identity = max(choices, default=(0, -1))
                    if overlap >= .25:
                        matched.add(identity)
                        counts['truePositives'] += 1
                    else:
                        # A fully reviewed cell accounts for every unmatched
                        # prediction, including duplicates and explicit negatives.
                        counts['falsePositives'] += 1
                counts['falseNegatives'] += len(positives)-len(matched)
            run_sha = hashlib.sha256(canonical(result['run'])).hexdigest()
            retained(evidence_directory, run_sha+'.run.json', result['run'])
            evidence.append({'workSha256': work_sha, 'annotationSha256': case['annotationsSha256'],
                'reviewReceiptSha256': case['reviewReceiptSha256'], 'partition': case['partition'], 'spatialGroup': case['spatialGroup'],
                'runSha256': run_sha, 'measurement': result['measurement']})
    accepted = True
    for kind in KINDS:
        item = classes[kind]
        item['positiveGroups'] = len(positive_groups[kind])
        ready = item['positives'] >= 100 and item['negatives'] >= 50 and item['positiveGroups'] >= 5
        for partition, counts in item['partitions'].items():
            tp, fp, fn = (counts[k] for k in ('truePositives', 'falsePositives', 'falseNegatives'))
            counts['precision'] = tp / (tp+fp) if tp+fp else 0
            counts['recall'] = tp / (tp+fn) if tp+fn else 0
            if partition != 'TRAIN':
                ready &= counts['positives'] > 0 and counts['negatives'] > 0 and counts['precision'] >= .9 and counts['recall'] >= .8
        item['accepted'] = bool(ready)
        accepted &= ready
    return {'contract': 'topomare.rockdev.point-cloud-quality.v1', 'engine': 'POINT_CLOUD_V1',
        'workerImageDigest': worker_image, 'implementationSha256': hashlib.sha256(Path(native.__file__).read_bytes()).hexdigest(),
        'manifestSha256': hashlib.sha256(canonical(manifest)).hexdigest(), 'geographicallyDisjoint': True,
        'minimumPartitionSeparationMetres': 1000, 'matchingIoU': .25, 'classes': classes, 'evidence': evidence, 'accepted': bool(accepted)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--source-root', type=Path, required=True)
    parser.add_argument('--acquisition-root', type=Path, required=True)
    parser.add_argument('--worker-image-digest', required=True)
    args = parser.parse_args()
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', args.worker_image_digest):
        raise ValueError('Pin the evaluated worker image by digest')
    if args.output.exists():
        raise ValueError('Refusing to replace an immutable evaluation receipt')
    receipt = evaluate(read_json(args.manifest), args.manifest.parent, args.source_root, args.acquisition_root,
        args.worker_image_digest, args.output.with_name(args.output.name+'.evidence'))
    with args.output.open('xb') as output:
        output.write(canonical(receipt)+b'\n')
    print(json.dumps({'accepted': receipt['accepted'], 'receipt': str(args.output), 'sha256': hashlib.sha256(canonical(receipt)).hexdigest()}))
