import {describe,it,expect} from 'vitest';
import {followOwnerBoulder,FOLLOW_CANDIDATES_SQL} from '../src/rockdev/climbing-render-sync.js';

/** Arco da Aroeira (2026-11-20): the owner archived the cliff and its four placeholder routes; every live route drawn on
 * its two photos is on the cliff "Arco". The archived routes still named the old cliff, so the photos never followed and
 * the render failed "Invalid topo owner" every pass. An archived problem has no say in where its photo goes. A read-only
 * run of both queries on live data (11-20) found exactly this one place and its two photos, and nothing else. */
describe('archived problems do not hold a photo on a retired place',()=>{
  it('excludes archived problems from the follow candidates and from the per-photo decision',async()=>{
    expect(FOLLOW_CANDIDATES_SQL).toMatch(/problem\.record->>'stage'<>'ARCHIVED'/u);
    let follow='';
    const c={query:async(sql:string)=>{if(sql.includes('FROM rockdev.climbing_media_bindings binding'))follow=sql;return {rows:[],rowCount:0};}};
    expect(await followOwnerBoulder(c,'retired-cliff')).toBe(0);
    // Lines whose problem the owner archived are left out; a line with no owner problem still keeps the photo in place.
    expect(follow).toMatch(/AND \(problem\.id IS NULL OR problem\.record->>'stage'<>'ARCHIVED'\)/u);
    expect(follow).toMatch(/bool_and\(parent IS NOT NULL\)/u);
  });
});
