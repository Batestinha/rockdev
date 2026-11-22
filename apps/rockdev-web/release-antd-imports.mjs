// Release bundle only (vite.release.config.mjs; e7, 2026-11-22). `import {Button} from 'antd'` makes rollup load and parse
// every module antd's barrel (antd/es/index.js) re-exports, before tree-shaking drops the unused ones: about 1,640 of the
// bundle's 4,355 modules (antd/es and rc-*). This rewrites each named import or re-export from 'antd' to the very file the
// barrel re-exports it from (`import Button from "antd/es/button/index.js"`), so the module instances are the same ones the
// barrel would give and only the components in use are loaded. The map comes from the installed barrel itself; a barrel
// line other than a plain re-export, a name the barrel does not export, or a default import from 'antd' fails the build.
// Namespace imports and bare `import 'antd'` are left as they are (they keep the barrel) and counted.
import {existsSync,readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {init,parse} from 'es-module-lexer';

const IDENTIFIER=/^[A-Za-z_$][\w$]*$/u;

/** The barrel's exports: name → {source: 'antd/es/…/index.js' or '….js', imported: 'default' | named}. */
export function antdBarrelMap(barrelPath){
  const root=dirname(barrelPath),map=new Map();
  const code=readFileSync(barrelPath,'utf8').replace(/\/\*[\s\S]*?\*\//gu,'');
  for(const raw of code.split('\n')){
    const line=raw.replace(/\/\/.*$/u,'').trim();
    if(!line||line==='"use client";'||line==="'use client';")continue;
    const match=/^export \{([^}]*)\} from '(\.\/[\w./-]+)';$/u.exec(line);
    if(!match)throw Error('antd barrel line is not a plain re-export: '+line);
    const relative=match[2],directory=resolve(root,relative,'index.js'),file=resolve(root,relative+'.js');
    const target=existsSync(directory)?directory:existsSync(file)?file:undefined;
    if(!target)throw Error('antd barrel re-exports a missing module: '+relative);
    const source='antd/es/'+target.slice(root.length+1).split('\\').join('/');
    for(const part of match[1].split(',').map(item=>item.trim()).filter(Boolean)){
      const named=/^([\w$]+)(?:\s+as\s+([\w$]+))?$/u.exec(part);
      if(!named)throw Error('antd barrel export is not a plain name: '+part);
      map.set(named[2]??named[1],{source,imported:named[1]});
    }
  }
  if(!map.size)throw Error('antd barrel exports nothing');
  return map;
}

// Type-only specifiers (`type ButtonProps`) bind nothing at runtime: TypeScript's transform drops them before this runs,
// and any that remain are dropped here too.
function specifiers(clause){
  return clause.split(',').map(item=>item.trim()).filter(item=>item&&!/^type\s+[\w$]/u.test(item)).map(item=>{
    const match=/^([\w$]+)(?:\s+as\s+([\w$]+))?$/u.exec(item);
    if(!match)throw Error('Unsupported antd import specifier: '+item);
    return {name:match[1],local:match[2]??match[1]};
  });
}

/** Rewrites one module's static imports and re-exports of 'antd'. Returns {code, rewritten, kept} or null when untouched. */
export async function rewriteAntdImports(code,map){
  if(!code.includes('antd'))return null;
  await init;
  const [imports]=parse(code);let out='',last=0,rewritten=0,kept=0;
  for(const entry of imports){
    if(entry.n!=='antd')continue;
    if(entry.d!==-1){kept++;continue;}
    const statement=code.slice(entry.ss,entry.se);
    const named=/^import\s*\{([^}]*)\}\s*from\s*(['"])antd\2\s*;?$/u.exec(statement);
    const exported=/^export\s*\{([^}]*)\}\s*from\s*(['"])antd\2\s*;?$/u.exec(statement);
    if(!named&&!exported){
      if(/^import\s+[\w$]+\s*(,|from)/u.test(statement))throw Error('antd has no default export: '+statement);
      kept++;continue;
    }
    const parts=specifiers((named??exported)[1]).map(({name,local})=>{
      const target=map.get(name);
      if(!target)throw Error(`antd does not export ${name}`);
      if(!IDENTIFIER.test(local))throw Error('Unsupported antd import name: '+local);
      const binding=target.imported==='default'?'default':target.imported;
      return named?`import { ${binding} as ${local} } from ${JSON.stringify(target.source)};`
        :`export { ${binding} as ${local} } from ${JSON.stringify(target.source)};`;
    });
    let end=entry.se;if(code[end]===';')end++;
    out+=code.slice(last,entry.ss)+parts.join(' ');last=end;rewritten++;
  }
  if(!rewritten)return kept?{code,rewritten,kept}:null;
  return {code:out+code.slice(last),rewritten,kept};
}

export function antdImportsPlugin(barrelPath){
  const map=antdBarrelMap(barrelPath);let rewritten=0,kept=0,modules=0;
  return {name:'release-antd-per-component-imports',
    async transform(code,id){
      if(id.includes('/node_modules/antd/')||!/\.(m?js|jsx|tsx?)(\?|$)/u.test(id))return null;
      let result;
      try{result=await rewriteAntdImports(code,map);}catch(error){return this.error(`${id}: ${error.message}`);}
      if(!result)return null;
      rewritten+=result.rewritten;kept+=result.kept;if(result.rewritten)modules++;
      return result.rewritten?{code:result.code,map:null}:null;
    },
    buildEnd(){console.log(`antd per-component imports: ${rewritten} statements in ${modules} modules rewritten, ${kept} kept`);}};
}
