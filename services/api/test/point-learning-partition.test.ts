import {describe,expect,it} from 'vitest';
import {areaFitsPointLearningGroup,pointFeedbackPartition,POINT_LEARNING_GROUP_METRES as G} from '../src/rockdev/discovery-point-learning.js';

const centre=(gx:number,gy:number)=>pointFeedbackPartition((gx+.5)*G,(gy+.5)*G);

describe('point learning partitions',()=>{
  it('holds every partition in each 10 km of ground, so a crag cluster always has held-out groups',()=>{
    for(const [bx,by] of [[-12,-10],[-12,-11],[-9,-14],[0,0],[7,-3]]){
      const seen=new Set<string>();
      for(let i=0;i<5;i++)for(let j=0;j<5;j++)seen.add(centre(bx*5+i,by*5+j).partition);
      expect([...seen].sort()).toEqual(['TEST','TRAIN','VALIDATION']);
    }
  });
  it('never gives neighbouring groups, diagonals included, the same held-out partition',()=>{
    for(let gx=-60;gx<-50;gx++)for(let gy=-55;gy<-45;gy++){
      const own=centre(gx,gy).partition;if(own==='TRAIN')continue;
      for(const [dx,dy] of [[1,0],[0,1],[1,1],[1,-1],[-1,0],[0,-1],[-1,-1],[-1,1]])expect(centre(gx+dx,gy+dy).partition).not.toBe(own);
    }
  });
  it('keeps 200 m of buffer between groups and names the 2 km group',()=>{
    expect(pointFeedbackPartition(-114000+50,-98000+500)).toEqual({group:'EPSG:3763:2km:-57:-49',partition:'BUFFER'});
    expect(pointFeedbackPartition(-114000+150,-98000+150).partition).not.toBe('BUFFER');
    expect(pointFeedbackPartition(-114000-50,-98000+500).group).toBe('EPSG:3763:2km:-58:-49');
  });
  it('accepts an area bag only inside one group, clear of its border',()=>{
    expect(areaFitsPointLearningGroup({west:-113900,south:-97900,east:-113300,north:-97300})).toBe(true);
    expect(areaFitsPointLearningGroup({west:-114050,south:-97900,east:-113300,north:-97300})).toBe(false);
    expect(areaFitsPointLearningGroup({west:-113900,south:-97900,east:-111950,north:-97300})).toBe(false);
  });
});
