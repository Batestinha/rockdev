"""Complementary native-point climbing features and inferred scouting areas.

No detector requires another detector's proposal. All use the same original
returns and common evaluation. Empty support means unknown. Scores are ranking
heuristics, never calibrated probabilities or field qualification receipts.
"""
from collections import defaultdict, deque
import hashlib
import math
from pathlib import Path
import numpy as np
from shapely import intersects_xy
from shapely.geometry import Point, box, mapping, shape
from shapely.ops import transform, unary_union
from point_detection import base_measurement, prominence_objects, supported_polygon, owned, point_graph, radius_extreme
from scipy.spatial import cKDTree

POLICY = 'modular-climbing-features-v1'
DETECTORS = ('STEEP_FACES', 'HEIGHT_DISCONTINUITIES', 'ISOLATED_RELIEF',
             'COMPLEX_CLUSTERS', 'ROCKFALL_RECEIVING', 'WEATHERED_BEDROCK', 'CLIFF_FACES')
ENVIRONMENT = {'ROCKFALL_RECEIVING', 'WEATHERED_BEDROCK'}
CELL = 3.


def algorithm_sha256():
    digest = hashlib.sha256()
    for name in ('climbing_feature_detection.py', 'point_detection.py', 'discover-point-cloud.py', 'point_io.py', 'discovery_crs.py'):
        digest.update(name.encode()+b'\0'+Path(__file__).with_name(name).read_bytes()+b'\0')
    return digest.hexdigest()


