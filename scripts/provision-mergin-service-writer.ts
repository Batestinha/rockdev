import {z} from "zod";
import {readPlatformClientSecret} from "../services/api/src/config.js";
import {HttpPlatformMerginServiceWriterProvider} from "../services/api/src/platform-mergin-service-writer-provider.js";
import {PlatformClientCredentialsTokenProvider} from "../services/api/src/platform-service-token-provider.js";
import {
  MerginCe2025_7_3ProvisioningTransport,
  MerginProvisioningManifestSchema,
  MERGIN_PROJECTION_SERVICE_EMAIL,
  MERGIN_PROJECTION_SERVICE_LOGIN,
  MERGIN_PROJECTION_SERVICE_PROJECT,
  readMode0600Json,
} from "./lib/mergin-provisioning.js";

const args=process.argv.slice(2);
if(args.length!==3 || args[0]!=="--provisioning-manifest" ||
  !["--apply","--check"].includes(args[2]??""))
  throw Error("Usage: provision-mergin-service-writer.ts --provisioning-manifest FILE --apply|--check");
const config=z.object({
  ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_ORIGIN:z.string().url(),
  ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_ISSUER:z.string().url(),
  ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_CLIENT_ID:z.literal("topomare-rockdev-api-service"),
  ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_CLIENT_SECRET_FILE:z.string().startsWith("/"),
}).parse(process.env);
const provisioning=await readMode0600Json(args[1]!,MerginProvisioningManifestSchema);
if(provisioning.workspaceName!=="topomare" ||
  !provisioning.projects.some(project=>project.localProjectId===MERGIN_PROJECTION_SERVICE_PROJECT&&
    project.projectName===MERGIN_PROJECTION_SERVICE_PROJECT&&project.state==="active"))
  throw Error("The active field-v5 project is not declared by the native provisioning manifest");
const operator=await readMode0600Json(provisioning.operatorCredentialFile,z.object({
  login:z.string().min(1).max(255),password:z.string().min(32).max(4096),
}).strict());
const token=new PlatformClientCredentialsTokenProvider({
  issuer:config.ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_ISSUER,
  clientId:config.ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_CLIENT_ID,
  readClientSecret:()=>readPlatformClientSecret(config.ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_CLIENT_SECRET_FILE),
});
const lease=await new HttpPlatformMerginServiceWriterProvider(
  config.ROCKDEV_MERGIN_SERVICE_WRITER_PLATFORM_ORIGIN,()=>token.token()).lease(MERGIN_PROJECTION_SERVICE_PROJECT);
if(lease.login!==MERGIN_PROJECTION_SERVICE_LOGIN)throw Error("Platform issued the wrong native service identity");
const transport=new MerginCe2025_7_3ProvisioningTransport({merginOrigin:provisioning.merginOrigin});
const prepared=await transport.prepareOperator({credential:operator,workspaceName:provisioning.workspaceName});
const project=await transport.readProject(provisioning.workspaceName,MERGIN_PROJECTION_SERVICE_PROJECT);
if(!project || project.namespace!==provisioning.workspaceName || project.access.public)
  throw Error("Native field-v5 project is absent or public");
const email=MERGIN_PROJECTION_SERVICE_EMAIL;
let account=await transport.readAccount(lease.login);
if(!account && args[2]==="--apply")
  account=await transport.createAccount({username:lease.login,email,
    password:lease.password,workspaceId:prepared.workspaceId});
if(!account || !account.active || account.is_admin || account.email!==email)
  throw Error("Native service account is absent or has unexpected identity");
await transport.verifyAccountCredential({username:lease.login,email,password:lease.password,
  upstreamUserId:account.id,workspaceName:provisioning.workspaceName});
let members=await transport.listProjectMembers(project.id);
let membership=members.find(member=>member.id===account.id);
if(!membership && args[2]==="--apply"){
  await transport.addProjectMember({upstreamProjectId:project.id,username:lease.login,role:"writer"});
  members=await transport.listProjectMembers(project.id);
  membership=members.find(member=>member.id===account.id);
}
if(!membership || membership.username!==lease.login || membership.role!=="writer" ||
  membership.project_role!=="writer")
  throw Error("Native service account lacks the exact field-v5 writer role");
for(const other of await transport.listWorkspaceProjects(provisioning.workspaceName)){
  if(other.id===project.id)continue;
  const otherMembers=await transport.listProjectMembers(other.id);
  if(otherMembers.some(member=>member.id===account.id && member.project_role!==null))
    throw Error("Native service account has an unallowlisted project grant");
}
process.stdout.write(`Mergin service writer ${args[2]==="--apply"?"provisioned":"verified"}\n`);
