"""Independent native-point proposals; base suitability is never an admission gate.

The prominence graph stores source point coordinates, not sampled elevations or
raster cells. Radius thinning is used only to bound proposal generation. All
surface, material and height checks use the original points. Fixed geographic
face patches allow long cliffs to cross processing windows without disappearing.
"""
import hashlib
import heapq
import math
import numpy as np
from scipy.spatial import cKDTree
from shapely import intersects_xy
from shapely.geometry import MultiPoint, Point, box, mapping
from shapely.ops import transform

POLICY = 'point-prominence-faces-v2'
STATUS = 'topomare.rockdev.point-measurement-status.v2'
PROPOSAL_SPACING = .65
FACE_PATCH = 32


def point_graph(coordinates):
    """Select actual source returns with deterministic metric separation.

    Top-down ordering preserves visible rock caps where airborne returns share
    XY positions. It does not interpolate missing returns or change their Z.
    """
    tree = cKDTree(coordinates[:, :2])
    occupied = np.zeros(len(coordinates), dtype=bool)
    selected = []
    for index in np.lexsort((coordinates[:, 1], coordinates[:, 0], -coordinates[:, 2])):
        if occupied[index]:
            continue
        selected.append(index)
        occupied[tree.query_ball_point(coordinates[index, :2], PROPOSAL_SPACING)] = True
    if len(selected) > 60_000:
        raise ValueError('POINT_DENSITY_BOUND: native proposal graph exceeds its budget')
    return np.asarray(selected, dtype=np.int64)


def radius_extreme(tree, xy, values, radius, maximum):
    """Exact radius morphology in bounded batches; never truncate neighbours."""
    result = np.empty(len(xy))
    reduce = np.max if maximum else np.min
    for start in range(0, len(xy), 256):
        groups = tree.query_ball_point(xy[start:start+256], radius, workers=1)
        for offset, neighbours in enumerate(groups):
            result[start+offset] = reduce(values[neighbours])
    return result


def prominence_objects(coordinates, diagnostics):
    ids = point_graph(coordinates)
    nodes = coordinates[ids]
    tree = cKDTree(nodes[:, :2])
    prominence = np.zeros(len(nodes))
    for radius in (2., 4., 8.):
        floor = radius_extreme(tree, nodes[:, :2], nodes[:, 2], radius, False)
        opened = radius_extreme(tree, nodes[:, :2], floor, radius, True)
        np.maximum(prominence, nodes[:, 2]-opened, out=prominence)
    # Residual peaks along a monotone cliff are not boulders. Require an actual
    # topographic summit independently of the background removal.
    top = radius_extreme(tree, nodes[:, :2], nodes[:, 2], 1.25, True)
    peaks = np.flatnonzero((prominence >= 2) & (nodes[:, 2] >= top-1e-7))
    diagnostics['proposalNodes'] += len(nodes)
    diagnostics['prominentSummits'] += len(peaks)
    if len(peaks) > 4000:
        raise ValueError('CANDIDATE_BOUND: native summit graph exceeds its budget')
    neighbours = tree.query_ball_point(nodes[:, :2], 1.6, workers=1)
    labels = np.full(len(nodes), -1, dtype=np.int32)
    queue, seeds = [], []
    # Collapse nearly level summit samples to one marker without merging
    # adjacent objects across an observed saddle.
    for index in sorted(peaks, key=lambda i: (-nodes[i, 2], nodes[i, 0], nodes[i, 1])):
        if any(labels[j] >= 0 and abs(nodes[index, 2]-nodes[j, 2]) < .75 for j in neighbours[index]):
            continue
        label = len(seeds)
        seeds.append(index)
        labels[index] = label
        heapq.heappush(queue, (-nodes[index, 2], int(index), label))
    parent = list(range(len(seeds)))
    def root(label):
        while parent[label] != label:
            parent[label] = parent[parent[label]]
            label = parent[label]
        return label
    while queue:
        _, index, label = heapq.heappop(queue)
        for other in neighbours[index]:
            if prominence[other] < .5:
                continue
            if labels[other] < 0:
                labels[other] = label
                heapq.heappush(queue, (-nodes[other, 2], other, label))
            elif labels[other] != label:
                a, b = root(label), root(int(labels[other]))
                if a != b:
                    saddle = min(nodes[index, 2], nodes[other, 2])
                    if min(nodes[seeds[a], 2], nodes[seeds[b], 2])-saddle < .75:
                        high, low = sorted([a, b], key=lambda k: (-nodes[seeds[k], 2], k))
                        parent[low] = high
    grouped = {}
    for index in np.flatnonzero(labels >= 0):
        grouped.setdefault(root(int(labels[index])), []).append(index)
    for label, indices in grouped.items():
        if len(indices) >= 3:
            yield nodes[indices], float(np.max(prominence[indices])), nodes[seeds[label]], len(indices)


