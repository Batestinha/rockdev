import test from 'node:test'
import assert from 'node:assert/strict'
import {around, bytes, declarationOf, draftOf, emptyDraft, fileParts, keyOf, sketch, uploadName, uploadNames} from '../src/dataset-registration.ts'

test('a file is sent under a name every proxy reads the same way', () => {
  assert.equal(uploadName('Geología del valle (2024).GeoJSON'), 'Geologia-del-valle-2024.geojson')
  assert.equal(uploadName('../../etc/passwd'), 'etc-passwd')
  assert.equal(uploadName('.hidden.las'), 'hidden.las')
  assert.equal(uploadName('tile..one.las'), 'tile.one.las')
  assert.equal(uploadName('データ.tif'), 'file.tif')
  assert.equal(uploadName('a.las', new Set(['a.las','a-2.las'])), 'a-3.las')
  for (const name of ['Geología del valle (2024).GeoJSON','..','%2e%2e%2fx.shp','a b c.KML','x'.repeat(400) + '.gpkg'])
    assert.match(uploadName(name), /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/)
  // The parts of one shapefile keep one stem, also when another file wanted the same name.
  assert.deepEqual(uploadNames(['Carta geológica.shp','Carta geológica.dbf','Carta geológica.prj','Carta-geologica.shp','notes.csv']),
    ['Carta-geologica.shp','Carta-geologica.dbf','Carta-geologica.prj','Carta-geologica-2.shp','notes.csv'])
})

test('a file is cut into parts that resume where the catalogue stopped', () => {
  assert.deepEqual(fileParts(10,0,4), [{offset:0,end:4,final:false},{offset:4,end:8,final:false},{offset:8,end:10,final:true}])
  assert.deepEqual(fileParts(10,8,4), [{offset:8,end:10,final:true}])
  assert.deepEqual(fileParts(8,0,4), [{offset:0,end:4,final:false},{offset:4,end:8,final:true}])
  assert.deepEqual(fileParts(0), [{offset:0,end:0,final:true}])
  assert.deepEqual(fileParts(10,10,4), [])
  assert.throws(() => fileParts(10,11))
})

test('a draft becomes a declaration without guessing what was left empty', () => {
  const draft = {...emptyDraft(), key:'geologia', title:' Geología ', crs:'epsg:25830', licence:'CC BY 4.0', attribution:'IGME',
    idField:'COD', rules:[{field:'COD',values:'GR; QZ',class:'GEOLOGY_UNIT',suitability:'FAVOURABLE'},{field:'',values:'x',class:'CLIFF',suitability:''}]}
  const vector = declarationOf(draft,'SHAPEFILE',['geology-interpretation'])
  assert.deepEqual(vector, {key:'geologia', title:'Geología', crs:'EPSG:25830', vertical:{unit:'UNKNOWN',datum:null,system:null}, resolutionMetres:null, acquired:null,
    mapping:{layer:null, fields:{id:'COD',name:null,longitude:null,latitude:null}, rules:[{field:'COD',equals:['GR','QZ'],class:'GEOLOGY_UNIT',suitability:'FAVOURABLE'}]},
    rights:{licence:'CC BY 4.0',attribution:'IGME',sourceUrl:null,processingAllowed:false,offlineAllowed:false,redistributionAllowed:false}, detectors:['geology-interpretation']})
  const cloud = declarationOf({...draft, crs:'', verticalUnit:'foot', ground:'2 9', ignore:'7,18,300,x', resolution:'0,5'},'LAS')
  assert.equal(cloud.crs, null)
  assert.deepEqual(cloud.mapping, {layer:null, fields:{}, rules:[], points:{ground:[2,9],ignore:[7,18]}})
  assert.equal(cloud.resolutionMetres, .5)
  const raster = declarationOf({...draft, noData:'-9999', scale:'0.1'},'GEOTIFF')
  assert.deepEqual(raster.mapping.raster, {band:1,scale:.1,offset:0,noData:-9999})
  assert.deepEqual(declarationOf({...draft, noData:''},'ASCII_GRID').mapping.raster, {band:1,scale:1,offset:0,noData:null})
})

