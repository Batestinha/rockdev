import importlib.util
import unittest
from collections import Counter
from pathlib import Path
import numpy as np
from shapely.geometry import shape, box
from climbing_feature_detection import detect_candidates, algorithm_sha256, POLICY

spec = importlib.util.spec_from_file_location('native_points', Path(__file__).resolve().parents[1]/'discover-point-cloud.py')
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


class Geographic:
    @staticmethod
    def transform(x, y, z=None):
        return np.asarray(x)/100000-9, np.asarray(y)/100000+39


def points(xyz):
    result = np.zeros(len(xyz), dtype=native.POINT)
    for index, axis in enumerate(('x', 'y', 'z')):
        result[axis] = np.asarray(xyz)[:, index]
    result['classification'] = 2
    result['return_number'] = 1
    result['returns'] = 1
    return result


def grid(w=-12, e=12, s=-12, n=12, spacing=.4, height=lambda x, y: 0.):
    return np.asarray([(x, y, height(x, y)) for x in np.arange(w, e, spacing) for y in np.arange(s, n, spacing)])


def detect(source, detectors, excluded=None):
    selection = {'policy': POLICY, 'algorithmSha256': algorithm_sha256(), 'shadow': True,
                 'qualification': {d: '0'*64 for d in detectors}}
    return detect_candidates(points(source), [-16, -16, 16, 16], {}, excluded, Geographic(),
                             native.neighbourhood_features, native.robust_base, native.component_indices, Counter(), selection)


