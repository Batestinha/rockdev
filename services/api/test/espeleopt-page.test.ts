import {describe,expect,it} from 'vitest';
import {parseEspeleoPtCavePage,readEspeleoPtCaveRecord} from '../src/rockdev/espeleopt-page.js';

const page=`<table class="info-table"><tr><th>Distrito</th><td>Lisboa</td></tr>
<tr><th>Concelho</th><td>Oeiras</td></tr><tr><th>Freguesia</th><td>Barcarena</td></tr>
<tr><th>Verificação coordenadas</th><td><span class="badge">Não verificada</span></td></tr>
<tr><th>Desenvolvimento 3D (m)</th><td> </td></tr></table>
<div class="section"><h2 class="section-title">Notas</h2><p>natural=cave_entrance</p></div>
<div class="section"><h2 class="section-title">Relatórios de atividade</h2><p>Nenhum relatório registado.</p></div>
<button onclick="requireAuth(function(){})">Adicionar</button>
<h2 class="section-title">Descrição</h2><p>This edit form is not the published record.</p>`;

describe('espeleoPT cave page',()=>{
  it('keeps the published table and notes and drops the edit form',()=>{
    expect(parseEspeleoPtCavePage(page)).toEqual([
      {label:'District',value:'Lisboa'},{label:'Municipality',value:'Oeiras'},{label:'Parish',value:'Barcarena'},
      {label:'Coordinate check',value:'Não verificada'},{label:'Notes',value:'natural=cave_entrance'},
    ]);
  });
  it('fetches only an espeleoPT cave address',async()=>{
    let called=false;
    const refused=await readEspeleoPtCaveRecord('https://example.com/cave.php?id=2005',async()=>{called=true;return new Response('');});
    expect(refused).toEqual([]);expect(called).toBe(false);
    const fields=await readEspeleoPtCaveRecord('https://espeleopt.com/cave.php?id=4242',async()=>new Response(page,{status:200}));
    expect(fields.map(field=>field.label)).toEqual(['District','Municipality','Parish','Coordinate check','Notes']);
  });
});
