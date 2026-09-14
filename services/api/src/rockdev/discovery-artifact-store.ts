import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";
import { DiscoveryArtifactSchema, type DiscoveryArtifact } from "@topomare/rockdev-contracts";
import { discoveryFail } from "./discovery-support.js";

/** Workers and API share a managed volume. Requests can identify registered artifacts, never arbitrary files or URLs. */
export class DiscoveryArtifactStore {
  constructor(readonly root=process.env.ROCKDEV_DISCOVERY_DATA_ROOT??"/var/lib/rockdev-detector") {}
  async path(raw:unknown) {
    const artifact=DiscoveryArtifactSchema.parse(raw);
    if(artifact.key!==`discovery/artifacts/sha256/${artifact.sha256.slice(0,2)}/${artifact.sha256}`)
      discoveryFail("artifact_binding","artifact key must be content-addressed under the managed discovery store");
    const root=await realpath(this.root),path=resolve(root,artifact.key);
    if(!path.startsWith(root+sep)||(await realpath(path))!==path)discoveryFail("artifact_path","artifact escaped the managed store");
    const stat=await lstat(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==artifact.byteSize)discoveryFail("artifact_size","artifact differs from its immutable byte count");
    return path;
  }
  async verify(artifact:DiscoveryArtifact) {
    const path=await this.path(artifact),hash=createHash("sha256");
    for await(const chunk of createReadStream(path))hash.update(chunk);
    if(hash.digest("hex")!==artifact.sha256)discoveryFail("artifact_digest","artifact differs from its immutable checksum");
    return path;
  }
}
