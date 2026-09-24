import {z} from "zod";
import {
  MerginCe2025_7_3ProvisioningTransport,
  MerginProvisioningManifestSchema,
  readMode0600Json,
} from "./lib/mergin-provisioning.js";

const args=process.argv.slice(2);
if(args.length!==5 || args[0]!=="--service-manifest" || args[2]!=="--provisioning-manifest" ||
  !["--apply","--check"].includes(args[4]??""))
  throw Error("Usage: provision-mergin-service-writer.ts --service-manifest FILE --provisioning-manifest FILE --apply|--check");
const service=await readMode0600Json(args[1]!,z.object({
  schemaVersion:z.literal(1),contract:z.literal("topomare.platform.mergin-service-writer-manifest.v1"),
  credentialId:z.string().uuid(),login:z.literal("rockdev-projection-service"),
  password:z.string().min(32).max(4096),projectIds:z.tuple([z.literal("rockdev-field-v5")]),
  authorizationVersion:z.number().int().positive(),
}).strict());
const provisioning=await readMode0600Json(args[3]!,MerginProvisioningManifestSchema);
if(provisioning.workspaceName!=="topomare" ||
  !provisioning.projects.some(project=>project.localProjectId==="rockdev-field-v5"&&
    project.projectName==="rockdev-field-v5"&&project.state==="active"))
  throw Error("The active field-v5 project is not declared by the native provisioning manifest");
const operator=await readMode0600Json(provisioning.operatorCredentialFile,z.object({
  login:z.string().min(1).max(255),password:z.string().min(32).max(4096),
}).strict());
const transport=new MerginCe2025_7_3ProvisioningTransport({merginOrigin:provisioning.merginOrigin});
const prepared=await transport.prepareOperator({credential:operator,workspaceName:provisioning.workspaceName});
const project=await transport.readProject(provisioning.workspaceName,"rockdev-field-v5");
if(!project || project.namespace!==provisioning.workspaceName || project.access.public)
  throw Error("Native field-v5 project is absent or public");
const email="rockdev-projection-service@topomare.de";
let account=await transport.readAccount(service.login);
if(!account && args[4]==="--apply")
  account=await transport.createAccount({username:service.login,email,
    password:service.password,workspaceId:prepared.workspaceId});
if(!account || !account.active || account.is_admin || account.email!==email)
  throw Error("Native service account is absent or has unexpected identity");
await transport.verifyAccountCredential({username:service.login,email,password:service.password,
  upstreamUserId:account.id,workspaceName:provisioning.workspaceName});
let members=await transport.listProjectMembers(project.id);
let membership=members.find(member=>member.id===account.id);
if(!membership && args[4]==="--apply"){
  await transport.addProjectMember({upstreamProjectId:project.id,username:service.login,role:"writer"});
  members=await transport.listProjectMembers(project.id);
  membership=members.find(member=>member.id===account.id);
}
if(!membership || membership.username!==service.login || membership.role!=="writer" ||
  membership.project_role!=="writer")
  throw Error("Native service account lacks the exact field-v5 writer role");
for(const other of await transport.listWorkspaceProjects(provisioning.workspaceName)){
  if(other.id===project.id)continue;
  const otherMembers=await transport.listProjectMembers(other.id);
  if(otherMembers.some(member=>member.id===account.id && member.project_role!==null))
    throw Error("Native service account has an unallowlisted project grant");
}
process.stdout.write(`Mergin service writer ${args[4]==="--apply"?"provisioned":"verified"}\n`);
