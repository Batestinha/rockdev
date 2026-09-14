#!/usr/bin/env node
/** Read-only, bounded LNEG acquisition. Outputs a reviewable atomic import packet;
 * it never writes a database or depends on live LNEG during detector inference. */
import { createHash } from 'node:crypto';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessGeologicalMapUnit, ROCKDEV_GEOLOGY_REFERENCE_VERSION } from '../packages/contracts/dist/rockdev-geology.js';

const metadata = uuid => `https://sig.lneg.pt/metadados/catalog/search/resource/details.page?uuid=${uuid}`;
export const SOURCES = {
  CGP1M: { layer: 3, scale: 1_000_000, revision: '2023-12-31', metadataUrl: metadata('653d668d-f8f9-4f4d-87e2-23a09fbdc26c') },
  CGP50k: { layer: 2, scale: 50_000, revision: '2025-10-01', metadataUrl: metadata('23ffa8e0-5e40-4479-bb19-671ac85dca7e') },
  CGP200k: { layer: 4, scale: 200_000, revision: '2025-03-20', metadataUrl: metadata('b2e7fda4-38a7-4d3e-bc35-f0c5050e5578') },
};
const sha = b => createHash('sha256').update(b).digest('hex');
const MAXIMUM_PACKET_BYTES = 32*1024**2;

export async function fetchBounded(url, maximum = 16*1024**2, fetcher = fetch) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !['inspire.lneg.pt', 'sig.lneg.pt'].includes(parsed.hostname) || parsed.username || parsed.password)
    throw new Error('Geology acquisition requires the reviewed official HTTPS origin');
  const response = await fetcher(parsed, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body) throw new Error(`LNEG returned HTTP ${response.status}`);
  if (Number(response.headers.get('content-length') ?? 0) > maximum) throw new Error('LNEG response exceeds byte bound');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maximum) { await response.body.cancel().catch(() => {}); throw new Error('LNEG response exceeded streaming byte bound'); }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  return { bytes, receipt: { url: String(parsed), sha256: sha(bytes), byteSize: size } };
}

function property(properties, suffix) {
  return Object.entries(properties).find(([key]) => key.split('.').at(-1) === suffix)?.[1] ?? null;
}
function validateGeometry(geometry) {
  if (!geometry || !['Polygon', 'MultiPolygon'].includes(geometry.type)) throw new Error('Expected geological polygon');
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  let vertices = 0;
  for (const rings of polygons) for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))) throw new Error('Unclosed geological ring');
    for (const coordinate of ring) {
      vertices++;
      if (vertices > 250_000 || !Array.isArray(coordinate) || coordinate.length !== 2 || !Number.isFinite(coordinate[0]) ||
          !Number.isFinite(coordinate[1]) || Math.abs(coordinate[0]) > 180 || Math.abs(coordinate[1]) > 90)
        throw new Error('Geological geometry exceeds coordinate bound');
    }
  }
  if (!vertices) throw new Error('Empty geological polygon');
}