test('a draft is restored from the stored declaration, or else from what the inspection suggests', () => {
  const suggestion = {key:'geologia', title:'geologia', crs:'EPSG:25830', vertical:{unit:'UNKNOWN',datum:null}, resolutionMetres:2,
    mapping:{layer:null, fields:{id:null,name:'NOMBRE'}, raster:{noData:-9999}}}
  const suggested = draftOf(null,suggestion,{title:'Geología local',licence:'CC BY 4.0'})
  assert.equal(suggested.title, 'Geología local'); assert.equal(suggested.nameField, 'NOMBRE'); assert.equal(suggested.noData, '-9999')
  assert.equal(suggested.resolution, '2'); assert.equal(suggested.licence, 'CC BY 4.0'); assert.equal(suggested.processing, false)
  const stored = declarationOf({...suggested, key:'geologia-local', attribution:'IGME', processing:true, rules:[{field:'COD',values:'GR',class:'CLIFF',suitability:''}]},'SHAPEFILE')
  const restored = draftOf(stored,suggestion)
  assert.deepEqual(declarationOf(restored,'SHAPEFILE'), stored)
  assert.equal(keyOf('Geología local 2024'), 'geologia-local-2024'); assert.equal(keyOf('2024 tiles'), 'd-2024-tiles'); assert.equal(keyOf('!'), 'dataset-1')
})

test('features are placed on a sketch of their region in proportion', () => {
  const s = sketch([-4,39,-3,40],320,320)
  assert.equal(s.height, 320); assert.ok(s.width > 235 && s.width < 255, String(s.width))
  assert.deepEqual(s.point([-4,40]), [0,0]); assert.deepEqual(s.point([-3,39]), [s.point([-3,39])[0],320])
  assert.equal(s.draw({type:'Polygon',coordinates:[[[-4,40],[-3,40],[-3,39],[-4,40]]]}).path, `M0 0L${s.point([-3,40]).join(' ')}L${s.point([-3,39]).join(' ')}L0 0Z`)
  assert.deepEqual(s.draw({type:'GeometryCollection',geometries:[{type:'Point',coordinates:[-4,40]},{type:'LineString',coordinates:[[-4,40],[-4,39]]}]}), {path:'M0 0L0 320',points:[[0,0]]})
  assert.deepEqual(s.draw({type:'Unknown'}), {path:'',points:[]})
  assert.deepEqual(around([-4,39,-3,40],[-3.5,38,-2,39.5]), [-4,38,-2,40]); assert.equal(around(null,undefined), null); assert.deepEqual(around(null,[1,2,3,4]), [1,2,3,4])
  assert.equal(bytes(1536,'en'), '1.5 kB'); assert.equal(bytes(12,'en'), '12 B'); assert.equal(bytes(3_400_000_000,'en'), '3.4 GB')
})

test('only what the source states is kept at the start, and a resumed draft is filled where it was left open', async () => {
  const {statedDraft, resumedDraft, declarationOf} = await import('../src/dataset-registration.ts')
  const identity = {title:'Relieve', key:'relieve', licence:'CC0', attribution:'Fixture', sourceUrl:''}
  // A source that states nothing: no coordinate system and no height unit are invented for it.
  const silent = declarationOf(statedDraft(identity, {crs:{declared:null}, vertical:null}), 'ASCII_GRID')
  assert.equal(silent.crs, null)
  assert.deepEqual(silent.vertical, {unit:'UNKNOWN', datum:null, system:null})
  assert.deepEqual(silent.rights, {licence:'CC0', attribution:'Fixture', sourceUrl:null, processingAllowed:false, offlineAllowed:false, redistributionAllowed:false})
  const stated = declarationOf(statedDraft(identity, {crs:{declared:'EPSG:25830'}, vertical:{unit:'metre', datum:'Alicante'}}), 'GEOTIFF')
  assert.equal(stated.crs, 'EPSG:25830')
  assert.deepEqual(stated.vertical, {unit:'metre', datum:'Alicante', system:null})

  const suggestion = {key:'relieve', title:'relieve', crs:'EPSG:4326', resolutionMetres:5, mapping:{fields:{id:'ref', name:'nombre'}, raster:{noData:-9999}}}
  const resumed = resumedDraft(silent, suggestion)
  // Suggested fields and values fill what is open; the coordinate system stays as the administrator left it.
  assert.deepEqual([resumed.idField, resumed.nameField, resumed.resolution, resumed.noData], ['ref', 'nombre', '5', '-9999'])
  assert.equal(resumed.crs, '')
  assert.equal(resumed.title, 'Relieve')
  // What was already answered is not replaced by a suggestion.
  const answered = resumedDraft({...silent, resolutionMetres:2, mapping:{fields:{id:'codigo'}, raster:{noData:0}}}, suggestion)
  assert.deepEqual([answered.idField, answered.resolution, answered.noData], ['codigo', '2', '0'])
})
