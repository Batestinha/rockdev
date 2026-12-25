import {describe,expect,it} from 'vitest';
import {assessLead,type LeadAssessmentInput} from './rockdev-lead-assessment.js';
import {LeadFindingRequestSchema,LeadQuerySchema,LeadReportRequestSchema} from './rockdev-leads.js';

const lidar={kind:'DETECTION' as const,source:'LIDAR_SCANNER',detector:'POINT_CLOUD_V1',currency:'CURRENT',score:0.51,target:'BOULDER' as const,primary:true,qualified:true,
  summary:{metrics:{heightMetres:2.967,areaSquareMetres:15.94,faceSlopeDegrees:55.8},measurementStatus:{height:'ESTIMATED',extent:'RESOLVED',base:'UNRESOLVED'},
    reviewFlags:['POINT_CLOUD_PROVISIONAL'],geology:{coverage:'COVERED',lithologies:['granite'],contexts:['CONDITIONAL']}}};
const osm={kind:'IMPORT' as const,source:'OSM_FEATURES',detector:'OSM_FEATURES',currency:'CURRENT',score:0.35,target:'BOULDER' as const,qualified:true,
  summary:{label:'Rocha',geology:{coverage:'COVERED',lithologies:['granite']}}};
const base:LeadAssessmentInput={target:'BOULDER',scope:'OBJECT',areaType:null,detectorScore:0.51,excluded:false,exclusionReasons:[],
  uncertaintyMetres:null,nearestPlaceMetres:1200,knownPlaces:true,evidence:[lidar],findings:[]};

describe('lead assessment',()=>{
  it('reads a detection: size from its measurements, every gap named, nothing about access',()=>{
    const a=assessLead(base);
    expect(a.existence).toEqual({confidence:0.51,basis:'DETECTOR',explanation:['QUALIFIED_DETECTOR_SCORE']});
    expect(a.dimensions.heightMetres).toEqual({value:2.967,status:'ESTIMATED',source:'LIDAR_SCANNER:POINT_CLOUD_V1'});
    expect(a.dimensions.areaSquareMetres.status).toBe('MEASURED');
    expect(a.geology).toMatchObject({lithologies:['granite'],suitability:'CONDITIONAL'});
    expect(a.accessibility).toEqual({value:null,explanation:['NO_APPROACH_INFORMATION']});
    expect(a.unknown).toEqual(['accessibility','position']);
    expect(a.novelty).toMatchObject({value:0.6,nearestKnownPlaceMetres:1200});
    expect(a.climbability.value).toBeCloseTo(0.44,2);
    expect(a.ranking.assumed).toEqual([]);
    expect(a.ranking.default!).toBeLessThan(a.ranking.potential!);
    expect(assessLead(base)).toEqual(a);
  });
  it('states what an imported map feature cannot tell instead of guessing it',()=>{
    const a=assessLead({...base,detectorScore:0.35,evidence:[osm]});
    expect(a.existence.basis).toBe('SOURCE');
    expect(a.dimensions.heightMetres).toEqual({value:null,status:'UNKNOWN',source:null});
    expect(a.climbability).toEqual({value:null,explanation:['HEIGHT_UNKNOWN']});
    expect(a.geology.suitability).toBe('UNKNOWN');
    expect(a.unknown).toEqual(['height','area','slope','geology','climbability','accessibility','position']);
    expect(a.ranking.assumed).toEqual(['CLIMBABILITY_NEUTRAL']);
    expect(a.evidence.uncertainty).toBeCloseTo(7/9,3);
  });
  it('lets a visit outweigh the detector either way, and a remote look count for less',()=>{
    const at=(determination:string,method:string)=>assessLead({...base,findings:[{determination,method,observedAt:'2026-12-01T10:00:00Z'}]}).existence;
    expect(at('PRESENT','FIELD')).toMatchObject({confidence:0.97,basis:'FIELD_FINDING'});
    expect(at('ABSENT','FIELD')).toMatchObject({confidence:0.03,basis:'FIELD_FINDING'});
    expect(at('PRESENT','IMAGERY')).toMatchObject({confidence:0.85,basis:'REMOTE_FINDING'});
    // An inconclusive or inaccessible visit changes nothing about existence.
    expect(at('INCONCLUSIVE','FIELD')).toMatchObject({confidence:0.51,basis:'DETECTOR'});
    expect(at('INACCESSIBLE','FIELD')).toMatchObject({confidence:0.51,basis:'DETECTOR'});
  });
  it('combines independent sources, ignores evidence no longer in use, and eases uncertainty with support',()=>{
    const both=assessLead({...base,detectorScore:null,evidence:[lidar,osm]});
    expect(both.existence).toMatchObject({confidence:round(1-0.49*0.65),explanation:['INDEPENDENT_SOURCES_COMBINED']});
    expect(both.evidence).toMatchObject({independentSources:2,current:2});
    expect(both.evidence.uncertainty).toBeLessThan(assessLead({...base,detectorScore:null}).evidence.uncertainty);
    const stale=assessLead({...base,detectorScore:null,evidence:[{...lidar,currency:'SUPERSEDED'}]});
    expect(stale.existence).toEqual({confidence:null,basis:'NONE',explanation:['NO_EVIDENCE_IN_USE']});
    expect(stale.ranking).toMatchObject({potential:null,default:null,explanation:['EXISTENCE_UNKNOWN_NOT_RANKED']});
    expect(stale.geology.lithologies).toEqual(['granite']);
  });
  it('ranks an area by confidence and novelty without inventing a quality, and an excluded lead last',()=>{
    const area=assessLead({...base,scope:'AREA',areaType:'ROCKFALL_RECEIVING'});
    expect(area.climbability).toEqual({value:null,explanation:['AREAS_HOLD_OBJECTS_NOT_YET_FOUND']});
    expect(area.ranking.assumed).toEqual(['AREA_QUALITY_NEUTRAL']);
    expect(assessLead({...base,excluded:true,exclusionReasons:['MAPPED_SETTLEMENT:abc:1']})).toMatchObject({ranking:{default:0},classification:{explanation:['EVIDENCE_AGREES_ON_TARGET','MAPPED_SETTLEMENT']}});
  });
  it('treats a very close known place as a question, never as the same object',()=>{
    expect(assessLead({...base,nearestPlaceMetres:8}).novelty.explanation).toEqual(['KNOWN_PLACE_VERY_CLOSE_NOT_ASSUMED_SAME']);
    expect(assessLead({...base,nearestPlaceMetres:null,knownPlaces:false}).novelty).toMatchObject({value:1,explanation:['NO_KNOWN_CLIMBING_RECORDED']});
  });
  it('adds a report and an unqualified source to the qualified score instead of replacing it',()=>{
    const report={kind:'REPORT' as const,source:'HUMAN_REPORT',detector:null,currency:'CURRENT',score:null,target:'BOULDER' as const,summary:{certainty:'SEEN'}};
    expect(assessLead({...base,evidence:[lidar,report]}).existence).toEqual({confidence:round(1-0.49*0.2),basis:'DETECTOR',explanation:['INDEPENDENT_SOURCES_COMBINED']});
    expect(assessLead({...base,evidence:[lidar,{...osm,qualified:false}]}).existence.confidence).toBe(round(1-0.49*0.65));
    expect(assessLead({...base,evidence:[lidar,osm]}).existence.confidence).toBe(0.51);
  });
  it('takes a report at the reporter\'s word and no further',()=>{
    const report=(certainty:string)=>assessLead({...base,detectorScore:null,evidence:[{kind:'REPORT',source:'HUMAN_REPORT',detector:null,currency:'CURRENT',score:null,target:'BOULDER',summary:{certainty}}]}).existence;
    expect(report('SEEN')).toMatchObject({confidence:0.8,basis:'REPORT'});
    expect(report('SUSPECTED')).toMatchObject({confidence:0.4,basis:'REPORT'});
  });
});
const round=(value:number)=>Math.round(value*1e4)/1e4;

