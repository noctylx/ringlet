import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import { normalize } from '../src/message.js';
import { parseConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import responses from '../schemas/responses-v1.schema.json' with { type: 'json' };

const read = (path:string) => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const ajv=new Ajv({strict:false});(addFormats as any)(ajv);ajv.addSchema(responses,'responses');
function conforms(name:string,value:unknown){const check=ajv.compile({$ref:`responses#/definitions/${name}`});expect(check(value),JSON.stringify(check.errors)).toBe(true);}
describe('public Agent examples and documents',()=>{
  it('uses one independent Agent event model for every standalone message example',()=>{
    const files=readdirSync(new URL('../examples',import.meta.url)).filter(p=>p.startsWith('message.')&&p.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(3);
    for(const file of files){
      const message=normalize(JSON.parse(read('examples/'+file)));
      expect(['agent.run.completed','agent.run.failed']).toContain(message.type);
      expect(message.title).toMatch(/^Agent /);
      if(message.url) expect(new URL(message.url).hostname).toBe('example.com');
      expect(Object.keys(message.extensions).every(k=>k==='com.example.agent')).toBe(true);
    }
  });
  it('validates every JSON code example in the message and HTTP API guides',()=>{
    let checked=0;
    for(const file of ['docs/api.md','docs/message-format.md','docs/providers.md']){
      for(const [,block] of read(file).matchAll(/```json\n([\s\S]*?)\n```/g)){
        const value=JSON.parse(block);checked++;
        if(value.type) {expect(normalize(value).type).toMatch(/^agent\.run\./);}
        else if(value.message) {normalize(value.message);}
        else if(value.error) conforms('Error',value);
        else if(value.deliveries) conforms('MessageStatus',value);
        else if(value.duplicate!==undefined) conforms('Submission',value);
        else normalize({type:'agent.run.completed',title:'Agent example',body:'Example output',...value});
      }
    }
    expect(checked).toBeGreaterThanOrEqual(8);
  });
  it('routes completion to one target and failure to two using the published YAML',()=>{
    const dir=mkdtempSync(join(tmpdir(),'ringlet-example-'));
    let hub:ReturnType<typeof createHub>|undefined;
    try{
      const raw=parse(read('examples/config.example.yaml'));
      raw.storage.path=join(dir,'queue.sqlite');
      writeFileSync(join(dir,'hash'),'a'.repeat(64));raw.sources.agent_runner.token_hash_file=join(dir,'hash');
      for(const [id,d] of Object.entries(raw.destinations) as [string,any][]){writeFileSync(join(dir,id),'exampleKey');d.credential_file=join(dir,id);}
      hub=createHub(parseConfig(raw,dir));
      for(const [file,count] of [['message.example.json',1],['message.agent-failed.json',2]] as const){
        const {id}=hub.submit('agent_runner',file,JSON.parse(read('examples/'+file)));
        expect(hub.get('agent_runner',id)?.deliveries).toHaveLength(count);
      }
    }finally{hub?.close();rmSync(dir,{recursive:true,force:true});}
  });
});