def supported_polygon(xy, excluded, padding=.35):
    footprint = MultiPoint(xy).convex_hull.buffer(padding)
    clipped = excluded is not None and footprint.intersects(excluded)
    if clipped:
        footprint = footprint.difference(excluded)
    if footprint.geom_type != 'Polygon':
        parts = [g for g in getattr(footprint, 'geoms', []) if g.geom_type == 'Polygon' and g.area >= 1]
        if not parts:
            return None, clipped
        footprint = max(parts, key=lambda g: g.area)
    return (footprint if not footprint.is_empty and footprint.area >= 1 else None), clipped


def owned(anchor, owner):
    return owner[0] <= anchor[0] < owner[2] and owner[1] <= anchor[1] < owner[3]


def base_measurement(coordinates, footprint, robust_base, neighbourhood_features):
    """Optional measured support. Failure is unknown, never evidence of absence."""
    ring = footprint.buffer(4).difference(footprint.buffer(.3))
    ring_points = coordinates[intersects_xy(ring, coordinates[:, 0], coordinates[:, 1])]
    fit = robust_base(ring_points)
    if fit is None:
        return None
    origin, plane, slope, residual, points = fit
    polygon = MultiPoint(points[:, :2]).convex_hull
    if polygon.geom_type != 'Polygon' or polygon.area < 1:
        return None
    _, normals, _, _, _, support = neighbourhood_features(points)
    good = support >= 10
    slopes = np.degrees(np.arccos(np.clip(abs(normals[good, 2]), 0, 1)))
    if not len(slopes):
        return None
    distances, adjacent = cKDTree(points[:, :2]).query(points[:, :2], k=min(4, len(points)), distance_upper_bound=.75)
    valid = np.isfinite(distances) & (adjacent < len(points))
    dz = abs(points[np.minimum(adjacent, len(points)-1), 2]-points[:, 2, None])
    return {'polygon': polygon, 'points': points, 'origin': origin, 'plane': plane, 'residual': residual,
            'mean': float(slopes.mean()), 'p90': float(np.quantile(slopes, .9)),
            'step': float(dz[valid].max()) if valid.any() else None}


