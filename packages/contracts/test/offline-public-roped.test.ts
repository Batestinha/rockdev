import {expect,it} from 'vitest';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {ropedCapturePermissions} from '../src/rockdev-offline-roped.js';

it('permits public offline cliff and route creation with the same permissions as online creation',()=>{
  for(const kind of ['CLIFF','ROUTE'] as const){
    const record=ropedCreationRecord('climb:fixture',kind,'parent:fixture','Climb');
    expect(record.visibility).toBe('PUBLIC');
    expect(ropedCapturePermissions({mutationId:'11111111-1111-4111-8111-111111111111',commands:[{operation:'CREATE',record}]},[]))
      .toEqual(kind==='CLIFF'?['rockdev.location.create','rockdev.view']:['rockdev.topo.draw','rockdev.view']);
  }
});
