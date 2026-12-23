import {ClimbingExplorerPageSchema,ClimbingExplorerItemSchema} from '@topomare/rockexplorer/climbing/explorer';
import { GlobalGeographicResultSchema, DiscoveryMapSummarySchema, DiscoveryMapSummaryQuerySchema } from "@topomare/rockdev-contracts";
import {osmSources} from '../../apps/rockdev-web/test/osm-fixture.ts';
import {DiscoveryCandidateSchema,DiscoveryLearningEvidenceV1Schema,RockdevPlaceV5Schema,DiscoveryMapPageSchema,DiscoveryStatusSchema,RockdevBootstrapV5Schema,
  RockdevMapCatalogV4Schema, RockdevPlaceFeedResponseSchema,
  RockdevCoverageResponseV4Schema, RockdevCoverageStatusV4Schema } from "@topomare/rockdev-contracts";

const area = { type: "Polygon", coordinates: [[[-9.2, 38.3], [-9, 38.3], [-9, 38.6], [-9.2, 38.6], [-9.2, 38.3]]] };
// Exercise both current scanner categories and one retained historical alias.
const kinds = ["BOULDER", "SCOUTING_AREA", "CLIMBING_FEATURE"];
export const candidatePage = DiscoveryMapPageSchema.parse({ schemaVersion: 6,
  contract: "topomare.rockdev.discovery-map.v6", nextCursor: null,
  candidates: kinds.map((candidateKind, index) => ({
    candidateId: `10000000-0000-4000-8000-00000000000${index + 1}`,
    objectId: `20000000-0000-4000-8000-00000000000${index + 1}`,
    location: { type: "Point", coordinates: [-9.09066 + (index - 1) * 0.0005, 38.44043] },
    candidateKind, status: "UNREVIEWED", score: 0.8, modalities: ["LIDAR", "VISUAL"], geologicalDecision: "NO_VETO",
  })),
});
export const zeroStatus = DiscoveryStatusSchema.parse({ schemaVersion: 5,
  contract: "topomare.rockdev.discovery-status.v5", kinds, sources: [], queued: 0, completed: 0,
  failed: 0, candidateCount: 0, excludedCount: 0,
  learning: ["LIDAR", "VISUAL"].map(modality => ({ modality, paused: false, positives: 0, negatives: 0,
    trainingAreas: 0, changedExamples: 0, ready: false, activeModel: null, lastTrainingAt: null,
    pendingJobs: 0, message: "Local fixture", classes: ["BOULDER"].map(kind => ({
      kind, positives: 0, negatives: 0, trainingAreas: 0, ready: false,
    })),
  })), geology: { sources: 0, units: 0, policy: "UNSUITABLE_ONLY_VETO" },
});
export const learningEvidence=DiscoveryLearningEvidenceV1Schema.parse({schemaVersion:1,
  contract:'topomare.rockdev.discovery-learning-evidence.v1',generatedAt:'2026-09-18T12:00:00.000Z',modality:'LIDAR',
  requirements:{positiveObjects:50,negativeObjects:50,trainingAreas:3},
  classes:['BOULDER'].map((kind,index)=>({kind,ready:false,partitions:{
    TRAIN:{positiveObjects:0,negativeObjects:0,geographicAreas:0},
    VALIDATION:{positiveObjects:index===0?2:0,negativeObjects:0,geographicAreas:index===0?1:0},
    TEST:{positiveObjects:0,negativeObjects:0,geographicAreas:0}}})),
  delivery:{APPLIED:2,WAITING_SOURCE:1,NEAR_CANDIDATE:0,HELD_OUT:2,UNUSABLE:1},
});
export const bootstrap = RockdevBootstrapV5Schema.parse({ schemaVersion: 5,
  contract: "topomare.rockdev.bootstrap.v5", epochs: { hierarchy: 2, activeClients: 2 },
  capabilities: { canCreate: false, canTransition: false, canCurate: false, canAdmin: false,
    canAddBoulder: false, canAddPhoto: false, canDeleteOwnUnfrozenPhoto: false, canDrawTopo: false,canEditAccess:false },
  formats: { workspace: 9, sync: 6, mapCatalog: 4, mapPack: 5 },
});
export const catalog = RockdevMapCatalogV4Schema.parse({ schemaVersion: 4,
  contract: "topomare.rockdev.map-catalog.v4", catalogVersion: "workspace-browser-fixture-v1",
  generatedAt: "2026-09-15T00:00:00.000Z", territory: area, use: "NON_COMMERCIAL", coverage: [],
  sources: [...osmSources,{ sourceId: "ortofotos", sourceVersion: "workspace-browser-fixture-v1", title: "Local map fixture",
    role: "IMAGERY_BASEMAP", kind: "XYZ_RASTER", coverage: area, minimumZoom: 0, maximumZoom: 22,
    defaultPriority: 1000, attribution: { text: "Synthetic regression tile", url: "https://browser-fixture.invalid/" },
    rights: { viewAllowed: true, offlineAllowed: false, analysisAllowed: false, redistributionAllowed: false,
      licenseUrl: "https://browser-fixture.invalid/license", reviewedAt: "2026-09-15T00:00:00.000Z",
      basisSha256: "a".repeat(64), useRestrictions: ["NON_COMMERCIAL"] },
    urlTemplate: "https://browser-fixture.invalid/tiles/{z}/{x}/{y}.png", tileSize: 256, mosaic: true,
  }],
});
export const places = RockdevPlaceFeedResponseSchema.parse({ schemaVersion: 5,
  contract: "topomare.rockdev.places.v5", places: [], truncated: false });
