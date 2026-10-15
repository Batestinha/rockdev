import type {RockdevGeospatialDeploymentV4} from '@topomare/rockdev-contracts';
export function retireLocalMapRasters(input:unknown,now?:string):{
  manifest:RockdevGeospatialDeploymentV4;
  retiredFiles:RockdevGeospatialDeploymentV4['artifacts'];
};
