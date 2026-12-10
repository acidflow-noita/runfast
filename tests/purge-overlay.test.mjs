import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {purgeOverlay,PurgeOverlayRelay} from '../src/purge-overlay.ts';
import {purgeApi} from '../src/purge-api.ts';
import {database} from './helpers/database.mjs';

const key='A'.repeat(43);
const hash=value=>createHash('sha256').update(value).digest('hex');
const frame=(channel='cvnka.purge.test',type='state')=>({channel,type,data:type==='state'?{phase:'protection',now:Date.now(),deadline:Date.now()+600000,round:1}:{id:'alert-1',kind:'purge'}});
function fixture(role='production'){
    const db=database(),calls=[];
    const credential=role==='test'?createHash('sha256').update('cvnka-purge:test:'+key).digest('base64url'):key;
    const env={DB:db,PURGE_EVENT_KEY:key,SEVENTV_JWT:{get:async()=>{throw new Error('Overlay calls must not read the 7TV token');}},PURGE_API_ENABLED:'true',
        CB_RATELIMIT:{limit:async()=>({success:true})},PURGE_OVERLAYS:{idFromName:()=> 'relay',get:()=>({fetch:async request=>{calls.push(request);return Response.json({status:'ok'});}})}};
    const call=(path,frames,token=credential)=>purgeOverlay(new Request('https://runfast.stream/cvnka-purge-api/overlay/'+path,{method:frames===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(frames===undefined?{}:{body:JSON.stringify({frames})})}),env);
    return {db,env,calls,call,key:credential};
}
test('only authenticated producers can publish; test authorization cannot reach production or remove emotes',async()=>{
    const f=fixture('test');
    assert.equal((await f.call('check')).status,200);
    assert.equal((await f.call('publish',[frame()],'TEST-GUIDE-PASS')).status,401);
    assert.equal((await f.call('publish',[frame('cvnka.purge')])).status,403);
    assert.equal(f.calls.length,0);
    assert.equal((await f.call('publish',[frame()])).status,200);
    assert.equal(f.calls.length,1);
    const denied=await purgeApi(new Request('https://runfast.stream/cvnka-purge-api/remove',{method:'POST',headers:{Authorization:'Bearer '+f.key,'Content-Type':'application/json'},body:JSON.stringify({requestId:'x',emoteId:'01GQK3H58G0002K9QRAEPYHX5B'})}),f.env,()=>{throw new Error('Must not call 7TV');});
    assert.equal(denied.status,403);
    assert.equal((await fixture().call('publish',[frame('cvnka.purge'),frame()])).status,200);
});
test('invalid batches and closed event connections cannot publish',async()=>{
    const f=fixture();
    for(const frames of [[],Array(33).fill(frame()),[frame('other')],[{...frame(),type:'remove'}],[{...frame(),data:[]}],[{...frame(undefined,'alert'),data:{id:'x'.repeat(201)}}]])
        assert.equal((await f.call('publish',frames)).status,400);
    assert.equal((await f.call('publish',[{...frame(),data:{payload:'x'.repeat(65536)}}])).status,400);
    f.db.sqlite.prepare('INSERT INTO purge_day_revoked_keys (key_id) VALUES (?)').run(hash('cvnka-purge:'+key));
    assert.equal((await f.call('publish',[frame()])).status,403);
    assert.equal(f.calls.length,0);
});
test('test cleanup stops test publishing without revoking production access',async()=>{
    const f=fixture('test');
    const end=new Request('https://runfast.stream/cvnka-purge-api/end',{method:'POST',headers:{Authorization:'Bearer '+f.key}});
    assert.equal((await purgeApi(end,f.env)).status,200);
    assert.equal((await f.call('check')).status,403);
    assert.equal((await f.call('check',undefined,key)).status,200);
});
test('viewers connect only from the hosted overlay origin and cannot use HTTP to publish',async()=>{
    const f=fixture();
    assert.equal((await f.call('test')).status,426);
    const viewer=origin=>purgeOverlay(new Request('https://runfast.stream/cvnka-purge-api/overlay/test',{headers:{Upgrade:'websocket',Origin:origin}}),f.env);
    assert.equal((await viewer('https://another.example')).status,403);
    assert.equal((await viewer('https://cvnkas-chat-overlay.acidflow.stream')).status,200);
    assert.equal(f.calls.length,1);
    assert.equal((await f.call('publish')).status,404);
    f.env.CB_RATELIMIT.limit=async()=>({success:false});
    assert.equal((await viewer('https://cvnkas-chat-overlay.acidflow.stream')).status,429);
});
test('relay isolates channels, suppresses repeated alerts, persists state and refuses viewer messages',async()=>{
    const messages={test:[],production:[]},saved={};let ready;
    const state={blockConcurrencyWhile:fn=>{ready=fn();},storage:{get:async key=>saved[key],put:async(key,value)=>{saved[key]=structuredClone(value);}},
        getWebSockets:channel=>[{send:message=>messages[channel].push(JSON.parse(message))}]};
    const relay=new PurgeOverlayRelay(state);await ready;
    const publish=frames=>relay.fetch(new Request('https://relay/publish',{method:'POST',body:JSON.stringify({frames})}));
    const alert=frame(undefined,'alert');
    await publish([frame(),alert,alert]);
    assert.equal(messages.test.length,2);assert.equal(messages.production.length,0);
    assert.equal(saved.latest.test.frame.data.phase,'protection');
    await publish([frame('cvnka.purge'),frame('cvnka.purge','alert')]);
    assert.equal(messages.production.length,2,'identical alert IDs in distinct channels remain independent');
    let closed;relay.webSocketMessage({close:(...args)=>{closed=args;}},'remove');
    assert.deepEqual(closed,[1008,'Read-only overlay']);
});