export const reviewCandidate = DiscoveryCandidateSchema.parse({...candidatePage.candidates[0],reviewedPlaceId:null,
  footprint:area,base:null,sourceFace:null,excluded:false,exclusionReasons:[],reasonCodes:[],reviewFlags:[],
  metrics:{heightMetres:3,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,
    baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:9},
  geology:{lithologies:[],contexts:[],behavior:[],coverage:'MISSING',composition:'UNSPECIFIED',conflictingObjectEvidence:false},
  geologicalGate:{decision:'NO_VETO',scoreContribution:0,reasonCodes:[],evidenceIds:[]},evidence:[],
  observationRevision:0,createdAt:'2026-09-17T12:00:00.000Z'});
export function reviewedPlace(body) {return RockdevPlaceV5Schema.parse({
  placeId:'30000000-0000-4000-8000-000000000001',name:body.name,kind:'BOULDER',featureKind:'BOULDER',source:'DIRECT',
  lifecycle:body.lifecycle,parentPlaceId:null,depth:0,location:reviewCandidate.location,positionSource:'MANUAL',
  originatingCandidateId:null,aggregateRevision:1,geometryRevision:1,
  characteristics:[],
  createdAt:reviewCandidate.createdAt,updatedAt:reviewCandidate.createdAt,
  management:{renameMode:'DIRECT',deletion:{status:'BLOCKED',blockers:['HAS_DISCOVERY_EVIDENCE']}}});}
export const coverage = RockdevCoverageResponseV4Schema.parse({ schemaVersion: 4,
  contract: "topomare.rockdev.coverage.v4", catalogVersion: catalog.catalogVersion, coverage: [], controls: [], health: [] });
export const coverageStatus = RockdevCoverageStatusV4Schema.parse({ schemaVersion: 4,
  contract: "topomare.rockdev.coverage-status.v4", catalogVersion: catalog.catalogVersion,
  controls: [], health: [], territories: [], acquisition: { total: 0, completed: 0, active: 0, failed: 0,
    lastProgressAt: null, unavailable: 0 }, viewport: null });

