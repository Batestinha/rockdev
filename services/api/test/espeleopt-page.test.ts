import {describe,expect,it} from 'vitest';
import {parseEspeleoPtCavePage,readEspeleoPtCavePhoto,readEspeleoPtCaveRecord} from '../src/rockdev/espeleopt-page.js';

const page=`<table class="info-table"><tr><th>Distrito</th><td>Lisboa</td></tr>
<tr><th>Concelho</th><td>Oeiras</td></tr><tr><th>Freguesia</th><td>Barcarena</td></tr>
<tr><th>Verificação coordenadas</th><td><span class="badge">Não verificada</span></td></tr>
<tr><th>Desenvolvimento 3D (m)</th><td> </td></tr></table>
<div class="section"><h2 class="section-title">Notas</h2><p>natural=cave_entrance</p></div>
<div class="section"><h2 class="section-title">Descrição</h2><p>&quot;Sala inicial com bloco.&quot;</p></div>
<div class="section"><h2 class="section-title">Relatórios de atividade</h2><p>Nenhum relatório registado.</p></div>
<ul class="log-list"><li class="log-item"><div class="log-date">2022-10-16 — Afonso Rodrigues</div><div class="log-text">Visita com a Desnível.</div></li></ul>
<div class="bib-row"><div class="bib-row-text"><div class="bib-row-title">Inventário</div><div class="bib-row-meta">Cardoso (1982)</div></div>
<a href="https://espeleopt.com/bibliography_item.php?id=73">Ver publicação</a></div>
<button onclick="requireAuth(function(){})">Adicionar</button>
<h2 class="section-title">Descrição</h2><p>This edit form is not the published record.</p>
<img class="entrance-photo" src="https://evil.example/fotos_entrada_cavidades/entrada_9.jpg" alt="not published">
<a class="thumb-item" href="/fotos_cavidades/foto_9.jpg?next=/etc"><span class="thumb-desc">Query</span></a>
<div class="sidebar-photo-card">
  <img class="entrance-photo" src="/fotos_entrada_cavidades/entrada_7.jpg" alt="Foto de entrada">
  <div class="sidebar-photo-meta">Foto de entrada</div>
</div>
<div class="thumb-gallery">
  <a class="thumb-item" href="/fotos_cavidades/foto_70.jpg" title="Interior.">
    <img src="/thumbs/thumbs_cavidades/foto_70_thumb.jpg" alt="Interior.">
    <span class="thumb-desc">Aspeto do interior.</span>
    <span class="thumb-autor">A. Registo</span>
  </a>
</div>`;

describe('espeleoPT cave page',()=>{
  it('keeps the published table, description and photographs, and drops the edit form',()=>{
    expect(parseEspeleoPtCavePage(page)).toEqual({
      fields:[
        {label:'District',value:'Lisboa'},{label:'Municipality',value:'Oeiras'},{label:'Parish',value:'Barcarena'},
        {label:'Coordinate check',value:'Não verificada'},{label:'Notes',value:'natural=cave_entrance'},
        {label:'Description',value:'"Sala inicial com bloco."'},
        {label:'Activity report',value:'2022-10-16 — Afonso Rodrigues — Visita com a Desnível.'},
        {label:'Bibliography',value:'Inventário — Cardoso (1982)'},
      ],
      photos:[
        {role:'entrance',id:'7',caption:'Foto de entrada'},
        {role:'gallery',id:'70',caption:'Aspeto do interior.',author:'A. Registo'},
      ],
    });
  });
  it('fetches only an espeleoPT cave address and a photograph that page names',async()=>{
    let called=false;
    const refused=await readEspeleoPtCaveRecord('https://example.com/cave.php?id=2005',async()=>{called=true;return new Response('');});
    expect(refused).toEqual({fields:[],photos:[]});expect(called).toBe(false);
    const jpeg=Buffer.from([0xff,0xd8,0xff,0xd9]);
    const record=await readEspeleoPtCaveRecord('https://espeleopt.com/cave.php?id=4242',async request=>{
      called=true;
      if(String(request).endsWith('/entrada_7.jpg'))return new Response(jpeg,{status:200,headers:{'content-type':'image/jpeg'}});
      return new Response(page,{status:200});
    });
    expect(record.fields.map(field=>field.label)).toEqual(['District','Municipality','Parish','Coordinate check','Notes','Description','Activity report','Bibliography']);
    const photo=await readEspeleoPtCavePhoto('https://espeleopt.com/cave.php?id=4242',{role:'entrance',id:'7'},async()=>new Response(jpeg,{status:200,headers:{'content-type':'image/jpeg'}}));
    expect(photo?.type).toBe('image/jpeg');expect(photo?.body.equals(jpeg)).toBe(true);
    const missing=await readEspeleoPtCavePhoto('https://espeleopt.com/cave.php?id=4242',{role:'gallery',id:'9'},async()=>{throw new Error('must not fetch');});
    expect(missing).toBeNull();
  });
});
