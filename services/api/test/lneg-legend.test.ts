import {describe,expect,it} from 'vitest';
import {parseLnegLegend,lnegLayer} from '../src/rockdev/lneg-map-service.js';

describe('LNEG live legend',()=>{
  it('does not request tiles above the published mosaic levels',()=>{
    expect(lnegLayer('1').maximumZoom).toBe(15);
  });
  it('uses only the displayed sheet-mosaic symbols and bounds remote images',()=>{
    const legend=parseLnegLegend({layers:[{layerId:4,layerName:'Image',legend:[
      {label:'Published sheet',contentType:'image/png',imageData:Buffer.from('small').toString('base64'),width:20,height:20},
      {label:'Huge',contentType:'image/png',imageData:Buffer.alloc(30_000).toString('base64'),width:400,height:400},
    ]},{layerId:2,layerName:'Unrelated',legend:[{label:'Not displayed',contentType:'image/png',imageData:'AAA=',width:2,height:2}]}]});
    expect(legend.items.map(item=>item.label)).toEqual(['Published sheet']);
    expect(legend.items[0]?.image).toBe('data:image/png;base64,c21hbGw=');
  });
});
