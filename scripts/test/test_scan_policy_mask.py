import sys
from pathlib import Path
import unittest
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from discovery_policy_mask import terrain_features,supported_box,statistics

class ScanPolicyMaskTests(unittest.TestCase):
    def test_excluded_strip_cannot_create_a_cliff_or_borrow_adjacent_heights(self):
        valid=np.ones((80,80),dtype=bool);valid[:,35:45]=False
        elevation=np.zeros((80,80),dtype=np.float32);elevation[:,45:]=100
        elevation[~valid]=np.nan
        channels=terrain_features(elevation,valid,.5)
        self.assertTrue(np.isfinite(channels).all())
        self.assertLess(float(np.max(np.abs(channels[:,valid]))),0.0001)
        self.assertEqual(float(np.max(np.abs(channels[:,~valid]))),0)
        self.assertFalse(supported_box(valid,[30,30,50,50]))
        self.assertTrue(supported_box(valid,[10,10,20,20]))
        self.assertFalse(supported_box(valid,[-5,10,20,20]))
        self.assertFalse(supported_box(valid,[10,10,90,20]))
        self.assertFalse(supported_box(valid,[float('nan'),10,20,20]))

    def test_small_unmasked_remainder_retains_its_real_relief(self):
        valid=np.zeros((80,80),dtype=bool);valid[30:50,30:50]=True
        y,x=np.mgrid[:80,:80];values=(3*np.exp(-((x-40)**2+(y-40)**2)/6)).astype(np.float32)
        channels=terrain_features(np.where(valid,values,np.nan),valid,.5)
        self.assertLess(float(valid.mean()),.5)
        self.assertGreater(float(channels[0,40,40]),.3)
        self.assertGreater(float(channels[1,39,40]),.1)

    def test_source_validity_and_policy_exclusions_remain_distinct(self):
        self.assertEqual(statistics({'policy_mask_sha256':'a'*64,'source_valid_core_pixels':'100','policy_excluded_core_pixels':'80','eligible_valid_core_pixels':'30'}),
            {'policyMaskSha256':'a'*64,'sourceValidCorePixels':100,'policyExcludedCorePixels':80,'eligibleValidCorePixels':30})

if __name__=='__main__':unittest.main()
