// Assign every statically reachable JSX handler site to a reviewable capability.
// Group evidence never implies that every handler was exercised at runtime.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {basename} from 'node:path';
const [input,output]=process.argv.slice(2);assert(input&&output);
const inventory=JSON.parse(await readFile(input,'utf8'));
const definitions=[
 ['shell','Account, theme, language and update','App.tsx shell.tsx auth.tsx ApplicationUpdateAction.tsx WorkspacePreferences.tsx deferred-workflow.tsx',
  'Production shell inspected in three engines; language-shell and real-service-worker update attempts retained.',
  'Real Platform sign-in/revocation, real mobile installation, assistive technology and interrupted update with outstanding edits remain unqualified.'],
 ['workspace','Workspace navigation, creation and place lifecycle','RockdevWorkspace.tsx WorkspacePanel.tsx MobilePanelResizeHandle.tsx ProposalMenu.tsx WorkspaceNavigation.tsx TaskSections.tsx SectionNavigation.tsx',
  'Map/list/place/discovery/admin/offline surfaces observed; source handler inventory retained.',
  'Creation, every stage transition, archive/restore, immutable snapshots and RockDB publication were not exercised through this full UI/API boundary.'],
 ['search','Unified search, list and hierarchy','PlaceInventory.tsx PlaceSearchResults.tsx UnifiedSearchResults.tsx',
  'Production list observed; focused search and browse-recovery attempts retained.',
  'Production-volume pagination, every filter combination and keyboard/screen-reader hierarchy behavior need qualification.'],
 ['map','Map interaction, picking and measurement','WorkspaceMap.tsx PlaceMap.tsx MapHitChooser.tsx CoordinateDetailsPanel.tsx DistanceMeasurePanel.tsx',
  'Production raster map rendered; focused map tests and map-hit regressions run.',
  'Real vector archives, dense hit sets, physical GPS, browser zoom and all keyboard equivalents not fully exercised.'],
 ['layers','Layers, legend, basemaps and overlays','MapLegend.tsx MapLayerControl.tsx MapBasemapControl.tsx OverlayLayersPanel.tsx OverlayObjectPicker.tsx RasterLayerPanel.tsx OsmLayerControls.tsx OfficialRoutesLegend.tsx',
  'Rendered controls, icon semantics and accessibility inspected; source/API bindings reviewed.',
  'Provider-loaded layer combinations, source outage, retained raster switching and large OSM datasets need browser qualification.'],
 ['geology','Geology and retained sheet legends','MapContextMenu.tsx LnegMapLegendDrawer.tsx LnegSheetLegendDrawer.tsx RockTypeTree.tsx',
  'API registration compared; retained sheet endpoints missing from current server.',
  'Old offline packs and current live legend payloads require a real retained-data browser replay.'],
 ['three-d','3D providers, cameras and rendering','CesiumPlaceMap.tsx GooglePlaceMap.tsx Retained3DMap.tsx RuntimeCesiumPlaceMap.tsx Google3DFrame.tsx AdmittedMapProbe.tsx MapProviderPanel.tsx',
  'Source and unit results reviewed; raster-only full-app assessment deliberately avoids live providers.',
  'Live provider credentials, GPU behavior, provider handoffs, collision, depth picking and 3D performance remain unqualified.'],
 ['position','Place position and boundary editing','BoulderPositionEditor.tsx ContainerGeometryEditor.tsx ContainerColors.tsx GroupingDistances.tsx',
  'Controls inventoried; relevant web unit tests included in full run.',
  'UI to current API persistence, cancellation, stale revision and geometry recovery are not individually exercised.'],
 ['characteristics','Place characteristics and filters','PlaceCharacteristicsCard.tsx CharacteristicFilterControl.tsx',
  'Read presentation observed; source and unit coverage inspected.',
  'Every characteristic edit, inheritance explanation and current API validation needs a browser journey.'],
 ['name','Collaborative place naming','CollaborativePlaceName.tsx',
  'Real production UI to Fastify/API-role PostGIS editing and lost-acknowledgement attempts retained.',
  'See real-api evidence and final triage: early typing, lease readiness and recovery require explicit qualification.'],
 ['commands','Place commands and external projections','RockdevPlaceCommandsPanel.tsx RockdevFieldProjectionPanel.tsx',
  'Sources and registered routes reviewed.',
  'Mergin projection, remote status changes, failures and retry have no live provider UI proof.'],
 ['approaches','Shared approaches, ownership, parking and ranking','SharedApproachPanel.tsx SharedPathPicker.tsx ApproachOwnersEditor.tsx HistoricalApproaches.tsx ApproachRecoveryReview.tsx',
  'Current shared editor identified; focused access and supplemental production-app attempts retained.',
  'Every parking, arrival, path association, rank, delete, stale-write and historical recovery action needs current API persistence proof.'],
 ['path-editor','Path drawing and section evidence','ApproachDrawingEditor.tsx ApproachMap.tsx workspace-approach-map.tsx PathEvidenceForm.tsx',
  'Free/Follow and section attributes inspected; focused main-map access attempts retained.',
  'Keyboard vertex editing, undo, snapping/network loss and all section SAC boundaries need a complete browser matrix.'],
 ['metrics','Elevation gain, SAC difficulty and exposure','ApproachMetrics.tsx',
  'Focused approach-metrics browser and web unit results retained; source reviewed.',
  'Terrain voids, mixed SAC segments, source quality and offline rendering need broader browser data cases; exposure remains independent human evidence.'],
 ['trails','Authored trails, track import and navigation','TrailPanel.tsx PathTrackPanel.tsx NavigationPanel.tsx',
  'Sources mapped to current trail/path contracts; production paths workspace attempted.',
  'GPS recording, GPX import/export/share, route calculation, reroute and offline navigation need physical-device and real-archive proof.'],
 ['osm','OSM bundle and contribution workflow','OsmPathBundlePanel.tsx OsmContributionPanel.tsx',
  'Current sources and routes reviewed; controls mapped.',
  'Review/merge conflicts, source provenance, authentication and external publishing were not exercised.'],
 ['legacy-access','Retained legacy access editor','RockdevAccessPanel.tsx',
  'Import reachable but shared-approaches flag selects the current editor for this build.',
  'Legacy branch is compatibility code, not evidence of a current broken endpoint; do not erase retained data.'],
 ['media','Photo upload, source, replacement and drafts','RockdevMediaPanel.tsx PhotoUploads.tsx BoulderPhotoUploads.tsx PhotoSourcePicker.tsx SavedPhotoDrafts.tsx OfflinePhotoReplacement.tsx',
  'Production media surface inspected; protected-photo/replacement browser attempts retained.',
  'Full-app current API multipart upload, retention, stale replace and provider history need current-schema UI proof.'],
 ['topos','Drawpile and topo preview','DrawpileWorkflowEditor.tsx DrawpileWorkflowContext.tsx TopoPreview.tsx OfflinePhotoMarkup.tsx',
  'Focused Drawpile bridge attempts retained; offline markup exercised in focused fixtures.',
  'Native Drawpile, cross-origin production integration and every recovery state require separate qualification.'],
 ['problems','Problem authoring and characteristics','CollaborativeProblemEditor.tsx SavedProblemDetails.tsx TopoProblemDetails.tsx',
  'Source controls inventoried; problem characteristics unit gate executed.',
  'Leases, grade/characteristic editing, media links and offline conflict recovery lack full current API browser proof.'],
 ['catalog','Catalog evidence and proposals','CatalogScoutingContextPanel.tsx',
  'Current ownership boundaries and source bindings reviewed.',
  'Real RockDB evidence/proposal acceptance and ambiguous acknowledgement recovery were not exercised.'],
 ['discovery','Candidate discovery and review','CandidatePlaceReview.tsx DiscoveryCandidateChoices.tsx DiscoveryNavigation.tsx DiscoveryProgressPanel.tsx PlaceDiscoverySource.tsx',
  'Production discovery surface observed; current icon/label policies and web tests reviewed.',
  'Every acceptance/rejection, candidate evidence and current API transition needs end-to-end UI proof.'],
 ['scan-queue','Manual scanning selections and live activity','ManualScanningSelectionsPanel.tsx ScanCellSelectionTools.tsx LiveDetectionActivity.tsx',
  'Real API queue pause/reload/resume, stale command rejection and viewer denial exercised in all three engines at two widths.',
  'Selection geometry, reorder, replay, cancel, work completion and all source failures still need full UI journeys.'],
 ['detectors','Detector qualification and feedback','ScannerDetectorsPanel.tsx DetectorReviewPanel.tsx ScannerRevisionHistory.tsx DiscoveryFeedbackSettings.tsx PointCloudEvidence.tsx',
  'Readiness controls and copy reviewed; missing scanner fixture corrected for supplemental assessment.',
  'Activation, benchmark upload, revision rollback and actual point-cloud evaluation not exercised through UI.'],
 ['notifications','Activity: attention, running work and scan completions','ActivityCenter.tsx',
  'Actual App mounts this component; retired planner resume route rejects with 409 in real API checks.',
  'Retained notification actions and current selection completion delivery need replacement/replay; older shell fixture used a dummy bell.'],
 ['offline-maps','Map download, import and lifecycle','NationalMapPackPanel.tsx DownloadLifecycle.tsx',
  'Production offline panel inspected; unnamed maximum-zoom input found.',
  'Large packs, quota exhaustion, interrupted download, retained pack migration, cold launch and map availability not fully qualified.'],
 ['offline-data','Offline protection, permits, queue and recovery','RockdevOfflinePanel.tsx RockdevOfflineQueue.tsx RockdevOfflineUnlock.tsx',
  'Focused permit/photo/replacement tests attempted across engines; production status presentation inspected.',
  'WebKit storage failure in this environment; actual iOS/Safari, expiry/revocation, device recovery and all sync conflict classes remain unqualified.'],
 ['data-admin','Data acquisition and refresh','ScanningDatasetsAdminPanel.tsx DgtAcquisitionPanel.tsx DatasetRefreshAdminPanel.tsx LandDatasetsAdminPanel.tsx',
  'Production admin surface observed; route assembly reviewed.',
  'Current API refresh/abort/retry, historical snapshots and long job progress not individually exercised through UI.'],
 ['provider-admin','Provider accounts and budgets','ProviderAccountsPanel.tsx Map3DBudgetPanel.tsx NationalDetectorAdminPanel.tsx',
  'Control/API inventory and source review only.',
  'Credential enrollment, provider failures, budget limits and every admin permission combination not browser qualified.'],
];
const fileToGroup=new Map();
const groups=definitions.map(([id,title,files,evidence,validationGap])=>{
  for(const file of files.split(' ')){assert(!fileToGroup.has(file),file);fileToGroup.set(file,id);}
  return {id,title,assessment:'source mapping; consult the current dated qualification report for runtime results',
    historicalAssessment:{date:'2026-10-17',evidence,validationGap},files:[],controlIds:[]};
});
const groupMap=new Map(groups.map(g=>[g.id,g])),controls=[];
for(const module of inventory.modules.filter(m=>m.reachable&&m.controls.length)){
  const groupId=fileToGroup.get(basename(module.path));assert(groupId,'Unassigned capability: '+module.path);
  const group=groupMap.get(groupId);group.files.push(module.path);
  module.controls.forEach((control,index)=>{const id=`${control.file}:${control.line}:${index}`;group.controlIds.push(id);
    controls.push({id,capability:groupId,file:control.file,line:control.line,component:control.component,
      runtimeVerification:'not individually certified; use group evidence and validation gap'});});
}
assert.equal(controls.length,inventory.summary.reachableControls);
await writeFile(output,JSON.stringify({schemaVersion:1,inventory:input,scope:'Statically import-reachable JSX handler sites, not an exhaustive dynamic DOM control count',
  individualControlPassRate:null,groups,controls,summary:{capabilities:groups.length,mappedHandlerSites:controls.length,unassigned:0}},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({capabilities:groups.length,mappedHandlerSites:controls.length}));
