import {
  MerginGeoPackageExtractionError,
  type MerginGeoPackageExtractor,
} from "./mergin-ce-2025-7-3-http-transport.js";
import {
  createRockdevFieldV1GeoPackageExtractor,
  ROCKDEV_FIELD_SCHEMA_V1,
  type RockdevFieldV1ExtractorOptions,
} from "./mergin-rockdev-field-v1-extractor.js";
import {
  createRockdevFieldV2GeoPackageExtractor,
  ROCKDEV_FIELD_SCHEMA_V2,
} from "./mergin-rockdev-field-v2-extractor.js";

/**
 * Selects an extractor only from the immutable schema version stored with the
 * registered project. GeoPackage contents never get to choose their parser.
 */
export function createRockdevFieldGeoPackageExtractor(
  options: RockdevFieldV1ExtractorOptions = {},
): MerginGeoPackageExtractor {
  const v1 = createRockdevFieldV1GeoPackageExtractor(options);
  const v2 = createRockdevFieldV2GeoPackageExtractor(options);
  return async (input) => {
    if (input.expectedFieldSchemaVersion === ROCKDEV_FIELD_SCHEMA_V1) return v1(input);
    if (input.expectedFieldSchemaVersion === ROCKDEV_FIELD_SCHEMA_V2) return v2(input);
    throw new MerginGeoPackageExtractionError("unsupported_field_schema");
  };
}