def detect_candidates(points, owner, configuration, excluded, to_geo,
                      neighbourhood_features, robust_base, component_indices,
                      diagnostics, selection):
    qualification = selection.get('qualification', {})
    if selection.get('policy') != POLICY or not qualification or any(k not in DETECTORS for k in qualification):
        raise ValueError('DETECTOR_SELECTION_REQUIRED: exact detector qualifications are required')
    if selection.get('algorithmSha256') != algorithm_sha256():
        raise ValueError('DETECTOR_ALGORITHM_MISMATCH')
    enabled = set(qualification)
    if any(not isinstance(v, str) or len(v) != 64 or any(c not in '0123456789abcdef' for c in v) for v in qualification.values()):
        raise ValueError('DETECTOR_QUALIFICATION_INVALID')
    eligible = np.isin(points['classification'], [1, 2])
    if excluded is not None:
        eligible &= ~intersects_xy(excluded, points['x'], points['y'])
    solid = points[eligible]
    diagnostics['contextInputPoints'] += len(points)
    diagnostics['contextEligiblePoints'] += len(solid)
    if len(solid) < 24:
        diagnostics['insufficientPointSupport'] += 1
        return []
    xyz = np.column_stack([solid[a] for a in ('x', 'y', 'z')])
    _, normals, planarity, scattering, curvature, support = neighbourhood_features(xyz)
    slopes = np.degrees(np.arccos(np.clip(abs(normals[:, 2]), 0, 1)))
    observed = support >= 10
    steep = observed & (slopes >= 65) & (scattering <= .25)
    gentle = observed & (slopes <= 25) & (scattering <= .25)
    diagnostics['supportedSurfacePoints'] += int(observed.sum())
    diagnostics['steepSurfacePoints'] += int(steep.sum())
    context = box(owner[0]-32, owner[1]-32, owner[2]+32, owner[3]+32)
    results = []
    maximum = min(2000, int(configuration.get('maximumCandidates', 1000)))
    cells = defaultdict(list)
    for i in np.flatnonzero(observed):
        cells[(math.floor(xyz[i, 0]/CELL), math.floor(xyz[i, 1]/CELL))].append(int(i))
    if len(cells) > 20000:
        raise ValueError('FEATURE_CELL_BOUND: subdivide the native window')
    ground = {k: float(np.quantile(xyz[ids, 2], .1)) for k, ids in cells.items()}

    def footprint(ids, padding=.35):
        polygon, clipped = supported_polygon(xyz[ids, :2], excluded, padding)
        if polygon is None:
            return None, True
        clipped = clipped or not context.covers(polygon)
        polygon = polygon.intersection(context)
        return (polygon if polygon.geom_type == 'Polygon' and polygon.area >= 1 else None), clipped

    def emit(detector, ids, polygon=None, *, area=False, height=None,
             prominence=None, partial=False, source_face=None, inferred=False,
             extra=None, flags=()):
        if not len(ids) or len(results) >= maximum:
            return
        if polygon is None:
            polygon, clipped = footprint(ids)
            partial = partial or clipped
        if polygon is None or polygon.is_empty:
            return
        if excluded is not None:
            polygon = polygon.difference(excluded)
        if polygon.geom_type != 'Polygon' or polygon.area < 1:
            return
        anchor = np.asarray(polygon.representative_point().coords[0])
        if not owned(anchor, owner):
            diagnostics['ownedByNeighbour'] += 1
            return
        surface = xyz[ids]
        face_ids = np.asarray(ids)[steep[ids]]
        local = points[intersects_xy(polygon, points['x'], points['y'])]
        vegetation = float(np.isin(local['classification'], [3, 4, 5]).mean()) if len(local) else 0.
        artificial = float(np.isin(local['classification'], [6, 9, 26]).mean()) if len(local) else 0.
        if artificial > .6:
            diagnostics['competingMaterialDominates'] += 1
            return
        base = None if area or inferred else base_measurement(xyz, polygon, robust_base, neighbourhood_features)
        if base is not None and excluded is not None and base['polygon'].intersects(excluded):
            base = None
        # Relief and discontinuity proposals survive unresolved vertical faces.
        # Width and continuity remain unknown when no face is observed.
        width = None
        continuity = None
        if len(face_ids) >= 12:
            axis = np.linalg.eigvalsh(np.cov(xyz[face_ids, :2], rowvar=False))
            width = float(4*math.sqrt(max(axis[-1], 0)))
            continuity = float(np.clip(np.median(planarity[face_ids]), 0, 1))
        height_fit = None if height is None else float(min(1, height/8)) if detector == 'CLIFF_FACES' else float(min(1, height/2, 10/max(height, 1)))
        concentration = len(ids)/max(polygon.area, 1)
        geometry_confidence = float(np.clip(.25+.35*min(len(ids)/100, 1)+.2*(continuity or 0)-.2*vegetation-.15*partial, .05, .9))
        if inferred:
            geometry_confidence = min(.6, geometry_confidence)
        score = float(np.clip(.5*geometry_confidence+.25*(height_fit if height_fit is not None else .5)+.25*min(concentration/10, 1), 0, 1))
        kind = 'POTENTIAL_CLIFF' if detector == 'CLIFF_FACES' else 'SCOUTING_AREA' if area else 'CLIMBING_FEATURE'
        signature = f'{POLICY}:{detector}:{kind}:{round(anchor[0], 1)}:{round(anchor[1], 1)}'
        evidence = {'schemaVersion': 1, 'contract': 'rockdev.scanner-detection-evidence.v1', 'policy': POLICY,
            'scope': 'AREA' if area else 'FEATURE', 'detectors': [detector],
            'pathways': ['ENVIRONMENT' if detector in ENVIRONMENT else 'DIRECT'],
            'observation': 'INFERRED_ENVIRONMENT' if inferred else 'OBSERVED_GEOMETRY',
            'evaluation': {'heightFit': height_fit, 'faceWidthMetres': width, 'faceContinuity': continuity,
                'landing': 'MEASURED' if base else 'UNRESOLVED', 'featureConcentration': concentration,
                'geometryConfidence': geometry_confidence, 'access': 'UNKNOWN'},
            'sourceSupport': {'eligiblePoints': len(ids), 'facePoints': len(face_ids), 'vegetationFraction': vegetation,
                'extent': 'INFERRED' if inferred else 'PARTIAL' if partial else 'OBSERVED',
                'height': 'UNKNOWN' if height is None else 'LOWER_BOUND' if partial else 'ESTIMATED'},
            'qualification': {detector: qualification[detector]}}
        review_flags = ['SCANNER_DERIVED', 'ACCESS_UNKNOWN', 'MATERIAL_UNCERTAIN', *flags]
        if not base:
            review_flags.append('BASE_UNRESOLVED')
        if partial:
            review_flags.append('PARTIAL_SURFACE_EXTENT')
        if vegetation > .2:
            review_flags.append('VEGETATION_LIMITED_OBSERVATION')
        if height is not None and height > 10:
            review_flags.append('FEATURE_EXTENDS_ABOVE_BOULDERING_HEIGHT')
        if inferred:
            review_flags.append('INDIVIDUAL_FEATURES_UNRESOLVED')
        candidate = {'stableKey': 'climbing-v1:'+hashlib.sha256(signature.encode()).hexdigest(), 'kind': kind,
            'location': {'type': 'Point', 'coordinates': list(to_geo.transform(*anchor))},
            'footprint': mapping(transform(to_geo.transform, polygon)),
            'base': mapping(transform(to_geo.transform, base['polygon'])) if base else None,
            'sourceFace': mapping(transform(to_geo.transform, source_face)) if source_face is not None else None,
            'metrics': {'heightMetres': height, 'heightUncertaintyMetres': None,
                'faceSlopeDegrees': float(np.median(slopes[face_ids])) if len(face_ids) else None,
                'baseMeanSlopeDegrees': base['mean'] if base else None, 'baseP90SlopeDegrees': base['p90'] if base else None,
                'baseMaxStepMetres': base['step'] if base else None, 'prominenceMetres': prominence, 'areaSquareMetres': float(polygon.area)},
            'pointEvidence': {'surfacePoints': len(ids), 'facePoints': len(face_ids), 'basePoints': len(base['points']) if base else 0,
                **(extra or {})}, 'score': score, 'detectionEvidence': evidence,
            'reasonCodes': [detector, 'NATIVE_POINT_SUPPORT', 'LANDING_NOT_AN_ADMISSION_GATE'], 'reviewFlags': review_flags}
        excerpt_region = polygon.buffer(4).intersection(context)
        results.append((candidate, solid[intersects_xy(excerpt_region, solid['x'], solid['y'])]))
        diagnostics['emitted'+detector] += 1

    face_groups = []
    if enabled & {'STEEP_FACES', 'ROCKFALL_RECEIVING', 'CLIFF_FACES'}:
        face_ids = np.flatnonzero(steep)
        for group in component_indices(xyz[face_ids], radius=1.5):
            ids = face_ids[group]
            if len(ids) < 24:
                continue
            # Bound very extended faces with stable native patches; a visible
            # piece is useful even when the complete cliff is not in this window.
            for px in sorted(set(np.floor(xyz[ids, 0]/32).astype(int))):
                for py in sorted(set(np.floor(xyz[ids, 1]/32).astype(int))):
                    part = ids[(np.floor(xyz[ids, 0]/32) == px) & (np.floor(xyz[ids, 1]/32) == py)]
                    if len(part) < 24:
                        continue
                    span = float(np.quantile(xyz[part, 2], .98)-np.quantile(xyz[part, 2], .02))
                    if span < 1.5:
                        continue
                    polygon, partial = footprint(part)
                    if polygon is None:
                        continue
                    face_groups.append((part, polygon, span, partial or len(part) < len(ids)))
                    # Conservative geometry proposal; no upper bouldering-height cap.
                    width = float(4*np.sqrt(max(np.linalg.eigvalsh(np.cov(xyz[part, :2], rowvar=False))[-1], 0)))
                    if 'CLIFF_FACES' in enabled and span >= 8 and width >= 6:
                        emit('CLIFF_FACES', part, polygon, height=span, partial=partial or len(part) < len(ids),
                             flags=('CLIMBABILITY_UNVERIFIED', 'PROTECTION_UNKNOWN'))
                    if 'STEEP_FACES' in enabled:
                        emit('STEEP_FACES', part, polygon, height=span, partial=partial or len(part) < len(ids))

    if 'HEIGHT_DISCONTINUITIES' in enabled:
        for cell, ids in sorted(cells.items()):
            for delta in ((1, 0), (0, 1)):
                other = (cell[0]+delta[0], cell[1]+delta[1])
                if other not in cells:
                    continue
                jump = abs(ground[cell]-ground[other])
                if jump < 1.5:
                    continue
                joined = np.asarray(ids+cells[other], dtype=int)
                if len(joined) >= 24:
                    emit('HEIGHT_DISCONTINUITIES', joined, height=float(jump), partial=True, flags=('FACE_GEOMETRY_UNRESOLVED',))

    summits = []
    residual_peaks = []
    if enabled & {'ISOLATED_RELIEF', 'WEATHERED_BEDROCK'}:
        for nodes, prominence, summit, _ in prominence_objects(xyz[observed], diagnostics):
            polygon, clipped = supported_polygon(nodes[:, :2], excluded, .5)
            if polygon is None or polygon.area > 1200:
                continue
            polygon = polygon.intersection(context)
            if polygon.geom_type != 'Polygon':
                continue
            ids = np.flatnonzero(intersects_xy(polygon, xyz[:, 0], xyz[:, 1]) & observed)
            if len(ids) < 24:
                continue
            height = float(max(0, prominence-(summit[2]-np.quantile(xyz[ids, 2], .95))))
            if height < 1.5:
                continue
            summits.append((ids, polygon, height))
            if 'ISOLATED_RELIEF' in enabled:
                emit('ISOLATED_RELIEF', ids, polygon, height=height, prominence=float(prominence), partial=clipped)

    if 'COMPLEX_CLUSTERS' in enabled:
        for px in range(math.floor(owner[0]/16), math.ceil(owner[2]/16)):
            for py in range(math.floor(owner[1]/16), math.ceil(owner[3]/16)):
                ids = np.flatnonzero(observed & (xyz[:, 0] >= px*16) & (xyz[:, 0] < (px+1)*16) & (xyz[:, 1] >= py*16) & (xyz[:, 1] < (py+1)*16))
                if len(ids) < 80:
                    continue
                varying = float(1-np.linalg.eigvalsh(normals[ids].T @ normals[ids]/len(ids))[-1])
                relief = float(np.quantile(xyz[ids, 2], .95)-np.quantile(xyz[ids, 2], .05))
                if varying >= .25 and relief >= 2 and float(np.quantile(curvature[ids], .75)) >= .015:
                    emit('COMPLEX_CLUSTERS', ids, area=True, extra={'normalVariation': varying, 'localReliefMetres': relief})

    if 'ROCKFALL_RECEIVING' in enabled:
        for ids, source_face, height, partial in face_groups:
            if height < 8:
                continue
            toe = xyz[ids][xyz[ids, 2] <= np.quantile(xyz[ids, 2], .15)]
            seeds = {(math.floor(p[0]/CELL), math.floor(p[1]/CELL)) for p in toe}
            queue = deque((s, 0) for s in sorted(seeds) if s in ground)
            visited = set(seeds)
            receivers = []
            while queue:
                cell, steps = queue.popleft()
                if steps >= 32:
                    partial = True
                    continue
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)):
                    next_cell = (cell[0]+dx, cell[1]+dy)
                    if next_cell in visited or next_cell not in ground:
                        continue
                    drop = ground[cell]-ground[next_cell]
                    slope = math.degrees(math.atan2(abs(drop), CELL*math.hypot(dx, dy)))
                    if drop < -.5 or slope > 40:
                        continue
                    visited.add(next_cell);queue.append((next_cell, steps+1))
                    local_ids = np.asarray(cells[next_cell], dtype=int)
                    gentle_count = int(gentle[local_ids].sum())
                    if slope <= 25 and ground[next_cell] <= float(np.median(toe[:, 2]))+.5 and gentle_count >= 12 and gentle_count/len(local_ids) >= .3:
                        receivers.append(next_cell)
            if len(receivers) < 3:
                continue
            polygons = [box(c[0]*CELL, c[1]*CELL, (c[0]+1)*CELL, (c[1]+1)*CELL) for c in receivers]
            receiving = unary_union(polygons).intersection(context)
            parts = [receiving] if receiving.geom_type == 'Polygon' else [g for g in getattr(receiving, 'geoms', []) if g.geom_type == 'Polygon']
            for polygon in parts:
                if polygon.area < 18 or polygon.intersection(source_face).area > .8*polygon.area:
                    continue
                receiving_ids = np.asarray(sorted({i for c in receivers for i in cells[c] if gentle[i] and polygon.covers(Point(xyz[i, :2]))}), dtype=int)
                emit('ROCKFALL_RECEIVING', receiving_ids, polygon, area=True, source_face=source_face, inferred=True, partial=partial,
                     extra={'sourceCliffHeightMetres': height, 'connectedReceivingCells': len(receivers)}, flags=('RUNOUT_MODEL_INFERRED', 'DEPOSITION_NOT_FIELD_VERIFIED'))

    if 'WEATHERED_BEDROCK' in enabled:
        # Separate topographic summits remain useful even when adjacent blocks
        # join in the object watershed. Every peak is an original source return.
        nodes = xyz[observed][point_graph(xyz[observed])]
        tree = cKDTree(nodes[:, :2])
        top = radius_extreme(tree, nodes[:, :2], nodes[:, 2], 1.25, True)
        floor = radius_extreme(tree, nodes[:, :2], nodes[:, 2], 4., False)
        for i in sorted(np.flatnonzero((nodes[:, 2] >= top-1e-7) & (nodes[:, 2]-floor >= 2)), key=lambda i: (-nodes[i, 2], nodes[i, 0], nodes[i, 1])):
            local = np.flatnonzero(observed & (np.linalg.norm(xyz[:, :2]-nodes[i, :2], axis=1) <= 2))
            rounded = len(local) >= 24 and 1-np.linalg.eigvalsh(normals[local].T @ normals[local]/len(local))[-1] >= .12
            if rounded and all(np.linalg.norm(nodes[i, :2]-p[:2]) >= 2 for p in residual_peaks):
                residual_peaks.append(nodes[i])
        lithology = configuration.get('weatheringLithologySupported')
        # Lithology supports an interpretation; rounded positive relief is still
        # required. No lithology data means an explicitly uncertain prospect.
        if lithology is not False and len(residual_peaks) >= 3 and summits:
            ids = np.asarray(sorted({int(i) for group, _, _ in summits for i in group}), dtype=int)
            polygon, partial = footprint(ids, 1.)
            emit('WEATHERED_BEDROCK', ids, polygon, area=True, inferred=True, partial=partial,
                 extra={'residualReliefFeatures': len(residual_peaks)}, flags=(() if lithology is True else ('WEATHERING_LITHOLOGY_UNKNOWN',)))

    # Merge complementary direct evidence only when it describes the same
    # supported footprint. Area prospects remain separate from physical objects.
    merged = []
    for candidate, excerpt in sorted(results, key=lambda r: (-r[0]['score'], r[0]['stableKey'])):
        polygon = candidate['footprint']
        geometry = shape(polygon)
        match = next((old for old, _ in merged if old['kind'] == candidate['kind'] == 'CLIMBING_FEATURE'
                      and shape(old['footprint']).intersection(geometry).area >= .65*max(shape(old['footprint']).area, geometry.area)), None)
        if match is None:
            merged.append((candidate, excerpt));continue
        evidence = match['detectionEvidence'];other = candidate['detectionEvidence']
        evidence['detectors'] = sorted(set(evidence['detectors']+other['detectors']))
        evidence['qualification'].update(other['qualification'])
        match['reasonCodes'] = sorted(set(match['reasonCodes']+candidate['reasonCodes']))
    return merged
