import assert from 'node:assert/strict';
import {join} from 'node:path';
import {openMapControlSection} from './live-map-controls.mjs';

// Exercise the compiled workspace's actual stylesheet, layout and controls.
// Synthetic APIs keep account changes and paid providers out of this test.
export async function runOutdoorLegendChecks(page,{functional,visualChecks,output}){
  for(const [name,width,height] of [['desktop',1440,1000],['phone',360,740]]){
    await page.setViewportSize({width,height});
    await openMapControlSection(page,'overlays');
    const categories=page.getByLabel('POI categories',{exact:true});
    await categories.scrollIntoViewIfNeeded();
    const rows=await categories.locator('.legend-poi-category').evaluateAll(rows=>rows.map(row=>{
      const text=row.lastElementChild,box=text.getBoundingClientRect(),style=getComputedStyle(text);
      return {text:text.textContent,width:box.width,height:box.height,lineHeight:parseFloat(style.lineHeight),
        overflow:row.scrollWidth>row.clientWidth};
    }));
    assert.equal(rows.length,6);
    for(const row of rows){assert(row.width>=140,JSON.stringify(row));assert(row.height<=row.lineHeight*2,JSON.stringify(row));assert(!row.overflow);}
    const key=page.getByLabel('Outdoor map key',{exact:true});
    const lines=await key.locator('.legend-line').evaluateAll(lines=>lines.map(line=>{
      const box=line.getBoundingClientRect(),style=getComputedStyle(line);
      return {width:box.width,height:box.height,border:style.borderTopStyle,color:style.borderTopColor};
    }));
    assert.equal(lines.length,7);
    for(const line of lines){assert.equal(line.border,'solid');assert(line.width>=24&&line.height>=3,JSON.stringify(line));}
    await page.screenshot({path:join(output,name+'-categories.png')});
    await key.locator('details > summary').click();
    await key.locator('details').scrollIntoViewIfNeeded();
    const landscapes=await key.locator('details .legend-row > svg').evaluateAll(nodes=>nodes.map(node=>({width:node.getBoundingClientRect().width,height:node.getBoundingClientRect().height})));
    assert.equal(landscapes.length,13);assert(landscapes.every(icon=>icon.width===34&&icon.height===26));
    await page.screenshot({path:join(output,name+'-landscapes.png')});
    await key.locator('details > summary').click();
    visualChecks.push({name,viewport:{width,height},rows,lines,landscapes});
  }
  functional.push('Six readable category labels, seven visible difficulty samples and thirteen uncompressed landscape glyphs in the full desktop and phone workspace');
}
