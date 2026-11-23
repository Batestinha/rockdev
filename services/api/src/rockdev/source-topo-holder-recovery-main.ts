import {readFile} from 'node:fs/promises';
import {loadConfig} from '../config.js';
import {createDatabasePool} from '../database.js';
import {recoverSourceTopoHolders,SourceTopoRecoveryScope} from './source-topo-holder-recovery.js';

const [mode,path,reviewed,...extra]=process.argv.slice(2);
if (!path||extra.length||!((mode==='preview'&&!reviewed)||(mode==='apply'&&reviewed&&/^[a-f0-9]{64}$/u.test(reviewed))))
  throw Error('Usage: source-topo-holder-recovery-main.js preview SCOPE.json or apply SCOPE.json PLAN_SHA256');
const scope=SourceTopoRecoveryScope.parse(JSON.parse(await readFile(path,'utf8')));
const pool=createDatabasePool((await loadConfig()).databaseUrl);
try{
  const client=await pool.connect();
  try{console.log(JSON.stringify(await recoverSourceTopoHolders(client,scope,reviewed)));}
  finally{client.release();}
}finally{await pool.end();}
