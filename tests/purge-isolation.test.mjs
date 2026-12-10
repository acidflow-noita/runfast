import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import worker from '../src/purge-worker.ts';

test('purge Worker has its own database and no scheduled or service-binding access',async()=>{
    const config=JSON.parse(await readFile(new URL('../wrangler.purge.json',import.meta.url),'utf8'));
    assert.equal(config.name,'cvnka-emote-purge');
    assert.equal(config.main,'src/purge-worker.ts');
    assert.deepEqual(config.d1_databases.map(d=>d.database_name),['cvnka-purge-db']);
    assert.equal(config.triggers,undefined);assert.equal(config.services,undefined);
    assert.deepEqual(config.secrets_store_secrets,[{binding:'SEVENTV_JWT',store_id:'291b9519666945a1a56adbb686c62d76',secret_name:'TYPING_BOT_7TV_TOKEN'}]);
    assert.doesNotMatch(JSON.stringify(config),/noita|SPELLS_EMOTE_SET_ID|8d22f92b/i);
    const script=await readFile(new URL('../scripts/release-purge.mjs',import.meta.url),'utf8');
    assert.doesNotMatch(script,/runfast-stream-emote-worker|noita-emotes-db|wrangler\.toml/);
    assert.doesNotMatch(script,/purge-secrets\.json|inputs\[name\]/);
});
test('purge bundle excludes the existing Noita code and ignores its callback',async()=>{
    const result=await build({entryPoints:[fileURLToPath(new URL('../src/purge-worker.ts',import.meta.url))],bundle:true,write:false,metafile:true,format:'esm',platform:'browser'});
    for(const path of Object.keys(result.metafile.inputs))assert.doesNotMatch(path,/(?:^|\/)src\/(index|graphql|partial-page)\./);
    assert.doesNotMatch(result.outputFiles[0].text,/SPELLS_EMOTE_SET_ID|emote_batches|queueEmoteUpdates|01H6M3BMPR000DB8T06388XCG1/);
    assert.doesNotMatch(result.outputFiles[0].text,/id\.twitch\.tv|TWITCH_CLIENT_SECRET|purge_day_sessions|purge_day_connections/);
    for(const path of ['/emotes/twitch-callback?state=add','/emotes/twitch-callback?state=remove','/twitch/7tv/']){
        const response=await worker.fetch(new Request('https://runfast.stream'+path),{});
        assert.equal(response.status,404);
    }
});
