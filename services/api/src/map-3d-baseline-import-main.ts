import {createDatabasePool} from './database.js';
import {Map3DBudgetService} from './rockdev/map-3d-budget-service.js';
import {MAP_3D_BASELINE_OPERATOR,parseMap3DBaselineImport,readPrivateOperatorFile} from './rockdev/map-3d-baseline-import.js';

async function main(){
  if(process.getuid?.()!==0)throw Error('The baseline operator requires root inside its release image');
  const [inputOption,inputFile,digestOption,digest,mode,...extra]=process.argv.slice(2);
  if(inputOption!=='--input'||!inputFile||digestOption!=='--sha256'||!digest||!['--check','--apply'].includes(mode??'')||extra.length)
    throw Error('Use --input FILE --sha256 APPROVED_DIGEST --check|--apply');
  const baselines=parseMap3DBaselineImport(await readPrivateOperatorFile(inputFile,16384),digest);
  if(mode==='--check'){
    process.stdout.write(JSON.stringify({ok:true,mode:'check',actor:MAP_3D_BASELINE_OPERATOR,inputSha256:digest,baselines})+'\n');return;
  }
  const databaseFile=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(!databaseFile)throw Error('A private Rockdev owner database file is required');
  const databaseUrl=(await readPrivateOperatorFile(databaseFile,4096)).toString('utf8').trim();
  const pool=createDatabasePool(databaseUrl);
  try{
    const service=new Map3DBudgetService(pool),budgets=[];
    for(const input of baselines)budgets.push(await service.baseline(MAP_3D_BASELINE_OPERATOR,input));
    process.stdout.write(JSON.stringify({ok:true,mode:'apply',actor:MAP_3D_BASELINE_OPERATOR,inputSha256:digest,budgets})+'\n');
  }finally{await pool.end();}
}
// Never expose a database URL, provider credential or raw SQL error in output.
main().catch(()=>{process.stderr.write('Rockdev baseline import failed; no credential or database diagnostics emitted.\n');process.exitCode=1;});