def detect_candidates(points, owner, configuration, excluded, to_geo, neighbourhood_features,
                      robust_base, component_indices, diagnostics):
    eligible = np.isin(points['classification'], [1, 2])
    if excluded is not None:
        eligible &= ~intersects_xy(excluded, points['x'], points['y'])
    solid = points[eligible]
    diagnostics['contextInputPoints'] += len(points)
    diagnostics['contextEligiblePoints'] += len(solid)
    if len(solid) < 40:
        diagnostics['insufficientPointSupport'] += 1
        return []
    coordinates = np.column_stack([solid[axis] for axis in ('x', 'y', 'z')])
    _, normals, planarity, scattering, curvature, support = neighbourhood_features(coordinates)
    slopes = np.degrees(np.arccos(np.clip(abs(normals[:, 2]), 0, 1)))
    observed = support >= 10
    faces = observed & (slopes >= 45) & (scattering <= .25)
    diagnostics['supportedSurfacePoints'] += int(observed.sum())
    diagnostics['steepSurfacePoints'] += int(faces.sum())
    results, boulder_footprints = [], []

    def emit(kind, footprint, ids, height, prominence, anchor, partial, attachment, lower_bound=False):
        if not owned(anchor, owner):
            diagnostics['ownedByNeighbour'] += 1
            return
        surface = coordinates[ids]
        face_ids = ids[faces[ids]]
        if len(face_ids) < 12:
            diagnostics['insufficientSteepSupport'] += 1
            return
        local = points[intersects_xy(footprint, points['x'], points['y'])]
        competing = float(np.isin(local['classification'], [3, 4, 5, 6, 9, 26]).mean()) if len(local) else 0
        building = float((local['classification'] == 6).mean()) if len(local) else 0
        water = float((local['classification'] == 9).mean()) if len(local) else 0
        multiple = float((local['returns'] > 1).mean()) if len(local) else 0
        if building > .5 or water > .5 or competing > .85 and multiple > .6:
            diagnostics['competingMaterialDominates'] += 1
            return
        eigenvalues = np.linalg.eigvalsh(np.cov(surface[:, :2], rowvar=False))
        elongation = math.sqrt(float(max(eigenvalues[-1], 1e-8)/max(eigenvalues[0], 1e-8)))
        cap = surface[surface[:, 2] >= np.quantile(surface[:, 2], .8)]
        cap_values = np.linalg.eigvalsh(np.cov(cap, rowvar=False)) if len(cap) >= 8 else np.ones(3)
        cap_planarity = float(cap_values[0]/max(cap_values.sum(), 1e-8))
        rectangle = footprint.minimum_rotated_rectangle
        rectangularity = footprint.area/max(rectangle.area, 1e-8)
        # Structural evidence requires agreement of several measurements. A
        # single flat cap or flat rock face is not sufficient to reject a rock.
        if kind == 'BOULDER' and cap_planarity < .0003 and rectangularity > .88 and float(np.median(planarity[face_ids])) > .9:
            diagnostics['planarRectangularStructure'] += 1
            return
        base = base_measurement(coordinates, footprint, robust_base, neighbourhood_features)
        if base is not None:
            base_normal = np.array([-base['plane'][0],-base['plane'][1],1.])
            base_normal /= np.linalg.norm(base_normal)
            # A continuation of the same face beside a fixed cliff patch is
            # not its base. This changes the measurement status, never presence.
            if float(np.median(abs(normals[face_ids] @ base_normal))) > .96:
                base = None
        if base is not None and excluded is not None and base['polygon'].intersects(excluded):
            base = None
        status = {'contract': STATUS, 'height': 'LOWER_BOUND' if lower_bound else 'ESTIMATED',
                  'base': 'UNRESOLVED' if base is None else 'MEASURED',
                  'extent': 'PARTIAL' if partial else 'RESOLVED', 'attachment': attachment,
                  'material': 'UNCERTAIN' if competing > .2 or multiple > .4 else 'ROCK_SUPPORTED'}
        flags = ['POINT_CLOUD_PROVISIONAL']
        if base is None:
            flags.append('BASE_UNRESOLVED')
        elif base['mean'] > 10 or base['p90'] > 15 or (base['step'] or 0) > .5:
            flags.append('UNEVEN_OR_SLOPED_BASE')
        if partial:
            flags.append('PARTIAL_SURFACE_EXTENT')
        if status['material'] == 'UNCERTAIN':
            flags.append('MATERIAL_UNCERTAIN')
        if kind == 'CLIFF_TO_APRON':
            flags.append('APRON_UNRESOLVED' if base is None else 'APRON_NOT_FIELD_VERIFIED')
        if lower_bound:
            flags.append('HEIGHT_LOWER_BOUND')
        geo = transform(to_geo.transform, footprint.simplify(.1, preserve_topology=True))
        if not footprint.covers(Point(anchor)):
            anchor = np.array(footprint.representative_point().coords[0])
        if not owned(anchor, owner):
            diagnostics['ownedByNeighbour'] += 1
            return
        key = hashlib.sha256(f'{POLICY}:{kind}:{round(anchor[0], 2)}:{round(anchor[1], 2)}'.encode()).hexdigest()
        score = float(np.clip(.40+.18*min(prominence/5, 1)+.18*min(len(face_ids)/150, 1)+.14*(1-competing)-.08*partial-.08*(multiple > .4), 0, 1))
        toe = surface[surface[:, 2] <= np.quantile(surface[:, 2], .2)]
        candidate = {'stableKey': 'point-cloud-v2:'+key, 'kind': kind,
            'location': {'type': 'Point', 'coordinates': list(to_geo.transform(*anchor))}, 'footprint': mapping(geo),
            'base': mapping(transform(to_geo.transform, base['polygon'])) if base is not None else None,
            'sourceFace': mapping(geo) if kind == 'CLIFF_TO_APRON' else None,
            'measurementStatus': status,
            'metrics': {'heightMetres': height, 'heightUncertaintyMetres': max(.25,base['residual']) if base is not None else None,
                'faceSlopeDegrees': float(np.median(slopes[face_ids])),
                'baseMeanSlopeDegrees': base['mean'] if base else None,
                'baseP90SlopeDegrees': base['p90'] if base else None,
                'baseMaxStepMetres': base['step'] if base else None,
                'prominenceMetres': prominence, 'areaSquareMetres': float(footprint.area)},
            'pointEvidence': {'surfacePoints': len(ids), 'facePoints': len(face_ids), 'capPoints': len(cap), 'toePoints': len(toe),
                'basePoints': len(base['points']) if base else 0, 'elongation': elongation,
                'medianPlanarity': float(np.median(planarity[face_ids])), 'medianScattering': float(np.median(scattering[face_ids])),
                'medianCurvature': float(np.median(curvature[face_ids])), 'competingClassFraction': competing,
                'multipleReturnFraction': multiple, 'capPlanarityRatio': cap_planarity, 'rectangularity': rectangularity},
            'score': score, 'reasonCodes': ['NATIVE_POINT_SUPPORT', 'POINT_MULTISCALE_PROMINENCE' if kind == 'BOULDER' else 'OBSERVED_CONNECTED_FACE', 'BASE_NOT_AN_ELIGIBILITY_RULE'],
            'reviewFlags': flags}
        excerpt_region = footprint.buffer(4)
        results.append((candidate, solid[intersects_xy(excerpt_region, solid['x'], solid['y'])]))
        diagnostics['emitted'+kind] += 1
        if kind == 'BOULDER':
            boulder_footprints.append(footprint)

    # A local summit and its descending support define a boulder independently
    # of whether airborne LiDAR can see its vertical walls and landing surface.
    for nodes, prominence, summit, node_count in prominence_objects(coordinates[observed], diagnostics):
        if not owned(summit[:2], owner):
            diagnostics['ownedByNeighbour'] += 1
            continue
        footprint, clipped = supported_polygon(nodes[:, :2], excluded, .65)
        if footprint is None:
            diagnostics['maskedOrDegenerateObject'] += 1
            continue
        fw, fs, fe, fn = footprint.bounds
        if footprint.area > 625 or max(fe-fw,fn-fs) > 40:
            diagnostics['objectExtentTooLarge'] += 1
            continue
        ids = np.flatnonzero(intersects_xy(footprint, coordinates[:, 0], coordinates[:, 1]) & observed)
        if len(ids) < 40:
            diagnostics['insufficientObjectSupport'] += 1
            continue
        # The morphological opening supplies local topographic relief. A
        # percentile removes isolated summit noise; no flat-ground fit is used.
        height = float(prominence-(summit[2]-np.quantile(coordinates[ids, 2], .95)))
        if not 2 <= height <= 10:
            diagnostics['boulderOutsideHeightRange'] += 1
            continue
        eigenvalues = np.linalg.eigvalsh(np.cov(nodes[:, :2], rowvar=False))
        elongation = math.sqrt(float(max(eigenvalues[-1],1e-8)/max(eigenvalues[0],1e-8)))
        if elongation > 5:
            diagnostics['elongatedSummit'] += 1
            continue
        partial = clipped or fw < owner[0]-31 or fs < owner[1]-31 or fe > owner[2]+31 or fn > owner[3]+31
        emit('BOULDER', footprint, ids, height, prominence, summit[:2], partial, 'UNKNOWN')

    # Independent face proposals: extended cliffs are partitioned on a fixed
    # native grid, not rejected when they reach a processing-window boundary.
    # The observed span is a lower bound; the full cliff may extend farther.
    face_indices = np.flatnonzero(faces)
    for component in component_indices(coordinates[faces], radius=1.25):
        all_ids = face_indices[component]
        if len(all_ids) < 30:
            continue
        face_xyz = coordinates[all_ids]
        diagnostics['connectedFaces'] += 1
        for x in range(math.floor(owner[0]/FACE_PATCH), math.ceil(owner[2]/FACE_PATCH)):
            for y in range(math.floor(owner[1]/FACE_PATCH), math.ceil(owner[3]/FACE_PATCH)):
                patch = [x*FACE_PATCH,y*FACE_PATCH,(x+1)*FACE_PATCH,(y+1)*FACE_PATCH]
                keep = (face_xyz[:,0]>=patch[0]) & (face_xyz[:,0]<patch[2]) & (face_xyz[:,1]>=patch[1]) & (face_xyz[:,1]<patch[3])
                ids = all_ids[keep]
                if len(ids) < 30:
                    continue
                selected = coordinates[ids]
                height = float(np.quantile(selected[:,2],.98)-np.quantile(selected[:,2],.02))
                if height > 20:
                    kind = 'CLIFF_TO_APRON'
                elif 2 <= height <= 10:
                    values = np.linalg.eigvalsh(np.cov(selected[:,:2],rowvar=False))
                    if math.sqrt(float(max(values[-1],1e-8)/max(values[0],1e-8))) < 2.8:
                        continue
                    kind = 'LOW_CLIFF'
                else:
                    diagnostics['faceOutsideHeightRange'] += 1
                    continue
                footprint, clipped = supported_polygon(selected[:,:2], excluded)
                if footprint is None:
                    diagnostics['maskedOrDegenerateFace'] += 1
                    continue
                footprint = footprint.intersection(box(*patch))
                if footprint.geom_type != 'Polygon' or footprint.area < 1:
                    continue
                if kind == 'LOW_CLIFF' and any(footprint.intersection(b).area > .35*footprint.area for b in boulder_footprints):
                    diagnostics['faceAlreadyExplainedByBoulder'] += 1
                    continue
                anchor = np.array(footprint.representative_point().coords[0])
                emit(kind, footprint, ids, height, height, anchor, clipped or len(ids)<len(all_ids), 'ATTACHED', lower_bound=True)
    return results
