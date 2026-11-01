import {describe,expect,it} from 'vitest';
import {coordinateGeographicEntry,parseCoordinateQuery} from '@topomare/rockexplorer';
import {GeographicSearchEntrySchema} from '@topomare/rockdev-contracts';
import {coordinateSearchEntry,geographicResultContext} from '../src/PlaceSearchResults.js';

describe('typed coordinates in Rockdev search',()=>{
  it('become a schema-valid geographic entry that is not presented as OpenStreetMap',()=>{
    const entry=coordinateSearchEntry(coordinateGeographicEntry(parseCoordinateQuery(`38°43'20.3"N 9°08'21.5"W`)!));
    expect(GeographicSearchEntrySchema.parse(entry)).toEqual(entry);
    expect(entry.location.coordinates[0]).toBeCloseTo(-9.139306,5);expect(entry.location.coordinates[1]).toBeCloseTo(38.722306,5);
    expect(geographicResultContext(entry)).toBe('Typed coordinates · latitude, longitude');
  });
});
