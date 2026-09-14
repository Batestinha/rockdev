import argparse
import copy
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest

try:
    import numpy as np
    import rasterio
    from rasterio.warp import transform_geom
except ImportError:
    np = None

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("national_cliff_generator",ROOT/"scripts/generate-cliff-toe-candidates.py")
GEN=importlib.util.module_from_spec(spec)
sys.modules[spec.name]=GEN
spec.loader.exec_module(GEN)


@unittest.skipIf(np is None, 'native geospatial dependencies are required')
class NationalGridTest(unittest.TestCase):
    def test_real_rasters_match_across_adjacent_windows_and_native_island_crs(self):
        # Same physical cliff across two independently prepared windows. There
        # must be actual retained proposals; empty outputs cannot pass this test.
        configuration={"algorithm":"CLIFF_TOE_APRON_V1","analysisResolutionMetres":2,
          "minimumCandidateSeparationMetres":12,"maximumCandidates":5000,
          "sourceFace":{"minimumSlopeDegrees":33,"minimumAbsoluteCurvaturePerMetre":0.4,
            "minimumConnectedAreaSquareMetres":16,"seedSpacingMetres":16,"slopeSaturationDegrees":60,"curvatureSaturationPerMetre":2},
          "descent":{"minimumTraceMetres":8,"maximumTraceMetres":180,"minimumVerticalDropMetres":4,"corridorHalfWidthMetres":8,"dropSaturationMetres":30},
          "landing":{"maximumMeanSlopeDegrees":18,"minimumRoughnessMetres":0.3,"minimumLocalReliefMetres":0.7,
            "patchRadiusMetres":8,"minimumQualifyingFraction":0.5,"slopeSaturationDegrees":0,"roughnessSaturationMetres":1.5,"reliefSaturationMetres":2},
          "access":{"fullScoreThroughMetres":25,"zeroScoreAtMetres":1000,"hardMaximumMetres":None},
          "weights":{"sourceSlope":10,"sourceCurvature":10,"verticalDrop":15,"landingGentleness":15,"landingRoughness":20,"landingRelief":20,"access":10},
          "acceptanceScore":0.35,"reasonThresholds":{"strongSourceFace":0.7,"strongLanding":0.7,"accessible":0.5}}
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            access=root/"access.json";access.write_text('{"type":"FeatureCollection","features":[]}')
            for crs in (3763,5014,5015,5016):
                polygon={"type":"Polygon","coordinates":[[[-1000,-1000],[1000,-1000],[1000,1000],[-1000,1000],[-1000,-1000]]]}
                aoi=root/"aoi.json";aoi.write_text(json.dumps(transform_geom(f"EPSG:{crs}","EPSG:4326",polygon)))
                def scan(name,bounds,core):
                    w,s,e,n=bounds
                    x=np.arange(w+1,e,2)[None,:];y=np.arange(n-1,s,-2)[:,None]
                    cliff=np.clip(-(x+4)*2,0,40)
                    rough=np.where(x>=-4,0.85*np.sin(x*1.1)*np.cos(y*0.6),0)
                    elevation=(150+cliff-0.01*x+rough+np.zeros_like(y)).astype(np.float32)
                    path=root/(name+".tif")
                    with rasterio.open(path,"w",driver="GTiff",width=elevation.shape[1],height=elevation.shape[0],count=1,
                        dtype="float32",crs=f"EPSG:{crs}",transform=rasterio.transform.from_origin(w,n,2,2),nodata=-9999) as out:out.write(elevation,1)
                    args=argparse.Namespace(analysis=str(path),aoi=str(aoi),access=str(access),output=str(root/"out.json"),national_core=core)
                    return GEN.build_runtime_candidates(args,copy.deepcopy(configuration))["proposals"]
                whole=scan("whole",[-768,-768,768,768],[-128,-128,128,128])
                west=scan("west",[-768,-640,640,640],[-128,-128,0,128])
                east=scan("east",[-640,-640,768,640],[0,-128,128,128])
                self.assertGreater(len(whole),0)
                by_key=lambda rows:{p["stableGridKey"]:p for p in rows}
                self.assertEqual(by_key(whole),by_key(west+east))
                self.assertEqual(len(west)+len(east),len(whole))

    def test_local_suppression_has_no_distant_dependency_chain(self):
        from types import SimpleNamespace
        def proposal(column,score):return SimpleNamespace(row=0,column=column,weighted_score=score,component_id="face",seed=(0,column))
        a,b,c=[proposal(i,s) for i,s in ((0,0.9),(5,0.8),(10,0.7))]
        # C loses to B even though A suppresses B. Removing distant A cannot
        # change C: this is the property greedy suppression does not provide.
        self.assertNotIn(c,GEN.bounded_local_nms([a,b,c],12,2))
        self.assertNotIn(c,GEN.bounded_local_nms([b,c],12,2))


if __name__=="__main__":unittest.main()
