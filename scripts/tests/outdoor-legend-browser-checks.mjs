import assert from 'node:assert/strict';
import {join} from 'node:path';
import {openMapControlSection} from './live-map-controls.mjs';

// Exercise the compiled workspace's actual stylesheet, layout and controls.
// Synthetic APIs keep account changes and paid providers out of this test.
// POI categories are a Layers control; difficulty samples and landscape symbols are in the Legend.
export async function runOutdoorLegendChecks(page,{functional,visualChecks,output}){
  for(const [name,width,height] of [['desktop',1440,1000],['phone',360,740]]){
    await page.setViewportSize({width,height});
    await openMapControlSection(page,'environment');
    const categories=page.getByLabel('POI categories',{exact:true});
    await categories.scrollIntoViewIfNeeded();
    const rows=await categories.locator('.legend-poi-category').evaluateAll(rows=>rows.map(row=>{
      const text=row.lastElementChild,box=text.getBoundingClientRect(),style=getComputedStyle(text);
      return {text:text.textContent,width:box.width,height:box.height,lineHeight:parseFloat(style.lineHeight),
        overflow:row.scrollWidth>row.clientWidth};
    }));
    assert.equal(rows.length,6);
    for(const row of rows){assert(row.width>=140,JSON.stringify(row));assert(row.height<=row.lineHeight*2,JSON.stringify(row));assert(!row.overflow);}
    await page.screenshot({path:join(output,name+'-categories.png')});
    const legend=page.locator('.rockdev-map-key');
    if(!await legend.evaluate(element=>element.open))await legend.locator(':scope > summary').click();
    const difficulty=legend.getByLabel('Difficulty (SAC hiking scale)',{exact:true});
    await difficulty.scrollIntoViewIfNeeded();
    const lines=await difficulty.locator(':scope > .legend-row > svg').evaluateAll(lines=>lines.map(line=>{
      const box=line.getBoundingClientRect();return {width:box.width,height:box.height,color:line.querySelector('path')?.getAttribute('stroke')};}));
    assert.equal(lines.length,7);
    for(const line of lines)assert(line.width>=24&&line.height>=10&&line.color,JSON.stringify(line));
    await difficulty.locator('details > summary').click();
    assert.equal(await difficulty.locator('dd').count(),6,'Each SAC grade has a definition');
    const landscape=legend.getByLabel('Landscape',{exact:true});
    await landscape.scrollIntoViewIfNeeded();
    const landscapes=await landscape.locator('.legend-row > svg').evaluateAll(nodes=>nodes.map(node=>({width:node.getBoundingClientRect().width,height:node.getBoundingClientRect().height})));
    assert.equal(landscapes.length,13);assert(landscapes.every(icon=>icon.width===34&&icon.height===26));
    await page.screenshot({path:join(output,name+'-legend.png')});
    await legend.locator(':scope > summary').click();
    visualChecks.push({name,viewport:{width,height},rows,lines,landscapes});
  }
  functional.push('Six readable POI category labels in Layers; seven difficulty samples with SAC definitions and thirteen uncompressed landscape glyphs in the Legend, on desktop and phone');
}
