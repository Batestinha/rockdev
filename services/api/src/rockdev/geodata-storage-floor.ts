import {statfs} from 'node:fs/promises';

/**
 * Managed geodata shares the hot SSD with every other app. The host's storage
 * contract stops all apps when that volume falls below 25% free (2026-11-08 19:17:
 * acquisition took it to 24.99% while still 460 GiB under its own budget). The
 * budget alone is therefore not a limit: a file is admitted only when the volume
 * keeps the floor (28% by default: the contract plus a margin for the other apps)
 * after this file and every reservation still being written.
 */
export const GEODATA_BUDGET_BYTES_DEFAULT=512*1024**3;
export const GEODATA_MINIMUM_FREE_FRACTION_DEFAULT=0.28;
export const GEODATA_FREE_SPACE_PATH_DEFAULT='/map-cache';

export interface GeodataStorageSettings {budgetBytes:number;minimumFreeFraction:number;path:string}
export interface VolumeSpace {totalBytes:number;availableBytes:number}

export function geodataStorageSettings(env:NodeJS.ProcessEnv=process.env):GeodataStorageSettings {
  const budget=env.ROCKDEV_GEODATA_BUDGET_BYTES===undefined?GEODATA_BUDGET_BYTES_DEFAULT:Number(env.ROCKDEV_GEODATA_BUDGET_BYTES);
  const fraction=env.ROCKDEV_GEODATA_MINIMUM_FREE_FRACTION===undefined?GEODATA_MINIMUM_FREE_FRACTION_DEFAULT:Number(env.ROCKDEV_GEODATA_MINIMUM_FREE_FRACTION);
  if(!Number.isSafeInteger(budget)||budget<0)throw new Error('ROCKDEV_GEODATA_BUDGET_BYTES must be a non-negative whole number of bytes');
  // Never below the host contract's 25%.
  if(!Number.isFinite(fraction)||fraction<0.25||fraction>=1)throw new Error('ROCKDEV_GEODATA_MINIMUM_FREE_FRACTION must be at least 0.25 and below 1');
  return {budgetBytes:budget,minimumFreeFraction:fraction,path:env.ROCKDEV_GEODATA_FREE_SPACE_PATH||GEODATA_FREE_SPACE_PATH_DEFAULT};
}

/** Bytes that must be freed before `incoming` may be admitted; 0 admits. */
export function geodataBytesRequired(input:{accountedBytes:number;incomingBytes:number;pendingBytes:number;space:VolumeSpace|null;settings:GeodataStorageSettings}):number {
  const {accountedBytes,incomingBytes,pendingBytes,space,settings}=input;
  const overBudget=Math.max(0,accountedBytes+incomingBytes-settings.budgetBytes);
  if(!incomingBytes)return overBudget;
  // Without a reading of the volume nothing new is admitted: guessing is how the floor was crossed.
  if(!space)return Math.max(overBudget,incomingBytes,1);
  const floor=Math.ceil(space.totalBytes*settings.minimumFreeFraction);
  const belowFloor=Math.max(0,floor+pendingBytes+incomingBytes-space.availableBytes);
  return Math.max(overBudget,belowFloor);
}

export async function readVolumeSpace(path:string):Promise<VolumeSpace|null> {
  try{const s=await statfs(path);return {totalBytes:s.blocks*s.bsize,availableBytes:s.bavail*s.bsize};}
  catch{return null;}
}
