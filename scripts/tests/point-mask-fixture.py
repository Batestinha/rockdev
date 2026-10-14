"""Exclusion topology regression, run by real-browser native acceptance."""
import importlib.util
import json
import sys
from pathlib import Path

scripts = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(scripts))
spec = importlib.util.spec_from_file_location('native', scripts / 'discover-point-cloud.py')
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)
from shapely.geometry import MultiPolygon, Point, Polygon, box, mapping


class Identity:
    def transform(self, *coordinates):
        return coordinates


checks = []
def check(name, passed):
    checks.append({'name': name, 'passed': bool(passed)})


mask = box(0, 0, 40, 40).difference(box(10, 10, 30, 30))
fixed = native.native_exclusion(mapping(mask), Identity())
check('valid-exclusion-unchanged', fixed.equals_exact(mask, 0))
check('water-island-remains-eligible', not fixed.intersects(Point(20, 20)))
overlapping = MultiPolygon([box(0, 0, 20, 20), box(10, 0, 30, 20)])
fixed = native.native_exclusion(mapping(overlapping), Identity())
# Preserve all component interiors, including their overlap. Invalid multi-
# polygons must not lose overlapping mandatory exclusion area during repair.
check('overlapping-exclusions-remain-excluded', fixed.is_valid and fixed.covers(box(0, 0, 30, 20)))
bowtie = Polygon([(0, 0), (10, 10), (0, 10), (10, 0), (0, 0)])
fixed = native.native_exclusion(mapping(bowtie), Identity())
check('crossing-ring-repairs-without-buffer', fixed.is_valid and abs(fixed.area - 50) < 1e-9)
check('missing-mask-stays-absent', native.native_exclusion(None, Identity()) is None)
captured = json.loads((scripts / 'tests/fixtures/point-mask-projection.json').read_text())
converter = native.Transformer.from_crs('EPSG:4326', captured['nativeCrs'])
unrepaired = native.transform(converter.transform, native.shape(captured['geometry']))
check('production-projection-defect-reproduced', not unrepaired.is_valid)
fixed = native.native_exclusion(captured['geometry'], converter)
check('production-projection-topology-repaired', fixed.is_valid and not fixed.is_empty)
print(json.dumps({'passed': all(c['passed'] for c in checks), 'checks': checks}))