// Both transports must complete these reads even with no pack enrolled.
// Only the summary contract allows a country-wide viewport.
export async function workspaceReadFixture(id, request, url, fulfill, linkedPlace, knownPlaces, mapCandidates = candidatePage.candidates) {
  const { pathname, searchParams } = url;
  if (request.method === 'GET' && pathname === '/api/rockdev/ingestion/v1/access') {
    // No persona in this fixture has a separate RockIngest grant.
    await fulfill(id, {error:'permission_denied'}, 403);
  } else if (request.method === 'GET' && pathname === '/api/v5/rockdev/detector/lidar-health') {
    await fulfill(id, {
      observedAt:new Date().toISOString(),
      pipeline:{queuePaused:false,queueChangedAt:null,pendingCells:0,readyBatches:0,scannerRevision:'fixture',lastScanAt:null,
        runningScans:0,queuedScans:0,recentScanCandidates:[],alerts:[]},
      canaries:{matchMetres:20,minimumBoulders:1,recallTolerance:0.1,negativeCeiling:0,cells:[],proposals:[]},
      learning:{objects:{eligiblePlaces:0,matchedToCandidate:0,unmatched:{},ineligible:{}},areas:{}}
    });
  } else if (request.method === 'GET' && pathname === '/api/v2/rockdev/geographic-search') {
    await fulfill(id, GlobalGeographicResultSchema.parse({schemaVersion:2,contract:'topomare.geographic-search.v2',state:'READY',
      entries:[],nextCursor:null,message:null,snapshot:null,coverage:'WORLD',
      provider:{id:'fixture',kind:'SNAPSHOT',attribution:'Synthetic',observedAt:'2026-01-01T00:00:00Z'}}));
  } else if (request.method === 'GET' && pathname === '/api/v1/rockdev/climbing/explorer') {
    await fulfill(id, ClimbingExplorerPageSchema.parse({schemaVersion:1,contract:'rockexplorer.explorer-page.v1',
      items:[],total:0,unlocated:0,offset:0,limit:100,revision:'fixture'}));
  } else if (request.method === 'GET' && (pathname === '/api/v1/rockdev/climbing/explorer/detail'||/^\/api\/v1\/rockdev\/climbing\/records\/[^/]+$/u.test(pathname))) {
    const recordRequest=pathname.includes('/records/');
    const placeId=recordRequest?pathname.split('/').at(-1):searchParams.get('id');
    const place = knownPlaces.find(p => p && p.placeId === placeId);
    if (!place) return false;
    const item = workspaceExplorerItem(place,knownPlaces);
    await fulfill(id, recordRequest?item.view.record:item);
  } else if (request.method === 'GET' && pathname === '/platform-api/v1/background-work') {
    await fulfill(id, {
      schemaVersion: 'topomare.background-work.v1', observedAt: new Date().toISOString(),
      interactive: { state: 'idle', since: null, backgroundCpuQuotaPercent: null },
      tasks: [], counts: { running: 0, waiting: 0, attention: 0 }
    });
  } else if (request.method === 'POST' && pathname === '/api/v18/rockdev/offline/workspace') {
    await fulfill(id, { message: 'No offline pack in this fixture' }, 404);
  } else if (request.method === 'GET' && pathname === '/api/v6/rockdev/detector/candidates/map'
      && searchParams.get('summaryContract') === '1') {
    const params = new URLSearchParams(searchParams);
    params.delete('summaryContract');
    const q = DiscoveryMapSummaryQuerySchema.parse(Object.fromEntries(params));
    const candidates = mapCandidates.filter(c => {
      const [x, y] = c.location.coordinates;
      return !(linkedPlace && c.objectId === reviewCandidate.objectId) &&
        (!q.candidateKinds || q.candidateKinds.includes(c.candidateKind)) &&
        c.score >= q.minimumScore && x >= q.west && x <= q.east && y >= q.south && y <= q.north;
    });
    const wide = q.east - q.west >= 5 || q.north - q.south >= 5;
    const cells = wide ? candidates.map(({ objectId, location: { coordinates: [x,y] } }) => ({
      key: objectId, point: [x,y], bounds: [x,y,x,y], count: 1, country: 'PT', region: null
    })) : null;
    await fulfill(id, DiscoveryMapSummarySchema.parse({
      schemaVersion: 1, contract: 'topomare.rockdev.discovery-map-summary.v1',
      revision: linkedPlace ? '2' : '1', exact: true, areas: [],
      total: candidates.length, cells, candidates: wide ? null : candidates
    }));
  } else return false;
  return true;
}

export function workspaceExplorerItem(place,knownPlaces) {
  const relatives = new Map(knownPlaces.filter(Boolean).map(p=>[p.placeId,p]));
  const reference = p => ({id:p.placeId,kind:p.kind,name:p.name});
  const ancestors = [];
  for (let parent=relatives.get(place.parentPlaceId);parent;parent=relatives.get(parent.parentPlaceId)) {
    if (ancestors.length>=35) throw Error('Invalid place ancestry in workspace fixture');
    ancestors.unshift(reference(parent));
  }
  const children = [...relatives.values()].filter(p=>p.parentPlaceId===place.placeId).map(p=>({...reference(p),grade:null}));
  return ClimbingExplorerItemSchema.parse({
    view:{
      contract:'rocksuite.record-view.v2',
      record:{id:place.placeId,revision:place.aggregateRevision,kind:place.kind,name:place.name,description:'',
        parentId:place.parentPlaceId,stage:place.lifecycle,visibility:'PUBLIC',generated:false,
        spatial:{point:place.location??null,footprint:place.footprint??null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
        sources:[],characteristics:[],establishment:[],media:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null},
      media:[], ancestors, counts:{climbs:0,problems:0,routes:0,pitches:0}, credits:[], children, access:[],
      capabilities:{editFactsIn:'ROCKDEV',voteIn:'ROCKDB',editStartingGrade:false,editQuality:false},
      unresolvedSourceFields:[],possibleDuplicates:[]
    },
    id:place.placeId, kind:place.kind, name:place.name, parentId:place.parentPlaceId, description:'',
    source:'ROCKDEV', sourceId:place.placeId, subjectId:place.placeId, context:false,
    geometry:place.location??null, extent:null, revision:place.aggregateRevision, updatedAt:place.updatedAt,
    lifecycle:place.lifecycle, rootIds:[place.placeId], media:[], details:{}, provenance:{},
    path:[], hasChildren:children.length>0, hasProblems:false
  });
}
