import {scanFailure} from '../src/discovery-progress.js';
import {portugueseDiscovery} from '../src/language-pt-discovery.js';
const message=scanFailure('download_budget');let pt=false;
const show=()=>{document.querySelector('[data-problem]')!.textContent=pt?(portugueseDiscovery[message]??message):message;};
document.querySelector('[data-language]')!.addEventListener('click',()=>{pt=!pt;show();});
document.querySelector('[data-run]')!.addEventListener('click',async()=>{
 const result=await (await fetch('/__validation/postgis',{method:'POST'})).json();
 for(const check of result.checks){const li=document.createElement('li');li.textContent=(check.passed?'✓ ':'✕ ')+check.name;document.querySelector('[data-checks]')!.append(li);}
 (window as unknown as {budgetValidation:unknown}).budgetValidation=result;show();
});show();