describe('lead requests',()=>{
  const id='3b0a0a52-3f0e-4c58-9a35-0b7d6f0e5c11';
  it('hides busted, resolved, excluded and superseded leads unless each is asked for',()=>{
    expect(LeadQuerySchema.parse({west:'-9',south:'38',east:'-8',north:'39'})).toMatchObject({busted:false,resolved:false,excluded:false,superseded:false,sort:'DEFAULT',limit:100});
    expect(LeadQuerySchema.parse({west:'-9',south:'38',east:'-8',north:'39',busted:'true',sources:'OSM_FEATURES,LIDAR_SCANNER'})).toMatchObject({busted:true,sources:['OSM_FEATURES','LIDAR_SCANNER']});
    expect(LeadQuerySchema.safeParse({west:'-9',south:'38',east:'-8',north:'39',sort:'DISTANCE'}).success).toBe(false);
    expect(LeadQuerySchema.safeParse({west:'-9',south:'39',east:'-8',north:'38'}).success).toBe(false);
  });
  it('requires a boundary for an area report and the right target for a wrong one',()=>{
    const point={type:'Point',coordinates:[-8.5,40]};
    expect(LeadReportRequestSchema.safeParse({mutationId:id,target:'BOULDER',scope:'AREA',geometry:point,uncertaintyMetres:null,certainty:'SUSPECTED'}).success).toBe(false);
    expect(LeadReportRequestSchema.safeParse({mutationId:id,target:'BOULDER',scope:'OBJECT',geometry:point,uncertaintyMetres:15,certainty:'SEEN'}).success).toBe(true);
    expect(LeadFindingRequestSchema.safeParse({mutationId:id,determination:'WRONG_TARGET',method:'FIELD'}).success).toBe(false);
    expect(LeadFindingRequestSchema.safeParse({mutationId:id,determination:'INCONCLUSIVE',method:'FIELD'}).success).toBe(true);
    expect(LeadFindingRequestSchema.safeParse({mutationId:id,determination:'PRESENT',method:'PLACE_STAGE'}).success).toBe(false);
  });
});
