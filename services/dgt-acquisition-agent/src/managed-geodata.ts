import {constants} from "node:fs";
import {open,readdir,statfs} from "node:fs/promises";
import {join} from "node:path";
export const MANAGED_GEODATA_LIMIT=512*1024**3;
export async function managedGeodataUsage(roots:readonly string[]) {
  let used=0,entries=0;const directories=[...new Set(roots)];
  while(directories.length) {
    const directory=directories.pop()!;
    let listing;try{listing=await readdir(directory,{withFileTypes:true});}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")continue;throw e;}
    for(const e of listing) {
      if(++entries>1000000)throw new Error("managed geodata inventory exceeds its bound");
      // The independent 128 GiB imagery delivery cache has its own admission ledger.
      if(e.name==="national-cache")continue;
      const path=join(directory,e.name);
      if(e.isDirectory())directories.push(path);
      else if(e.isFile()) {const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{used+=(await h.stat()).size;}finally{await h.close();}}
      else throw new Error("managed geodata contains a non-regular object");
    }
  }
  return used;
}
export const managedRoots=(root:string)=>[root,"/var/lib/rockdev-detector","/map-data"];
export async function managedCapacity(root:string,incoming:number) {
  const used=await managedGeodataUsage(managedRoots(root)),disk=await statfs(root);
  return used+incoming<=MANAGED_GEODATA_LIMIT&&disk.bavail*disk.bsize-incoming>=disk.blocks*disk.bsize*.2;
}
