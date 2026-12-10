import test from 'node:test';
import assert from 'node:assert/strict';
import {purgeApi} from '../src/purge-api.ts';

import {database} from './helpers/database.mjs';
const setId='01GJMVE0HG000B7KWN3FNPZGFB', owner='01GJMVB3RR000024X2J42SSRJQ', bot='01H6M38F4R000DB8T06388XCF4';
const emote='01GQK3H58G0002K9QRAEPYHX5B', key='A'.repeat(43);
function fixture() {
  const f={present:true, mode:'success', writes:0, reads:0, secretReads:0, secretValue:'fixture-server-token', expectedAuthorization:'Bearer fixture-server-token', calls:[]};
  const db=database();
  f.env={PURGE_EVENT_KEY:key,PURGE_API_ENABLED:'true',SEVENTV_JWT:{get:async()=>{f.secretReads++;return f.secretValue;}},CB_RATELIMIT:{limit:async()=>({success:true})},DB:db};
  f.upstream=async(url,init)=>{
    f.calls.push({url,init});
    if(url.endsWith('/gql')){
      assert.equal(init.headers.Authorization,f.expectedAuthorization);
      const body=JSON.parse(init.body);
      if(body.query.startsWith('query'))return Response.json({data:{actor:{id:bot,editor_of:[{permissions:1,user:{id:owner}}]}}});
      f.writes++;assert.deepEqual(body.variables,{set:setId,emote});assert.match(body.query,/action: REMOVE/);
      if(f.mode==='disconnect')throw new Error('connection lost');
      if(f.mode==='server-error')return new Response('',{status:500});
      if(f.mode==='denied')return Response.json({errors:[{message:'permission denied'}]});
      f.present=false;
      if(f.mode==='committed-disconnect')throw new Error('response lost after commit');
      return Response.json({data:{emoteSet:{emotes:[]}}});
    }
    f.reads++;assert.equal(url,`https://7tv.io/v3/emote-sets/${setId}`);
    return Response.json({id:setId,owner:{id:owner},emotes:f.present?[{id:emote}]:[]});
  };
  f.call=(path='/remove',body={requestId:'twitch:123',emoteId:emote},token=key)=>purgeApi(new Request('https://runfast.stream/cvnka-purge-api'+path,{
    method:body===null?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body===null?{}:{body:JSON.stringify(body)})
  }),f.env,f.upstream);
  return f;
}
test('password is not a removal credential; disabled endpoint and unrelated routes stay closed',async()=>{
  const f=fixture();assert.equal((await f.call('/remove',{},'TEST-GUIDE-PASS')).status,401);assert.equal(f.calls.length,0);
  assert.equal(f.secretReads,0,'unauthorized callers cannot cause a secret lookup');
  f.env.PURGE_API_ENABLED='false';assert.equal((await f.call()).status,404);
  assert.equal(await purgeApi(new Request('https://runfast.stream/twitch/7tv/'),f.env,f.upstream),null);
});
test('only a fixed-set removal is accepted; never accept arbitrary operations or set IDs',async()=>{
  const f=fixture();for(const body of [null,{}, {requestId:'x',emoteId:emote,setId:'other'},{requestId:'x',emoteId:'bad'}, {requestId:'x',emoteId:emote,query:'mutation'}]) {
    if(body===null)assert.equal((await f.call('/remove',body)).status,404);
    else assert.equal((await f.call('/remove',body)).status,400);
  }
  assert.equal(f.writes,0);assert.equal((await f.call('/check',null)).status,200);
});
test('retries and conflicting IDs cannot remove a second target',async()=>{
  const f=fixture();assert.equal((await (await f.call()).json()).status,'removed');
  assert.equal((await (await f.call()).json()).status,'removed');assert.equal(f.writes,1);
  assert.equal((await f.call('/remove',{requestId:'twitch:123',emoteId:'01GQK3H58G0002K9QRAEPYHX5C'})).status,409);
  assert.equal((await (await f.call('/status/twitch%3A123',null)).json()).status,'removed');
});
test('missing emotes and definitive failures are distinguishable from uncertain writes',async()=>{
  const missing=fixture();missing.present=false;assert.equal((await (await missing.call()).json()).status,'absent');assert.equal(missing.writes,0);
  const denied=fixture();denied.mode='denied';assert.equal((await (await denied.call()).json()).status,'failed');
  for(const mode of ['disconnect','server-error']){
    const f=fixture();f.mode=mode;assert.equal((await (await f.call()).json()).status,'pending');
    assert.equal((await (await f.call()).json()).status,'pending');assert.equal(f.writes,1);
  }
});
test('a committed removal with a lost response can be confirmed without repeating it',async()=>{
  const f=fixture();f.mode='committed-disconnect';assert.equal((await (await f.call()).json()).status,'pending');
  assert.equal((await (await f.call('/status/twitch%3A123',null)).json()).status,'removed');assert.equal(f.writes,1);
});
test('cleanup revokes event access permanently without restoring emotes',async()=>{
  const f=fixture();assert.equal((await (await f.call('/end',{})).json()).status,'ended');
  assert.equal((await f.call()).status,403);assert.equal((await f.call('/check',null)).status,403);assert.equal(f.writes,0);
  assert.equal((await f.call('/end',{})).status,200);
  assert.equal(f.secretReads,0,'cleanup works without reading the 7TV token');
});
test('7TV token is read from Secrets Store at runtime and refreshes across requests',async()=>{
  const f=fixture();assert.equal((await f.call('/check',null)).status,200);
  f.secretValue='rotated-fixture-token';f.expectedAuthorization='Bearer rotated-fixture-token';assert.equal((await f.call('/check',null)).status,200);
  assert.equal(f.secretReads,2);
  const response=await f.call();assert.equal((await response.json()).status,'removed');
  assert.equal(f.secretReads,3);assert.equal(f.writes,1);
});
test('full Bearer values and bare tokens both produce exactly one authorization prefix',async()=>{
  for(const value of ['Bearer fixture-server-token','bearer fixture-server-token','  Bearer   fixture-server-token  ','fixture-server-token']){
    const f=fixture();f.secretValue=value;
    assert.equal((await f.call('/check',null)).status,200);
    assert.equal((await (await f.call()).json()).status,'removed');
    assert.equal(f.writes,1);
  }
});
test('an unavailable store secret fails before mutation and permits a definitive bullet refund',async()=>{
  for(const broken of [async()=>{throw new Error('private-provider-detail');},async()=> '',async()=> 'Bearer ',async()=> 'Bearer value\r\nInjected: header']){
    const f=fixture();f.env.SEVENTV_JWT.get=broken;
    const response=await f.call();assert.equal(response.status,200);assert.equal((await response.json()).status,'failed');
    assert.equal(f.writes,0);assert.equal((await (await f.call()).json()).status,'failed');
    assert.equal((await (await f.call('/status/twitch%3A123',null)).json()).status,'failed');
  }
});
