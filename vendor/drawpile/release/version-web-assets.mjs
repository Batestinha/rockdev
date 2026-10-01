import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,copyFile,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {gzipSync,constants} from 'node:zlib';

const names=['assets.bundle','drawpile.css','drawpile.js','drawpile.svg','drawpile.wasm','drawpile.worker.js','favicon.ico','index.html','init.js','qtloader.js'];
export async function versionDrawpileWebAssets(directory){
  const root=resolve(directory),index=join(root,'index.html');
  let html=(await readFile(index,'utf8')).replace(/data-cachebuster="[^"]*"/u,'data-cachebuster=""').replace(/\?cachebuster=[^"&]*/gu,'');
  if(!html.includes('<meta name="rockdev-workflow" content="v1">'))
    html=html.replace('<title>Drawpile</title>','<title>Drawpile</title><meta name="rockdev-workflow" content="v1">');
  if(!html.includes('<meta name="rockdev-phone-layout" content="v1">'))
    html=html.replace('<title>Drawpile</title>','<title>Drawpile</title><meta name="rockdev-phone-layout" content="v1">');
  await writeFile(index,html);
  const stylesheet=join(root,'drawpile.css');
  const css=await readFile(stylesheet,'utf8');
  if(!css.includes('/* RockDev phone editor controls v1 */'))
    await writeFile(stylesheet,css+'\n'+await readFile(new URL('./phone-editor.css',import.meta.url),'utf8'));
  const files=[];
  for(const name of names){
    const metadata=await stat(join(root,name));
    if(!metadata.isFile()||metadata.size<1||metadata.size>256*1024**2)throw Error('Invalid Drawpile application artifact');
    const bytes=await readFile(join(root,name));files.push({name,byteSize:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  }
  const applicationSha256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const release=join(root,'releases',applicationSha256);await mkdir(release,{recursive:true});
  for(const {name} of files){
    await copyFile(join(root,name),join(release,name));
    if(/\.(?:bundle|css|js|svg|wasm|html)$/u.test(name)){
      const compressed=gzipSync(await readFile(join(root,name)),{level:constants.Z_BEST_COMPRESSION});
      await writeFile(join(root,`${name}.gz`),compressed);await writeFile(join(release,`${name}.gz`),compressed);
    }
  }
  const manifest={schemaVersion:1,contract:'topomare.rockdev.drawpile-workflow-assets.v1',applicationSha256,
    entryPath:`/drawpile/releases/${applicationSha256}/index.html`,files};
  await writeFile(join(root,'workflow-assets.json'),`${JSON.stringify(manifest)}\n`);
  return manifest;
}
if(process.argv[1]&&resolve(process.argv[1])===new URL(import.meta.url).pathname)await versionDrawpileWebAssets(process.argv[2]??'/out/drawpile-web');
