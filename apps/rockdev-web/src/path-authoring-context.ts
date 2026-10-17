import {createContext} from 'react';
import type {PathSource,ApproachNetworkBindingSchema,RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import type {MapLocationService} from './map-location-service.js';
export const PathAuthoringContext=createContext<{source:PathSource;sources?:PathSource[];network?:z.infer<typeof ApproachNetworkBindingSchema>|null;catalog?:RockdevMapCatalog;location?:MapLocationService}>({
  source:{sourceId:'unknown',edition:'unknown',kind:'UNKNOWN',permission:'UNKNOWN',recordedAt:new Date(0).toISOString()},
});
