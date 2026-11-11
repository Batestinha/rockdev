import {describe,it,expect} from 'vitest';
import {activeDetectorSelection} from '../src/rockdev/scanner-detector-service.js';
import {scannerFixture} from './scanner-test-fixture.js';
import {qualifyFixtureDetector as survey,fixtureScannerActor as actor,fixtureScannerAlgorithm as algorithm} from './scanner-qualification-fixture.js';
describe.skipIf(!process.env.ROCKDEV_TEST_DATABASE_URL)('independent detector field qualification on PostgreSQL',()=>{
  it('opens one detector independently and closes it on disable without changing historical receipts',async()=>scannerFixture(async(c,db)=>{
    const {service,qualified}=await survey(c,db);expect(qualified.receipt).toMatchObject({passed:true,positiveExamples:120,negativeExamples:60,geographicGroups:6,precision:1,recall:1});
    await service.activate(actor,{detector:'ISOLATED_RELIEF',enabled:true,qualificationSha256:qualified.sha256,reason:'Synthetic test only'});
    await expect(service.activate(actor,{detector:'CLIFF_FACES',enabled:true,qualificationSha256:qualified.sha256,reason:'Cliffs require their own field survey'})).rejects.toMatchObject({code:'detector_unqualified'});
    const active=await activeDetectorSelection(c);expect(Object.keys(active!.qualification)).toEqual(['ISOLATED_RELIEF']);
    expect((await service.status()).detectors.filter(v=>v.enabled)).toHaveLength(1);
    const revision=(await c.query('SELECT rockdev.discovery_current_scanner_revision() id')).rows[0].id;expect(revision).toMatch(/^modular:/);
    expect((await c.query('SELECT implementation_sha256 FROM rockdev.discovery_scanner_revisions WHERE id=$1',[revision])).rows[0].implementation_sha256).toBe(algorithm);
    await service.activate(actor,{detector:'ISOLATED_RELIEF',enabled:false,qualificationSha256:qualified.sha256,reason:'Synthetic disable'});
    expect(await activeDetectorSelection(c)).toBeUndefined();expect((await c.query('SELECT count(*)::int n FROM rockdev.scanner_detector_qualifications')).rows[0].n).toBe(1);
  }),30_000);
  it('fails a bad held-out test partition even when global recall exceeds 98 percent',async()=>scannerFixture(async(c,db)=>{
    const {service,qualified}=await survey(c,db,true);expect(qualified.receipt.recall).toBeGreaterThan(.98);expect(qualified.receipt.passed).toBe(false);
    expect(qualified.receipt.reasons).toContain('TEST_RECALL_BELOW_80_PERCENT');
    await expect(service.activate(actor,{detector:'ISOLATED_RELIEF',enabled:true,qualificationSha256:qualified.sha256,reason:'Must remain closed'})).rejects.toMatchObject({code:'detector_unqualified'});
    expect(await activeDetectorSelection(c)).toBeUndefined();
  }),30_000);
});