class ClimbingFeatures(unittest.TestCase):
    def test_cliff_is_a_separate_qualified_class_without_landing_gate(self):
        wall = np.asarray([(0., y, z) for y in np.arange(-8, 8, .3) for z in np.arange(0, 30, .3)])
        result = detect(wall, ['CLIFF_FACES'])
        self.assertTrue(result)
        for c, _ in result:
            self.assertEqual(c['kind'], 'POTENTIAL_CLIFF')
            self.assertEqual(c['detectionEvidence']['detectors'], ['CLIFF_FACES'])
            self.assertEqual(set(c['detectionEvidence']['qualification']), {'CLIFF_FACES'})
            self.assertIn('CLIMBABILITY_UNVERIFIED', c['reviewFlags'])
            self.assertGreater(c['metrics']['heightMetres'], 20)

    def test_boulder_face_is_not_a_cliff_proposal(self):
        wall = np.asarray([(0., y, z) for y in np.arange(-8, 8, .3) for z in np.arange(0, 5, .3)])
        self.assertEqual(detect(np.vstack([grid(), wall]), ['CLIFF_FACES']), [])
        self.assertEqual(detect(grid(), ['CLIFF_FACES']), [])

    def test_prominence_survives_missing_vertical_wall_returns(self):
        ground = grid()
        # Airborne cap samples with no visible vertical wall.
        cap = grid(-2, 2, -2, 2, .25, lambda x, y: 3.)
        ground = ground[(abs(ground[:, 0]) >= 2.2) | (abs(ground[:, 1]) >= 2.2)]
        result = detect(np.vstack([ground, cap]), ['ISOLATED_RELIEF'])
        self.assertTrue(result)
        self.assertTrue(all(c['kind'] == 'CLIMBING_FEATURE' for c, _ in result))
        self.assertTrue(any(c['pointEvidence']['facePoints'] < 12 for c, _ in result))
        self.assertTrue(all(c['detectionEvidence']['evaluation']['geometryConfidence'] < 1 for c, _ in result))

    def test_faces_in_the_old_ten_to_twenty_metre_gap_are_retained(self):
        wall = np.asarray([(0., y, z) for y in np.arange(-8, 8, .3) for z in np.arange(0, 15, .3)])
        result = detect(np.vstack([grid(), wall]), ['STEEP_FACES'])
        self.assertTrue(any(10 < c['metrics']['heightMetres'] < 20 for c, _ in result))
        self.assertTrue(all(c['kind'] == 'CLIMBING_FEATURE' for c, _ in result))

    def test_height_discontinuities_do_not_require_isolated_objects(self):
        result = detect(grid(height=lambda x, y: 0 if x < 0 else 5), ['HEIGHT_DISCONTINUITIES'])
        self.assertTrue(result)
        self.assertTrue(all(c['detectionEvidence']['detectors'] == ['HEIGHT_DISCONTINUITIES'] for c, _ in result))

    def test_receiving_terrain_is_distinct_from_its_source_face(self):
        wall = np.asarray([(0., y, z) for y in np.arange(-8, 8, .3) for z in np.arange(0, 15, .3)])
        result = detect(np.vstack([grid(0, 20, -8, 8), wall]), ['ROCKFALL_RECEIVING'])
        self.assertTrue(result)
        for c, _ in result:
            self.assertEqual(c['kind'], 'SCOUTING_AREA')
            self.assertIsNone(c['metrics']['heightMetres'])
            self.assertIsNotNone(c['sourceFace'])
            self.assertNotEqual(c['footprint'], c['sourceFace'])
            self.assertEqual(c['detectionEvidence']['observation'], 'INFERRED_ENVIRONMENT')

    def test_an_upslope_barrier_does_not_become_a_receiving_area(self):
        wall = np.asarray([(0., y, z) for y in np.arange(-8, 8, .3) for z in np.arange(0, 15, .3)])
        result = detect(np.vstack([grid(0, 20, -8, 8, height=lambda x, y: 2*x), wall]), ['ROCKFALL_RECEIVING'])
        self.assertFalse(result)

    def test_sparse_or_vegetation_only_support_stays_unknown(self):
        cloud = points(grid());cloud['classification'] = 5
        selection = {'policy': POLICY, 'algorithmSha256': algorithm_sha256(), 'qualification': {'STEEP_FACES': '0'*64}}
        result = detect_candidates(cloud, [-16, -16, 16, 16], {}, None, Geographic(), native.neighbourhood_features,
                                   native.robust_base, native.component_indices, Counter(), selection)
        self.assertEqual(result, [])

    def test_flat_ground_is_not_weathered_bedrock_evidence(self):
        self.assertEqual(detect(grid(), ['WEATHERED_BEDROCK']), [])

    def test_flat_crest_is_not_a_field_of_rounded_residual_summits(self):
        self.assertEqual(detect(grid(height=lambda x,y: 4. if x>0 else 0.), ['WEATHERED_BEDROCK']), [])

    def test_dense_block_geometry_and_weathered_prospects_are_complementary(self):
        centres = [(x, y) for x in (2, 6, 10, 14) for y in (2, 6, 10, 14)]
        def height(x, y):
            caps = [2+np.sqrt(max(0, 4-(x-cx)**2-(y-cy)**2)) for cx, cy in centres if (x-cx)**2+(y-cy)**2 < 4]
            return max(caps) if caps else 0.
        cloud = grid(0, 16, 0, 16, .3, height)
        result = detect(cloud, ['COMPLEX_CLUSTERS', 'WEATHERED_BEDROCK'])
        found = {d for c, _ in result for d in c['detectionEvidence']['detectors']}
        self.assertIn('COMPLEX_CLUSTERS', found)
        self.assertIn('WEATHERED_BEDROCK', found)
        weathered = [c for c, _ in result if 'WEATHERED_BEDROCK' in c['detectionEvidence']['detectors']]
        self.assertTrue(all('WEATHERING_LITHOLOGY_UNKNOWN' in c['reviewFlags'] for c in weathered))
        self.assertTrue(all(c['kind'] == 'SCOUTING_AREA' for c, _ in result))

    def test_a_different_implementation_cannot_reuse_qualification(self):
        with self.assertRaisesRegex(ValueError, 'ALGORITHM_MISMATCH'):
            detect_candidates(points(grid()), [-16, -16, 16, 16], {}, None, Geographic(), native.neighbourhood_features,
                              native.robust_base, native.component_indices, Counter(), {'policy': POLICY,
                              'algorithmSha256': 'a'*64, 'qualification': {'STEEP_FACES': '0'*64}})


if __name__ == '__main__':
    unittest.main()