export async function acquire(product, bounds, fetcher = fetch) {
  const definition = SOURCES[product];
  if (!definition || !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) ||
      !(bounds[0] < bounds[2] && bounds[1] < bounds[3]) || bounds[0] < -32 || bounds[2] > -6 || bounds[1] < 29 || bounds[3] > 43)
    throw new Error('Choose reviewed product and a bounded Portugal extent');
  const base = `https://inspire.lneg.pt/arcgis/rest/services/CartografiaGeologica/${product}/MapServer/${definition.layer}`;
  const receipts = [];
  const get = async params => {
    const item = await fetchBounded(`${base}/query?${new URLSearchParams(params)}`, 16*1024**2, fetcher);
    receipts.push(item.receipt);
    const document = JSON.parse(item.bytes);
    if (document.error) throw new Error(`LNEG query failed: ${document.error.message ?? 'unknown error'}`);
    return document;
  };
  const rights = await fetchBounded(definition.metadataUrl, 2*1024**2, fetcher);
  // These harmonized products were reviewed as CC BY 4.0. If metadata changes,
  // do not silently substitute the older raster product's non-commercial terms.
  if (!/creativecommons\.org\/licenses\/by\/4\.0/u.test(rights.bytes.toString('utf8')))
    throw new Error('Current LNEG metadata no longer confirms the reviewed CC BY 4.0 licence');
  receipts.push(rights.receipt);
  const ids = await get({ f: 'json', where: '1=1', returnIdsOnly: 'true', geometry: bounds.join(','),
    geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' });
  // ArcGIS encodes a successful empty spatial ID query as objectIds:null.
  const objectIds = ids.objectIds === null ? [] : ids.objectIds;
  if (!Array.isArray(objectIds) || objectIds.length > 50_000 || !objectIds.every(Number.isSafeInteger))
    throw new Error('Geological ID query exceeds feature bound');
  const expected = [...new Set(objectIds)].sort((a,b) => a-b);
  const features = [];
  for (let offset=0; offset<expected.length; offset+=100) {
    const pageIds = expected.slice(offset, offset+100);
    const page = await get({ f: 'geojson', objectIds: pageIds.join(','), outFields: '*', outSR: '4326', returnGeometry: 'true' });
    if (page.type !== 'FeatureCollection' || !Array.isArray(page.features) || page.features.length !== pageIds.length || page.exceededTransferLimit)
      throw new Error('Incomplete or truncated geological page; snapshot cannot activate');
    const returned = new Set();
    for (const feature of page.features) {
      validateGeometry(feature.geometry);
      const id = Number(feature.id ?? property(feature.properties, 'OBJECTID'));
      if (!pageIds.includes(id) || returned.has(id)) throw new Error('Duplicate or unexpected geological feature identity');
      returned.add(id);
      features.push({ id, geometry: feature.geometry, original: feature.properties });
    }
    if (Buffer.byteLength(JSON.stringify(features)) > MAXIMUM_PACKET_BYTES) throw new Error('Choose a smaller geological acquisition extent');
  }
  const sourceSha256 = sha(JSON.stringify({ product, bounds, revision: definition.revision, receipts }));
  const coverageKey = sha(JSON.stringify(bounds)).slice(0,16);
  const sourceId = `lneg-${product.toLowerCase()}-${coverageKey}`;
  const packet = {
    snapshotId: `${sourceId}-${sourceSha256.slice(0,20)}`, sourceId, sourceVersion: `${definition.revision}-${sourceSha256.slice(0,12)}`,
    sourceSha256, metadata: { productId: `lneg-${product.toLowerCase()}`, referenceVersion: ROCKDEV_GEOLOGY_REFERENCE_VERSION, sourceUrl: base, metadataUrl: definition.metadataUrl,
      scaleDenominator: definition.scale, mappingFrame: 'SOURCE_DECLARED_PER_UNIT', sourceRevision: definition.revision,
      license: 'CC-BY-4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/', attribution: 'Laboratório Nacional de Energia e Geologia, I.P. (LNEG)',
      acquiredAt: new Date().toISOString(), bounds, pageReceipts: receipts, featureCount: features.length,
      limitations: ['Map units do not establish individual object material.', 'A representative lithology is not exhaustive.',
        ...(features.length ? [] : ['No vector features intersect the requested coverage.'])] },
    units: features.map(feature => {
      const unitId = `${product}:${feature.id}`;
      const unitName = String(property(feature.original, 'featureName') ?? '');
      const representativeLithology = String(property(feature.original, 'representativeLithology_label') ?? '');
      return { unitId, geometry: feature.geometry, properties: { original: feature.original, normalized: {
        unitName, representativeLithology, mappingFrame: property(feature.original, 'mappingFrame_label'), localId: property(feature.original, 'id_localId') },
        assessment: assessGeologicalMapUnit({unitId, sourceId, sourceSha256, description: unitName, representativeLithology, scaleDenominator: definition.scale}) } };
    }),
  };
  if (Buffer.byteLength(JSON.stringify(packet)) > MAXIMUM_PACKET_BYTES) throw new Error('Geological packet exceeds byte bound');
  return packet;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 6) throw new Error('Usage: acquire-geological-context.mjs PRODUCT WEST SOUTH EAST NORTH OUTPUT.json');
  const packet = await acquire(args[0], args.slice(1,5).map(Number));
  const path = resolve(args[5]); await mkdir(dirname(path), {recursive:true});
  await writeFile(path+'.partial', JSON.stringify(packet)); await rename(path+'.partial', path);
  process.stdout.write(JSON.stringify({snapshotId:packet.snapshotId,units:packet.units.length,output:path})+'\n');
}
