import {describe,it,expect} from 'vitest';
import type {RockdevEditorLaunchResponse} from '@topomare/rockdev-contracts';
import {trustedDrawpileFrameEvent,validateDrawpileScopedLaunch} from '../src/drawpile-workflow-bridge.js';
import {isolatedAppResponse} from '../src/service-worker-isolation.js';
const workflowId='11111111-1111-4111-8111-111111111111',launchId='22222222-2222-4222-8222-222222222222',problemId='33333333-3333-4333-8333-333333333333';
describe('retained scoped drawing bridge',()=>{
  it('rejects foreign, extra, mismatched and previous-target frame events',()=>{
    const frame={} as Window,data={schemaVersion:1,contract:'topomare.rockdev.drawpile-bridge.v1',type:'CANVAS_READY',workflowId,launchId,problemId};
    const event={source:frame,origin:'https://rockdevdraw.topomare.de',data};
    expect(trustedDrawpileFrameEvent(event,frame,workflowId,{launchId,problemId})?.type).toBe('CANVAS_READY');
    for(const changed of [{...event,source:{} as Window},{...event,origin:'https://rockdevdraw.topomare.de.attacker.example'},
      {...event,data:{...data,extra:true}},{...event,data:{...data,workflowId:launchId}},
      {...event,data:{...data,launchId:problemId}},{...event,data:{...data,problemId:launchId}}])
      expect(trustedDrawpileFrameEvent(changed,frame,workflowId,{launchId,problemId})).toBeUndefined();
    expect(trustedDrawpileFrameEvent(event,frame,workflowId,{launchId:problemId,problemId})).toBeUndefined();
    expect(trustedDrawpileFrameEvent(event,frame,workflowId)).toBeUndefined();
    const fatal={...event,data:{...data,type:'FATAL_ERROR',message:'Native application exited'}};
    expect(trustedDrawpileFrameEvent(fatal,frame,workflowId,{launchId,problemId})?.type).toBe('FATAL_ERROR');
    expect(trustedDrawpileFrameEvent(fatal,frame,workflowId,{launchId:problemId,problemId})).toBeUndefined();
  });
  it('accepts only the original native URL and matching scope identities',()=>{
    const launch={launchId,problemId,editorUrl:`https://rockdevdraw.topomare.de/?session=01j5a7b8c9d0e1f2g3h4jkmnpq&launch=${launchId}&problem=${problemId}&code=R0001&layer=257`} as RockdevEditorLaunchResponse;
    expect(validateDrawpileScopedLaunch(launch)).toBe(launch);
    for(const editorUrl of [launch.editorUrl.replace('https://','https://user:password@'),`${launch.editorUrl}&host=attacker.example`,`${launch.editorUrl}#fragment`,launch.editorUrl.replace('layer=257','layer=8388608')])
      expect(()=>validateDrawpileScopedLaunch({...launch,editorUrl})).toThrow('scoped native target');
  });
  it('preserves a cached shell’s bytes and policy while discarding transport encoding metadata',async()=>{
    const response=isolatedAppResponse(new Response('<p>Cached app</p>',{headers:{'Content-Type':'text/html','Content-Length':'400','Content-Encoding':'gzip','Cache-Control':'no-store'}}));
    expect(await response.text()).toBe('<p>Cached app</p>');expect(response.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(response.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');expect(response.headers.get('Permissions-Policy')).toContain('https://rockdevdraw.topomare.de');
    expect(response.headers.get('Content-Encoding')).toBeNull();expect(response.headers.get('Content-Length')).toBeNull();expect(response.headers.get('Cache-Control')).toBe('no-store');
  });
});
