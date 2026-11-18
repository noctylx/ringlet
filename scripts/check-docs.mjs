import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOpenApi } from './openapi.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const failures=[];
function visit(directory) {
  for(const entry of readdirSync(directory,{withFileTypes:true})) {
    if(['node_modules','dist','.git'].includes(entry.name)) continue;
    const path=resolve(directory,entry.name);
    if(entry.isDirectory()) visit(path);
    else if(entry.name.endsWith('.md')) {
      const text=readFileSync(path,'utf8');
      for(const [,raw] of text.matchAll(/\]\(([^)]+)\)/g)) {
        if(/^(?:[a-z]+:|#)/i.test(raw)) continue;
        const target=raw.split('#')[0];
        if(target && !existsSync(resolve(dirname(path),target))) failures.push(`${path}: broken link ${raw}`);
      }
    }
  }
}
visit(root);
const artifact=readFileSync(resolve(root,'docs/openapi.json'),'utf8');
if(artifact!==JSON.stringify(buildOpenApi(),null,2)+'\n') failures.push('OpenAPI is stale; run pnpm docs:generate.');
const doc=JSON.parse(artifact);
function refs(value) {
  if(!value || typeof value!=='object') return;
  if(typeof value.$ref==='string' && value.$ref.startsWith('#/')) {
    const target=value.$ref.slice(2).split('/').reduce((v,k)=>v?.[k.replace(/~1/g,'/').replace(/~0/g,'~')],doc);
    if(target===undefined) failures.push(`Unresolved OpenAPI reference ${value.$ref}`);
  }
  Object.values(value).forEach(refs);
}
refs(doc);
if(failures.length){console.error(failures.join('\n'));process.exitCode=1;}
else console.log('Documentation links, OpenAPI generation and references: PASS');
