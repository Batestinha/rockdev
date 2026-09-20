"""Focused learning guarantees; run in the pinned CPU discovery environment."""
import copy
import importlib.util
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch,Mock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
try:
    import discovery_ml as ml
    import numpy as np
    import rasterio
    import torch
except ModuleNotFoundError:
    ml=None


@unittest.skipIf(ml is None,"requires the pinned discovery ML environment")
class DiscoveryLearningTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory(prefix="rockdev-discovery-learning-")
        self.root=Path(self.temporary.name)
        self.source_sha="a"*64
        rows,cols=np.mgrid[:128,:128]
        self.elevation=(4*np.exp(-((rows-40)**2+(cols-40)**2)/18)).astype(np.float32)
        self.transform=rasterio.transform.from_origin(-90000,-140000,.5,.5)
        path=self.root/"terrain.tif"
        with rasterio.open(path,"w",driver="GTiff",height=128,width=128,count=1,dtype="float32",crs="EPSG:3763",transform=self.transform,nodata=-9999) as source:
            source.write(self.elevation,1)
            source.update_tags(source_manifest_sha256=self.source_sha)
        self.raster=ml.retain_artifact(self.root,path,"image/tiff")

    def tearDown(self):
        self.temporary.cleanup()

    def scene(self,identity="one",partition="TRAIN",fully_reviewed=True,presence=True):
        annotation={"observationId":str(uuid.uuid5(uuid.NAMESPACE_URL,"observation:"+identity)),"objectId":str(uuid.uuid5(uuid.NAMESPACE_URL,"object:"+identity)),
            "revision":0,"kind":"BOULDER","presence":presence,"box":[34.,34.,46.,46.]}
        evidence={"fullyReviewed":fully_reviewed,"reviewedRegions":[],"annotations":[annotation]}
        return {"sceneId":identity,"areaId":"area:"+identity,"spatialGroup":"group:"+identity,"partition":partition,"modality":"LIDAR",
            "sourceId":"fixture","sourceSha256":self.source_sha,"annotationSha256":ml.digest(evidence),"raster":self.raster,
            "window":{"column":0,"row":0,"width":64,"height":64},**evidence}

    def snapshot(self,scenes):
        return {"schemaVersion":1,"contract":"topomare.rockdev.discovery-training-snapshot.v1","snapshotId":str(uuid.uuid4()),
            "cutoffAt":"2026-09-14T18:26:00.000Z","modality":"LIDAR","candidateKinds":["BOULDER"],"scenes":scenes}

    def test_unknown_terrain_pixels_are_not_negatives(self):
        scene=self.scene(fully_reviewed=False)
        target,known,_extents,_mask=ml.terrain_targets(scene,np.ones((64,64),dtype=bool),64,64)
        self.assertEqual(int(known.sum()),12*12)
        self.assertEqual(float(known[0,0,0]),0)
        self.assertEqual(float(known[1].sum()),0)
        self.assertEqual(float(target[0,40,40]),1)
        invalid=np.ones((64,64),dtype=bool);invalid[40,40]=False
        _target,known,_extents,mask=ml.terrain_targets(scene,invalid,64,64)
        self.assertFalse(bool(mask.any()))

    def test_visual_scene_requires_complete_review(self):
        with self.assertRaisesRegex(ValueError,"every visible target"):
            ml.visual_target(self.scene(fully_reviewed=False))
        scene=self.scene();scene["annotations"]=[]
        self.assertEqual(tuple(ml.visual_target(scene)["boxes"].shape),(0,4))

    def test_point_feedback_has_no_invented_extent_or_background(self):
        scene=self.scene(fully_reviewed=False)
        scene['annotations'][0].update(geometry='POINT',origin='PLACE_FEEDBACK',box=[39.5,39.5,40.5,40.5])
        target,known,_extents,mask=ml.terrain_targets(scene,np.ones((64,64),dtype=bool),32,32)
        self.assertEqual(float(known.sum()),1)
        self.assertEqual(float(target[0,20,20]),1)
        self.assertFalse(bool(mask.any()))
        scene['annotations'][0]['presence']=False
        target,known,_extents,mask=ml.terrain_targets(scene,np.ones((64,64),dtype=bool),32,32)
        self.assertEqual(float(known.sum()),1)
        self.assertEqual(float(target.sum()),0)
        self.assertFalse(bool(mask.any()))

    def test_partial_visual_absence_rejects_only_the_named_class(self):
        logits=torch.tensor([[0.,1.,2.]],requires_grad=True)
        loss=ml.partial_visual_classification(logits,torch.tensor([1]),torch.tensor([False]))
        expected=-torch.log(1-logits.softmax(-1)[0,1])
        self.assertAlmostEqual(float(loss.detach()),float(expected.detach()),places=6)
        loss.backward()
        self.assertGreater(float(logits.grad[0,1]),0)
        self.assertLess(float(logits.grad[0,2]),0)  # does not declare another class absent

    def test_partial_visual_points_update_classifier_and_proposals_without_box_regression(self):
        torch.manual_seed(3)
        model=ml.make_mobile(self.root,False,['BOULDER']);model.train()
        scene=self.scene(fully_reviewed=False);scene['modality']='VISUAL'
        scene['annotations'][0].update(geometry='POINT',origin='PLACE_FEEDBACK',box=[39.5,39.5,40.5,40.5])
        self.assertTrue(ml.is_training_scene(scene,['BOULDER']))
        held_out={**scene,'partition':'TEST'}
        self.assertFalse(ml.is_training_scene(held_out,['BOULDER']))
        values=torch.rand(3,64,64)
        loss=ml.partial_visual_loss(model,values,np.ones((64,64),dtype=bool),scene)
        self.assertTrue(bool(torch.isfinite(loss)))
        loss.backward()
        self.assertGreater(float(model.roi_heads.box_predictor.cls_score.weight.grad.abs().sum()),0)
        self.assertGreater(float(model.rpn.head.cls_logits.weight.grad.abs().sum()),0)
        self.assertIsNone(model.rpn.head.bbox_pred.weight.grad)
        self.assertIsNone(model.roi_heads.box_predictor.bbox_pred.weight.grad)
        self.assertTrue(all(p.grad is None for p in model.backbone.parameters()))
        self.assertIsNone(ml.partial_visual_loss(model,values,np.zeros((64,64),dtype=bool),scene))

    def test_corrected_annotation_checksum_cannot_be_reused(self):
        snapshot=self.snapshot([self.scene()]);snapshot["scenes"][0]["annotations"][0]["presence"]=False
        with self.assertRaisesRegex(ValueError,"annotation checksum"):
            ml.validate_snapshot(snapshot,ml.digest(snapshot))

    def test_overlapping_sources_and_repeated_objects_cannot_leak(self):
        first=self.scene();second=self.scene("two","TEST")
        snapshot=self.snapshot([first,second])
        with self.assertRaisesRegex(ValueError,"overlapping raster"):
            ml.validate_snapshot(snapshot,ml.digest(snapshot))
        second["raster"]={**second["raster"],"sha256":"b"*64}
        second["annotations"][0]["objectId"]=first["annotations"][0]["objectId"]
        second["annotationSha256"]=ml.digest({key:second[key] for key in ("fullyReviewed","reviewedRegions","annotations")})
        with self.assertRaisesRegex(ValueError,"physical object"):
            ml.validate_snapshot(snapshot,ml.digest(snapshot))

    def test_artifact_substitution_and_symlinks_fail(self):
        self.assertEqual(ml.resolve_artifact(self.root,self.raster).is_file(),True)
        with self.assertRaisesRegex(ValueError,"immutable evidence"):
            ml.resolve_artifact(self.root,{**self.raster,"sha256":"b"*64})
        (self.root/"unsafe").symlink_to(self.root/"terrain.tif")
        with self.assertRaisesRegex(ValueError,"symlinks"):
            ml.managed_path(self.root,"unsafe")
        with self.assertRaises(ValueError):ml.managed_path(self.root,"../escape")

    def test_training_resume_matches_uninterrupted_parameters(self):
        scenes=[self.scene("a"),self.scene("b",presence=False),self.scene("c")]
        snapshot=self.snapshot(scenes)
        payload={"snapshot":snapshot,"snapshotSha256":ml.digest(snapshot),"configuration":{"seed":73,"epochs":1,"learningRate":.001,"maxSeconds":60,"maxStepsPerRun":1}}
        directory=self.root/"resumed"
        first=ml.train(payload,self.root,self.root,directory,"sha256:"+"f"*64)
        self.assertEqual(first["status"],"CHECKPOINT");self.assertEqual(first["optimizerSteps"],1)
        self.assertNotEqual(first["initialParameterSha256"],first["parameterSha256"])
        with self.assertRaisesRegex(ValueError,"worker image"):
            ml.train(payload,self.root,self.root,directory,"sha256:"+"e"*64)
        ml.train(payload,self.root,self.root,directory,"sha256:"+"f"*64)
        resumed=ml.train(payload,self.root,self.root,directory,"sha256:"+"f"*64)
        self.assertEqual(resumed["status"],"COMPLETED");self.assertEqual(resumed["optimizerSteps"],3)
        uninterrupted=ml.train({**payload,"configuration":{**payload["configuration"],"maxStepsPerRun":500}},self.root,self.root,self.root/"uninterrupted","sha256:"+"f"*64)
        self.assertEqual(resumed["parameterSha256"],uninterrupted["parameterSha256"])
        self.assertEqual(resumed["model"]["candidateKinds"],["BOULDER"])

    def test_partial_inactive_classes_do_not_abort_terrain_training(self):
        active=self.scene("confirmed-boulder",fully_reviewed=False)
        inactive=self.scene("untrained-low-cliff",fully_reviewed=False)
        reviewed=self.scene("reviewed-background",fully_reviewed=False)
        for scene in (inactive,reviewed):
            scene["annotations"][0]["kind"]="LOW_CLIFF"
        reviewed["reviewedRegions"]=[[0.,0.,64.,64.]]
        for scene in (inactive,reviewed):
            scene["annotationSha256"]=ml.digest({key:scene[key] for key in ("fullyReviewed","reviewedRegions","annotations")})
        snapshot=self.snapshot([active,inactive,reviewed])
        original=copy.deepcopy(snapshot)
        payload={"snapshot":snapshot,"snapshotSha256":ml.digest(snapshot),"configuration":{"seed":23,"epochs":1,"learningRate":.001,"maxSeconds":60,"maxStepsPerRun":10}}
        result=ml.train(payload,self.root,self.root,self.root/"active-class-training","sha256:"+"f"*64)
        self.assertEqual(result["status"],"COMPLETED")
        self.assertEqual(result["trainingSceneIds"],["confirmed-boulder","reviewed-background"])
        self.assertEqual(result["optimizerSteps"],2)
        self.assertNotEqual(result["initialParameterSha256"],result["parameterSha256"])
        self.assertEqual(snapshot,original)
        self.assertEqual(result["model"]["candidateKinds"],["BOULDER"])

    def test_void_review_does_not_take_an_optimizer_step(self):
        path=self.root/"terrain-with-void.tif"
        elevation=self.elevation.copy();elevation[34:46,34:46]=-9999
        with rasterio.open(path,"w",driver="GTiff",height=128,width=128,count=1,dtype="float32",crs="EPSG:3763",transform=self.transform,nodata=-9999) as source:
            source.write(elevation,1);source.update_tags(source_manifest_sha256=self.source_sha)
        valid_scene=self.scene("valid",fully_reviewed=False)
        void_scene=self.scene("void",fully_reviewed=False)
        void_scene["raster"]=ml.retain_artifact(self.root,path,"image/tiff")
        original=copy.deepcopy(void_scene)
        configuration={"seed":41,"epochs":1,"learningRate":.001,"maxSeconds":60,"maxStepsPerRun":10}
        def run(scenes,directory):
            snapshot=self.snapshot(scenes)
            return ml.train({"snapshot":snapshot,"snapshotSha256":ml.digest(snapshot),"configuration":configuration},self.root,self.root,self.root/directory,"sha256:"+"f"*64)
        mixed=run([valid_scene,void_scene],"mixed-void")
        control=run([valid_scene],"valid-control")
        self.assertEqual(mixed["status"],"COMPLETED")
        self.assertEqual(mixed["optimizerSteps"],1)
        self.assertEqual(mixed["parameterSha256"],control["parameterSha256"])
        self.assertEqual(void_scene,original)
        with self.assertRaisesRegex(ValueError,"no reviewed valid pixels"):
            run([void_scene],"only-void")
        self.assertFalse((self.root/"only-void"/"model.pt").exists())
        self.assertEqual(torch.load(self.root/"only-void"/"checkpoint.pt",weights_only=True)["optimizerSteps"],0)

    def test_full_scene_network_discovers_unseeded_object(self):
        model=ml.TerrainFCN();model.candidate_kinds=("BOULDER",)
        with torch.no_grad():
            for parameter in model.parameters():parameter.zero_()
            for layer in (model.first[0],model.first[2],model.up_first[0],model.up_first[2]):layer.weight[0,0,1,1]=1
            model.centers.weight[0,0,0,0]=10;model.centers.bias[0]=-5;model.centers.bias[1]=-100
            model.extents.bias.fill_(math.log(6))
        values=torch.from_numpy(ml.terrain_features(self.elevation,np.ones_like(self.elevation,dtype=bool),.5))
        predictions=ml.predict_terrain(model.eval(),values,.35)
        self.assertTrue(any(p["box"][0]<40<p["box"][2] and p["box"][1]<40<p["box"][3] for p in predictions))
        self.assertTrue(all(p["kind"]=="BOULDER" for p in predictions))
        # No geometric candidate list or seed enters the network's interface.
        model_path=self.root/"model.pt";snapshot_sha="c"*64
        ml.atomic_torch(model_path,{"architecture":"TERRAIN_FCN_V1","snapshotSha256":snapshot_sha,"candidateKinds":["BOULDER"],"state_dict":model.state_dict()})
        reference={**ml.retain_artifact(self.root,model_path),"architecture":"TERRAIN_FCN_V1","snapshotSha256":snapshot_sha,"modelVersion":"test","candidateKinds":["BOULDER"]}
        request={"modality":"LIDAR","analysisPath":str(self.root/"terrain.tif"),"sourceId":"fixture","sourceSha256":self.source_sha,
            "model":reference,"configuration":{"terrainWindowPixels":128},"maxSeconds":60}
        result=ml.scan(request,self.root,self.root,self.root/"scan","sha256:"+"f"*64)
        self.assertEqual(result["status"],"COMPLETED")
        self.assertGreater(len(result["run"]["candidates"]),0)
        self.assertIn("HEIGHT_UNVERIFIED",result["run"]["candidates"][0]["reviewFlags"])
        self.assertIn("HEIGHT_RANGE_REVIEW_REQUIRED",result["run"]["candidates"][0]["reviewFlags"])
        self.assertEqual(result["run"]["statistics"]["minimumBoulderHeightMetres"],2.)
        self.assertEqual(result["run"]["statistics"]["maximumBoulderHeightMetres"],10.)
        self.assertTrue(result["run"]["statistics"]["heightRangeReviewRequired"])
        self.assertEqual(result["run"]["statistics"]["modelSha256"],reference["sha256"])
        self.assertEqual(result["run"]["statistics"]["snapshotSha256"],snapshot_sha)
        with self.assertRaisesRegex(ValueError,"worker image"):
            ml.scan(request,self.root,self.root,self.root/"scan","sha256:"+"e"*64)

    def test_suppression_preserves_adjacent_physical_objects(self):
        predictions=[{"kind":"BOULDER","box":[0,0,4,4],"score":.8},{"kind":"BOULDER","box":[.2,.2,4.2,4.2],"score":.7},
                     {"kind":"BOULDER","box":[5,0,9,4],"score":.9},{"kind":"LOW_CLIFF","box":[0,0,4,4],"score":.6}]
        self.assertEqual(len(ml.suppress(predictions)),3)

    def test_no_inference_when_only_halo_pixels_remain_valid(self):
        for modality in ['LIDAR','VISUAL']:
            with self.subTest(modality=modality):
                path=self.root/(modality+'-masked.tif')
                values=np.ones((1 if modality=='LIDAR' else 3,128,128),dtype=np.float32)
                values[:,32:96,32:96]=-9999
                with rasterio.open(path,'w',driver='GTiff',height=128,width=128,count=len(values),dtype='float32',crs='EPSG:3763',transform=self.transform,nodata=-9999) as raster:
                    raster.write(values);raster.update_tags(policy_mask_sha256='b'*64,source_valid_core_pixels='4096',policy_excluded_core_pixels='4096',eligible_valid_core_pixels='0')
                model={'architecture':'TERRAIN_FCN_V1','sha256':'c'*64,'snapshotSha256':'d'*64,'modelVersion':'fixture'} if modality=='LIDAR' else None
                request={'modality':modality,'analysisPath':str(path),'sourceId':'fixture','sourceSha256':self.source_sha,
                    'coreBounds':[-89984,-140048,-89952,-140016],'configuration':{'terrainWindowPixels':128,'visualWindowPixels':128},'maxSeconds':60}
                if model:request['model']=model
                fake=Mock();fake.eval.return_value=fake
                with patch.object(ml,'load_model',return_value=fake),patch.object(ml,'OwlBootstrap',return_value=fake),patch.object(ml,'predict_terrain',side_effect=AssertionError('No owned valid core pixels')) as predict:
                    fake.predict_with_surfaces.side_effect=AssertionError('No owned valid core pixels')
                    result=ml.scan(request,self.root,self.root,self.root/('scan-empty-'+modality),'sha256:'+'f'*64)
                    predict.assert_not_called();fake.predict_with_surfaces.assert_not_called()
                self.assertEqual(result['status'],'COMPLETED');self.assertEqual(result['run']['candidates'],[])
                self.assertEqual(result['run']['statistics']['eligibleValidCorePixels'],0)

    def test_visual_rock_must_beat_furniture_for_the_same_object(self):
        logits=torch.full((4,len(ml.OWL_ROCK_PROMPTS)+len(ml.OWL_DISTRACTOR_PROMPTS)),-8.)
        # A high raw rock score is still rejected when an umbrella explains the
        # same box better. The nearby distinct rock remains independently valid.
        logits[:,0]=2
        logits[0,len(ml.OWL_ROCK_PROMPTS)]=3
        logits[2,len(ml.OWL_ROCK_PROMPTS)+1]=2  # tie is unresolved
        logits[3,0]=float("nan")
        boxes=torch.tensor([[.2,.5,.1,.1],[.4,.5,.1,.1],[.6,.5,.1,.1],[.8,.5,.1,.1]])
        result=ml.owl_rock_predictions(logits,boxes,256,256)
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]["kind"],"BOULDER")
        self.assertAlmostEqual(result[0]["box"][0],89.6,places=4)

    def test_visual_competition_keeps_short_face_hypotheses_unmeasured(self):
        logits=torch.full((1,len(ml.OWL_ROCK_PROMPTS)+len(ml.OWL_DISTRACTOR_PROMPTS)),-8.)
        logits[0,3]=2
        result=ml.owl_rock_predictions(logits,torch.tensor([[.5,.5,.2,.2]]),256,256)
        self.assertEqual(result[0]["kind"],"LOW_CLIFF")
        with rasterio.open(self.root/"terrain.tif") as source:
            candidate=ml.pixel_candidate(result[0],source,"fixture",self.source_sha,"OWL_VIT",0,0,None)
        self.assertIsNone(candidate["metrics"]["heightMetres"])
        self.assertIn("BASE_GEOMETRY_UNVERIFIED",candidate["reviewFlags"])
        self.assertIn("HEIGHT_RANGE_REVIEW_REQUIRED",candidate["reviewFlags"])
        with self.assertRaisesRegex(ValueError,"prompt policy"):
            ml.owl_rock_predictions(logits[:,:4],torch.tensor([[.5,.5,.2,.2]]),256,256)

    def test_all_independent_box_heads_require_height_review_without_inventing_measurements(self):
        prediction={"kind":"BOULDER","box":[10.,10.,80.,80.],"score":.8}
        with rasterio.open(self.root/"terrain.tif") as source:
            for engine in ("OWL_VIT","VISUAL_DETECTOR","TERRAIN_FCN"):
                with self.subTest(engine=engine):
                    candidate=ml.pixel_candidate(prediction,source,"fixture",self.source_sha,engine,0,0,None)
                    # A35m horizontal box does not supply any vertical height.
                    self.assertEqual(candidate["metrics"]["areaSquareMetres"],1225.)
                    self.assertIsNone(candidate["metrics"]["heightMetres"])
                    self.assertIsNone(candidate["metrics"]["heightUncertaintyMetres"])
                    self.assertIn("HEIGHT_RANGE_REVIEW_REQUIRED",candidate["reviewFlags"])
        self.assertNotIn("reviewFlags",prediction)

    def test_learned_scan_validates_the_same_boulder_height_range(self):
        self.assertEqual(ml.boulder_height_range({}),(2.,10.))
        self.assertEqual(ml.boulder_height_range({"maximumBoulderHeightMetres":4.}),(2.,4.))
        for maximum in (1.5,10.01,float("nan"),True):
            with self.subTest(maximum=maximum),self.assertRaisesRegex(ValueError,"height range"):
                ml.boulder_height_range({"maximumBoulderHeightMetres":maximum})

    def test_visual_surfaces_are_separate_bounded_competing_evidence(self):
        logits=torch.full((3,len(ml.OWL_ROCK_PROMPTS)+len(ml.OWL_DISTRACTOR_PROMPTS)),-8.)
        logits[:,0]=-3
        logits[0,len(ml.OWL_ROCK_PROMPTS)+6]=0  # roof substantially beats rock
        logits[1,len(ml.OWL_ROCK_PROMPTS)+6]=-2.8  # insufficient margin
        logits[2,len(ml.OWL_ROCK_PROMPTS)+8]=0  # broad road/background unresolved
        boxes=torch.tensor([[.2,.5,.1,.1],[.4,.5,.1,.1],[.5,.5,1.,1.]])
        result=ml.owl_surface_predictions(logits,boxes,256,256)
        self.assertEqual({p["kind"] for p in result},{"BUILDING","ROAD_SURFACE"})
        building=next(p for p in result if p["kind"]=="BUILDING")
        self.assertGreaterEqual(building["score"],2*building["rockScore"])
        self.assertIn("OBJECT_EXTENT_UNRESOLVED",next(p for p in result if p["kind"]=="ROAD_SURFACE")["reviewFlags"])
        with rasterio.open(self.root/"terrain.tif") as source:
            evidence=ml.pixel_surface_hypothesis(building,source,self.source_sha,None)
        self.assertEqual(evidence["kind"],"BUILDING")
        self.assertNotIn("presence",evidence)
        self.assertNotIn("metrics",evidence)

    def test_whole_window_visual_boxes_remain_audit_evidence(self):
        def item(box,score=.8):return {"kind":"BOULDER","box":box,"score":score}
        self.assertNotIn("reviewFlags",ml.visual_extent(item([80,80,160,160]),256,256))
        for box in ([0,0,255,255],[0,0,256,70]):
            self.assertIn("OBJECT_EXTENT_UNRESOLVED",ml.visual_extent(item(box),256,256)["reviewFlags"])
        self.assertNotIn("reviewFlags",ml.visual_extent(item([0,50,60,120]),256,256))
        resolved=item([30,30,220,220],.7)
        broad=ml.visual_extent(item([0,0,250,250],.95),256,256)
        self.assertEqual(ml.suppress([broad,resolved]),[resolved])
        with rasterio.open(self.root/"terrain.tif") as source:
            candidate=ml.pixel_candidate(broad,source,"fixture",self.source_sha,"OWL_VIT",0,0,None)
        self.assertIn("OBJECT_EXTENT_UNRESOLVED",candidate["reviewFlags"])

    def test_scan_grid_covers_core_edges_without_scanning_distant_halo(self):
        starts=ml.window_starts(4096,256,128,1024,3072)
        self.assertTrue(all(start<3072 and start+256>1024 for start in starts))
        self.assertLessEqual(starts[0],1024)
        self.assertGreaterEqual(starts[-1]+256,3072)
        self.assertLess(len(starts),len(ml.window_starts(4096,256,128)))
        # Every25m-wide object at DGT25cm resolution fits wholly in a window,
        # including objects centered on the stride seam.
        self.assertTrue(all(any(start<=left and start+256>=left+100 for start in starts) for left in range(1024,3072-100)))

    def test_retained_artifacts_are_readable_by_worker_group_only(self):
        path=ml.resolve_artifact(self.root,self.raster)
        self.assertEqual(path.stat().st_mode&0o777,0o640)
        self.assertEqual(path.parent.stat().st_mode&0o777,0o750)
        self.assertEqual((self.root/"discovery").stat().st_mode&0o777,0o710)

    def test_source_scenes_cover_misses_and_deduplicate_candidate_windows(self):
        specification=importlib.util.spec_from_file_location("prepare_discovery_scenes",Path(__file__).resolve().parents[1]/"prepare-discovery-scenes.py")
        module=importlib.util.module_from_spec(specification);specification.loader.exec_module(module)
        with rasterio.open(self.root/"terrain.tif") as source:
            bounds=list(source.bounds)
            point=source.transform*(40,40)
        longitude,latitude=ml.transform_coordinates("EPSG:3763","EPSG:4326",[point[0]],[point[1]])
        request={"sourceId":"fixture","sourceSha256":self.source_sha,"raster":self.raster,"modality":"LIDAR","coreBounds":bounds,"maximumScenes":16}
        grid=module.prepare({**request,"regularGrid":True},self.root,self.root/"scenes-grid")
        self.assertEqual(len(grid["scenes"]),1)
        self.assertFalse(grid["scenes"][0]["scene"]["fullyReviewed"])
        self.assertEqual(grid["scenes"][0]["scene"]["annotations"],[])
        locations=[[longitude[0],latitude[0]]]*3
        candidates=module.prepare({**request,"regularGrid":False,"candidateLocations":locations},self.root,self.root/"scenes-candidates")
        self.assertEqual(len(candidates["scenes"]),1)
        self.assertEqual(candidates["scenes"][0]["scene"]["sceneId"],grid["scenes"][0]["scene"]["sceneId"])
        self.assertEqual(ml.resolve_artifact(self.root,candidates["scenes"][0]["preview"]).is_file(),True)
        with self.assertRaisesRegex(ValueError,"source differs"):
            module.prepare({**request,"sourceSha256":"b"*64},self.root,self.root/"scenes-wrong-source")

    def test_inactive_kind_has_no_classification_gradient(self):
        model=ml.make_mobile(self.root,False,("BOULDER",));model.candidate_kinds=("BOULDER",);model.train();model.backbone.eval()
        target={"boxes":torch.tensor([[50.,50.,100.,100.],[140.,140.,220.,220.]]),"labels":torch.tensor([1,2])}
        loss=sum(model([torch.zeros(3,256,256)],[target]).values());loss.backward()
        self.assertTrue(bool(torch.isfinite(loss)))
        gradient=model.roi_heads.box_predictor.cls_score.bias.grad
        self.assertEqual(float(gradient[2]),0)
        self.assertNotEqual(float(gradient[1]),0)

    @unittest.skipUnless(os.environ.get("ROCKDEV_DISCOVERY_TEST_MODELS_ROOT"),"set the local pinned model bundle for pretrained visual integration")
    def test_pretrained_visual_training_checkpoint_and_independent_evaluation(self):
        models_root=Path(os.environ["ROCKDEV_DISCOVERY_TEST_MODELS_ROOT"])
        image=self.root/"visual.tif"
        rgb=np.full((3,128,128),90,dtype=np.uint8);rgb[:,34:46,34:46]=210
        with rasterio.open(image,"w",driver="GTiff",width=128,height=128,count=3,dtype="uint8",crs="EPSG:3763",transform=self.transform) as source:source.write(rgb)
        raster=ml.retain_artifact(self.root,image,"image/tiff")
        scenes=[self.scene("visual-a"),self.scene("visual-b",presence=False)]
        for scene in scenes:scene["modality"]="VISUAL";scene["raster"]=raster
        snapshot=self.snapshot(scenes);snapshot["modality"]="VISUAL"
        payload={"snapshot":snapshot,"snapshotSha256":ml.digest(snapshot),"configuration":{"seed":19,"epochs":1,"learningRate":.0001,"maxSeconds":60,"maxStepsPerRun":1}}
        first=ml.train(payload,self.root,models_root,self.root/"visual-training","sha256:"+"f"*64)
        self.assertEqual(first["status"],"CHECKPOINT")
        self.assertNotEqual(first["initialParameterSha256"],first["parameterSha256"])
        resumed=ml.train(payload,self.root,models_root,self.root/"visual-training","sha256:"+"f"*64)
        self.assertEqual(resumed["status"],"COMPLETED")
        self.assertEqual(resumed["optimizerSteps"],2)
        self.assertNotEqual(first["parameterSha256"],resumed["parameterSha256"])
        heldout=self.scene("heldout","TEST");heldout["modality"]="VISUAL";heldout["raster"]=raster;heldout["window"]["column"]=64
        evaluation_snapshot=self.snapshot([*scenes,heldout]);evaluation_snapshot["modality"]="VISUAL"
        evaluation={"snapshot":evaluation_snapshot,"snapshotSha256":ml.digest(evaluation_snapshot),"model":resumed["model"],
                    "baselineEngine":"OWL_VIT","partition":"TEST","scoreThreshold":.35,"baselineScoreThreshold":.15,"maxSeconds":60}
        result=ml.evaluate(evaluation,self.root,models_root,self.root/"visual-evaluation","sha256:"+"f"*64)
        self.assertEqual(result["status"],"COMPLETED")
        self.assertEqual(len(result["scenes"]),1)
        self.assertIn("baselinePredictions",result["scenes"][0])
        self.assertEqual(result["baselineEngine"],"OWL_VIT")
        with self.assertRaisesRegex(ValueError,"worker image"):
            ml.evaluate(evaluation,self.root,models_root,self.root/"visual-evaluation","sha256:"+"e"*64)


if __name__=="__main__":unittest.main()
