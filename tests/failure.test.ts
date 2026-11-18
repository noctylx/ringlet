import { it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig } from '../src/config.js';
import { createHub } from '../src/hub.js';
it('waits for other in-flight results before reporting a storage failure and stops accepting work', async () => {
  const dir = mkdtempSync(join(tmpdir(),'notify-failure-'));
  writeFileSync(join(dir,'hash'),'a'.repeat(64));
  const config = parseConfig({ storage:{path:'./queue.sqlite'}, sources:{app:{token_hash_file:'./hash',allowed_destinations:['one','two']}}, destinations:Object.fromEntries(['one','two'].map(id=>[id,{provider:'webhook',identity_version:'1',options:{url:`https://${id}.example.com`}}])), routes:[{id:'all',match:{source:'app'},send_to:['one','two']}] },dir);
  let release!:()=>void; const gate=new Promise<void>(r=>{release=r;}); let finished=false;
  const h=createHub(config,{send:async task=>{if(task.destination_id==='two') await gate;return {kind:'accepted'};}});
  try {
    h.submit('app','failure',{type:'agent.run.failed',title:'Example',body:'Body'});
    const original=h.store.complete;
    h.store.complete=(...args)=>{if(args[0] && !finished) {finished=true;throw new Error('injected storage failure');}return original(...args);};
    let settled=false;
    const tick=h.tick().then(()=>{settled=true;return 'resolved';},()=>{settled=true;return 'rejected';});
    await new Promise(r=>setTimeout(r,20));expect(settled).toBe(false);
    release();expect(await tick).toBe('rejected');expect(h.ready()).toBe(false);
    expect(()=>h.submit('app','new',{type:'agent.run.failed',title:'Example',body:'Body'})).toThrow(/queue_unavailable/);
  } finally { release();h.close();rmSync(dir,{recursive:true,force:true}); }
});
