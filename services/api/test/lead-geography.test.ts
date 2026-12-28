import {it,expect} from 'vitest';
import {groupLeadPoints,geographyRequest} from '../src/rockdev/lead-geography.js';

it('counts beyond a viewport and paginates only the chosen subdivision without duplicates',async()=>{
  const rows=Array.from({length:507},(_,i)=>({id:String(999-i),lng:-9.15,lat:38.7,kind:'cliff' as const}));
  rows.push({id:'001',lng:-8.5,lat:40,kind:'cliff'});
  const {groups,ids}=await groupLeadPoints(rows);
  expect(ids).toEqual([]);
  expect(groups.map(g=>[g.country,g.region,g.count])).toEqual([['country:PT','region:nuts:PT1A',507],['country:PT','region:nuts:PT19',1]]);
  const found:string[]=[];
  let cursor:string|null=null;
  do{
    const page=await groupLeadPoints(rows,'region:nuts:PT1A',cursor??undefined);
    found.push(...page.ids);
    cursor=page.next??null;
  }while(cursor);
  expect(found).toEqual(rows.slice(0,507).map(row=>row.id));
  expect(geographyRequest.safeParse({family:'other'}).success).toBe(false);
  expect(geographyRequest.safeParse({family:'terrain',branch:'*'}).success).toBe(false);
});
