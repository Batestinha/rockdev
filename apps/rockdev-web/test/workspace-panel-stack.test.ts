import {describe,expect,it} from "vitest";
import {HOME_PANEL,PANEL_STACK_LIMIT,panelBackLabel,panelKey,panelStackFromLocation,panelSurface,pushPanel,type PanelSnapshot} from "../src/workspace-panel-stack.js";

const place=(placeId:string,placeName?:string):PanelSnapshot=>({...HOME_PANEL,placeId,detailsOpen:true,...(placeName?{placeName}:{})});
const coordinate:PanelSnapshot={...HOME_PANEL,coordinate:[-9.1,38.4]};
const discovery:PanelSnapshot={...HOME_PANEL,workspace:'discovery',discoveryView:'candidates'};

describe("workspace panel stack", () => {
  it("names the single visible surface, with a mode only beneath it", () => {
    expect(panelSurface(HOME_PANEL)).toBeUndefined();
    expect(panelSurface(discovery)).toBe('discovery');
    expect(panelSurface({...discovery,candidateId:'c',detectorDetailsOpen:true})).toBe('candidate');
    expect(panelSurface({...coordinate,workspace:'discovery'})).toBe('coordinate');
    expect(panelSurface({...HOME_PANEL,placeId:'p',detailsOpen:false,createOpen:true})).toBe('create');
    expect(panelSurface({...HOME_PANEL,searching:true})).toBe('search');
  });

  it("pushes the covered surface and collapses reopening the same one", () => {
    expect(pushPanel([],HOME_PANEL,'mode:discovery')).toEqual([]);
    expect(pushPanel([],coordinate,'discovery')).toEqual([coordinate]);
    expect(pushPanel([coordinate],discovery,panelKey(discovery))).toEqual([coordinate]);
    expect(pushPanel([],place('a'),'place:a')).toEqual([]);
    expect(pushPanel([],place('a'),'place:b')).toEqual([place('a')]);
  });

  it("keeps a bounded history", () => {
    let stack:PanelSnapshot[]=[];
    for(let index=0;index<PANEL_STACK_LIMIT+10;index++)stack=pushPanel(stack,place(String(index)),'other');
    expect(stack).toHaveLength(PANEL_STACK_LIMIT);
    expect(stack.at(-1)?.placeId).toBe(String(PANEL_STACK_LIMIT+9));
  });

  it("returns from Discovery to the coordinate it covered", () => {
    const stack=pushPanel([],coordinate,'discovery');
    expect(panelSurface(stack.at(-1)!)).toBe('coordinate');
    expect(panelBackLabel(stack.at(-1)!).key).toBe('Back to coordinate details');
    expect(stack.slice(0,-1)).toEqual([]);
  });

  it("labels Back by what it returns to", () => {
    expect(panelBackLabel(place('a','Sector A'))).toEqual({key:'Back to {name}',name:'Sector A'});
    expect(panelBackLabel(place('a')).key).toBe('Previous object');
    expect(panelBackLabel(discovery).key).toBe('Back to Discovery');
    expect(panelBackLabel({...HOME_PANEL,taskPanel:'work'}).key).toBe('Back to My work');
    expect(panelBackLabel({...HOME_PANEL,searching:true}).key).toBe('Back to results');
  });

  it("rebuilds a deep link to a selection inside a mode one step deep", () => {
    expect(panelStackFromLocation({panel:'discovery',candidate:'c'})).toEqual([{...HOME_PANEL,workspace:'discovery'}]);
    expect(panelStackFromLocation({panel:'work',place:'p'})).toEqual([{...HOME_PANEL,taskPanel:'work'}]);
    expect(panelStackFromLocation({panel:'discovery'})).toEqual([]);
    expect(panelStackFromLocation({panel:'paths',place:'p'})).toEqual([]);
    expect(panelStackFromLocation({panel:null,place:'p'})).toEqual([]);
  });
});

it('keeps Sources, its selected source, and the proposal in the regular panel history',()=>{
  const source='aab00000-0000-4000-8000-000000000001',proposal='aab00000-0000-4000-8000-000000000002';
  const history=panelStackFromLocation({panel:'imports',imports:{source,proposal,search:'Cabo',tab:'proposals',page:25}});
  expect(history.map(panelKey)).toEqual(['task:imports','task:imports/'+source]);
  expect(panelBackLabel(history[1]!)).toEqual({key:'Back to source'});
  expect(history[0]?.imports?.search).toBe('Cabo');
  expect(history[1]?.imports?.page).toBe(25);
});
