import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizePurge,purgeEventId,purgeTestKey} from '../src/purge-auth.ts';
import {database} from './helpers/database.mjs';
const key='A'.repeat(43),env={PURGE_EVENT_KEY:key};
const request=value=>new Request('https://runfast.stream/cvnka-purge-api/check',{headers:{Authorization:'Bearer '+value}});
test('event key works without Twitch credentials, identity lookup or a session database',async()=>{
    const closedEnv={...env,get DB(){throw new Error('Authentication must not query a database');}};
    const auth=await authorizePurge(request(key),closedEnv);
    assert.equal(auth.role,'production');assert.equal(auth.eventId,await purgeEventId(env));
    for(const wrong of ['TEST-GUIDE-PASS','',key+'.'+key,'B'.repeat(43)])assert.equal(await authorizePurge(request(wrong),env),null);
    assert.equal(await authorizePurge(request(key),{}),null);
});
test('derived test credential cannot authorize production; replacing the event key invalidates both credentials',async()=>{
    const testKey=await purgeTestKey(key);
    assert.notEqual(testKey,key);
    assert.equal((await authorizePurge(request(testKey),env)).role,'test');
    const rotated={PURGE_EVENT_KEY:'B'.repeat(43)};
    assert.equal(await authorizePurge(request(key),rotated),null);
    assert.equal(await authorizePurge(request(testKey),rotated),null);
});
test('purge schema holds only request receipts and closed-event markers',()=>{
    const names=database().sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(x=>x.name);
    assert.deepEqual(names,['purge_day_requests','purge_day_revoked_keys']);
});
