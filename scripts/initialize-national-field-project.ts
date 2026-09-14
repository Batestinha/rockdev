import {resolve} from "node:path";
import {createDatabasePool} from "../services/api/src/database.js";
import {readMerginProvisioningInputs,merginUsernameForUser} from "./lib/mergin-provisioning.js";
import {initializeFieldV3,MerginFieldTemplateTransport} from "./lib/mergin-field-template.js";
if(process.argv.length!==4||process.argv[2]!=="--manifest"||!process.argv[3]?.startsWith("/"))throw new Error("usage: initialize-national-field-project.ts --manifest /absolute/manifest.json");
const inputs=await readMerginProvisioningInputs(process.argv[3]);
if(!inputs.manifest.projects.some(p=>p.localProjectId==='rockdev-field-v3'&&p.state==='active'))throw new Error("manifest must authorize the distinct national field project");
const writer=inputs.manifest.accounts.find(a=>a.state==='active')!;
const password=inputs.accountCredentials.get(writer.topomareUserId)?.password;
if(!password)throw new Error("national field writer credential is unavailable");
const pool=createDatabasePool(inputs.databaseUrl);
try{const result=await initializeFieldV3(pool,new MerginFieldTemplateTransport(inputs.manifest.merginOrigin),{
  actor:writer.topomareUserId,credential:{login:merginUsernameForUser(writer.topomareUserId),password},templateRoot:resolve("ops/mergin-project-v3")});
  process.stdout.write(JSON.stringify(result)+"\n");
}finally{await pool.end();}
