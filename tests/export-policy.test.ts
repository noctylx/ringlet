import { describe, expect, it } from 'vitest';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseConfig, fingerprint } from '../src/config.js';
import { normalize } from '../src/message.js';
import { prepareDelivery } from '../src/providers.js';
function fixture(run:(raw:any,dir:string)=>void){const dir=mkdtempSync(join(tmpdir(),'ringlet-export-'));try{writeFileSync(join(dir,'hash'),'a'.repeat(64));run({sources:{app:{token_hash_file:'./hash',allowed_destinations:['hook']}},destinations:{hook:{provider:'webhook',identity_version:'1',options:{url:'https://example.com/hook'}}},routes:[]},dir);}finally{rmSync(dir,{recursive:true,force:true});}}
const message=normalize({type:'agent.run.completed',title:'Example',body:'Body',metadata:{environment:'sandbox',private:'private-probe'},extensions:{'com.example.public':{ok:true},'com.example.private':{value:'private-probe'}}});
describe('explicit outbound field policy',()=>{
  it('does not export metadata or extensions to a built-in webhook unless explicitly allowed',()=>fixture((raw,dir)=>{
    const config=parseConfig(raw,dir);const plan=prepareDelivery(config,'hook',message,'msg_example','del_example',{});
    expect(plan.prepared.message.metadata).toEqual({});expect(plan.prepared.message.extensions).toEqual({});expect(JSON.stringify(plan)).not.toContain('private-probe');
  }));
  it('exports only literal metadata keys and entire named extension objects',()=>fixture((raw,dir)=>{
    raw.destinations.hook.options.export={metadata_keys:['environment'],extension_namespaces:['com.example.public']};
    const config=parseConfig(raw,dir);const plan=prepareDelivery(config,'hook',message,'msg_example','del_example',{});
    expect(plan.prepared.message.metadata).toEqual({environment:'sandbox'});expect(plan.prepared.message.extensions).toEqual({'com.example.public':{ok:true}});expect(JSON.stringify(plan)).not.toContain('private-probe');
  }));
  it('rejects unknown or dangerous export settings at startup',()=>fixture((raw,dir)=>{
    for(const policy of [{metadata_keys:['constructor']},{metadata_keys:'environment'},{extension_namespaces:['bad']},{all:true}]){
      const bad=structuredClone(raw);bad.destinations.hook.options.export=policy;expect(()=>parseConfig(bad,dir)).toThrow();
    }
  }));
  it('does not treat option object key order as a change of destination identity',()=>fixture((raw,dir)=>{
    const a=parseConfig(raw,dir);const b=parseConfig({...raw,destinations:{hook:{provider:'webhook',identity_version:'1',options:{export:{extension_namespaces:[],metadata_keys:[]},url:'https://example.com/hook'}}}},dir);
    const c=parseConfig({...raw,destinations:{hook:{provider:'webhook',identity_version:'1',options:{url:'https://example.com/hook',export:{metadata_keys:[],extension_namespaces:[]}}}}},dir);
    expect(fingerprint(b.destinations.hook)).toBe(fingerprint(c.destinations.hook));
    expect(a.destinations.hook.provider).toBe('webhook');
  }));
});

it('rejects missing required configured fields before accepting the message, but permits explicit omission',()=>fixture((raw,dir)=>{
  raw.providers={custom:{driver:'http',options_schema:{type:'object'},credentials_schema:{type:'object'},request:{method:'POST',url:'https://example.com/push',encoding:'json',body:{link:{field:'message.url'}}},response:{accepted:{http_status:[202]}}}};
  writeFileSync(join(dir,'credentials'),'{}');raw.destinations.hook={provider:'custom',identity_version:'1',credential_file:'./credentials',options:{}};
  const config=parseConfig(raw,dir);expect(()=>prepareDelivery(config,'hook',message,'msg_example','del_example',{})).toThrow(/unsupported_content/);
  raw.providers.custom.request.body.link.omit_if_missing=true;
  const optional=parseConfig(raw,dir);expect(()=>prepareDelivery(optional,'hook',message,'msg_example','del_example',{})).not.toThrow();
}));
it('rejects contradictory response conditions and malformed definition paths at startup',()=>fixture((raw,dir)=>{
  writeFileSync(join(dir,'credentials'),'{}');raw.destinations.hook={provider:'custom',identity_version:'1',credential_file:'./credentials',options:{}};
  const provider={driver:'http',options_schema:{type:'object'},credentials_schema:{type:'object'},request:{method:'POST',url:'https://example.com',encoding:'json',body:{text:{field:'message.body'}}},response:{accepted:{http_status:[200],json_equals:[{path:['code'],value:0}]}}};
  for(const response of [
    {...provider.response,retryable_errors:[{path:['code'],value:0,code:'try_again'}]},
    {...provider.response,provider_message_id_path:['constructor']},
    {...provider.response,accepted:{http_status:[302]}},
  ]) expect(()=>parseConfig({...raw,providers:{custom:{...provider,response}}},dir)).toThrow();
}));
