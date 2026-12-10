// Prepare a reviewable release by default. Remote writes require --publish.
import {readFile,writeFile,readdir,mkdir,stat} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {resolve,relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import {privateGuidePassword} from './private-guide-password.mjs';

const site=fileURLToPath(new URL('../',import.meta.url));
const root=resolve(site,'../..'), privateDir=resolve(site,'.private-guide');
const worker='cvnka-emote-purge', databaseName='cvnka-purge-db', account='666c045f38dd332e459bfe2a18c4e9a9';
const workerConfig=resolve(site,'wrangler.purge.json');
const wrangler=resolve(site,'node_modules/wrangler/bin/wrangler.js');
const manifestPath=resolve(privateDir,'release.json');
const publish=process.argv.includes('--publish');
const guidePassword=await privateGuidePassword();
function run(program,args,cwd=site) {
    const result=spawnSync(program,args,{cwd,stdio:'inherit',windowsHide:true});
    if(result.error)throw result.error;
    if(result.status!==0)throw new Error('Release step failed: '+program+' '+args.join(' '));
}
const cli=(args,cwd=site)=>run(process.execPath,[wrangler,...args],cwd);
async function exists(path){try{await stat(path);return true;}catch{return false;}}
async function files(path){
    const out=[];
    for(const entry of await readdir(path,{withFileTypes:true})) {
        if(entry.isSymbolicLink())throw new Error('Release trees must not contain symlinks.');
        const full=resolve(path,entry.name);
        if(entry.isDirectory())out.push(...await files(full));else out.push(full);
    }
    return out;
}
async function inventory(){
    const roots=[resolve(root,'public'),resolve(root,'streamerbot/dist'),resolve(site,'public'),resolve(site,'src')];
    const paths=(await Promise.all(roots.map(files))).flat().concat([
        resolve(root,'wrangler.jsonc'),workerConfig,resolve(site,'purge-schema.sql'),
        resolve(privateDir,'guide.json'),resolve(privateDir,'login.html'),fileURLToPath(import.meta.url),
        fileURLToPath(new URL('./private-guide-password.mjs',import.meta.url)),
        resolve(root,'streamerbot/private/event-key.json'),
        resolve(root,'streamerbot/private/CVNKA-Purge.sb.txt'),resolve(root,'streamerbot/private/CVNKA-Purge-Undo.sb.txt'),
        resolve(root,'streamerbot/private/CVNKA-Purge-Test.sb.txt'),
    ]).sort();
    const result={};
    for(const path of paths)result[relative(root,path).replaceAll('\\','/')]=createHash('sha256').update(await readFile(path)).digest('hex');
    return result;
}
await mkdir(privateDir,{recursive:true});
if(!publish){
    run(process.execPath,[resolve(site,'node_modules/typescript/bin/tsc'),'--noEmit','--allowImportingTsExtensions']);
    run(process.execPath,['--test','tests/private-guide.test.mjs','tests/purge-api.test.mjs','tests/purge-auth.test.mjs','tests/purge-overlay.test.mjs','tests/purge-isolation.test.mjs']);
    run(process.execPath,['tests/purge-relay-runtime.mjs']);
    run(process.execPath,['scripts/build-private-guide.mjs']);
    run('hugo',['--destination','public','--baseURL','https://runfast.stream/']);
    if(await exists(resolve(site,'public/cvnka-purge'))||await exists(resolve(site,'public/cvnka-purge-login')))throw new Error('Private guide unexpectedly entered public assets.');
    cli(['deploy','--config',workerConfig,'--dry-run','--outdir',resolve(privateDir,'worker-check')]);
    cli(['deploy','--config',resolve(root,'wrangler.jsonc'),'--dry-run','--outdir',resolve(privateDir,'overlay-check')],root);
    await writeFile(manifestPath,JSON.stringify({created:new Date().toISOString(),guidePasswordHash:createHash('sha256').update(guidePassword).digest('hex'),files:await inventory()},null,2));
    console.log('Release prepared. Review the local guide. No remote resources were changed.');
    console.log('After review: npm run publish:purge');
    process.exit(0);
}

const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
if(JSON.stringify(manifest.files)!==JSON.stringify(await inventory()))throw new Error('Files changed after preparation. Run npm run prepare:purge and review the updated release.');
if(manifest.guidePasswordHash!==createHash('sha256').update(guidePassword).digest('hex'))throw new Error('The guide password changed after preparation. Prepare and review the release again.');
const config=JSON.parse(await readFile(workerConfig,'utf8'));
if(config.name!==worker||config.d1_databases?.[0]?.database_name!==databaseName||config.main!=='src/purge-worker.ts'||config.triggers||config.services)
    throw new Error('Purge deployment configuration no longer matches its isolated resources.');
// Refresh an expired Wrangler OAuth token before the direct API preflight.
cli(['whoami']);
const authConfig=await readFile(resolve(homedir(),'.wrangler/config/default.toml'),'utf8');
const token=authConfig.match(/^oauth_token\s*=\s*"([^"]+)"/m)?.[1];
if(!token)throw new Error('Sign in with wrangler login, then retry.');
async function cf(path,method='GET',body,raw=false,missingOK=false){
    const response=await fetch('https://api.cloudflare.com/client/v4'+path,{method,headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':raw?'application/octet-stream':'application/json'})},...(body===undefined?{}:{body:raw?body:JSON.stringify(body)})});
    const data=await response.json();
    if(missingOK&&response.status===404)return null;
    if(!response.ok||data.success===false)throw new Error(`Cloudflare ${method} ${path}: ${response.status} ${(data.errors||[]).map(e=>e.message).join('; ')}`);
    return data.result;
}
const base='/accounts/'+account;
const project=await cf(base+'/pages/projects/runfast');
if(!project.domains.includes('runfast.stream')||project.source?.config?.production_branch!=='main')throw new Error('Runfast production project differs from the reviewed target.');
const settings=await cf(base+'/workers/scripts/'+worker+'/settings','GET',undefined,false,true)||{bindings:[]};
// Check metadata only. The 7TV token stays in Cloudflare Secrets Store.
const sevenSecret=config.secrets_store_secrets?.find(binding=>binding.binding==='SEVENTV_JWT');
if(!sevenSecret?.store_id||!sevenSecret?.secret_name)throw new Error('Configure the 7TV Secrets Store binding before publishing.');
let foundSecret;
for(let page=1;!foundSecret;page++){
    const secrets=await cf(base+'/secrets_store/stores/'+encodeURIComponent(sevenSecret.store_id)+'/secrets?per_page=100&page='+page);
    foundSecret=secrets.find(secret=>secret.name===sevenSecret.secret_name);
    if(secrets.length<100)break;
}
if(!foundSecret||!foundSecret.scopes?.includes('workers'))
    throw new Error('Create '+sevenSecret.secret_name+' in Cloudflare Secrets Store with Workers scope before publishing. No Cloudflare resources have been changed.');
const {key:eventKey}=JSON.parse(await readFile(resolve(root,'streamerbot/private/event-key.json'),'utf8'));
if(typeof eventKey!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(eventKey))throw new Error('Restore the prepared private event key before publishing.');
const keyId=createHash('sha256').update('cvnka-purge:'+eventKey).digest('hex');
const priorKeyId=settings.bindings.find(b=>b.name==='PURGE_KEY_ID')?.text;
if(priorKeyId&&priorKeyId!==keyId)throw new Error('The local event key differs from the active deployment. Restore streamerbot/private/event-key.json before publishing.');
const secretUpdates={PRIVATE_GUIDE_PASSWORD:guidePassword,PURGE_EVENT_KEY:eventKey};
for(const name of ['PRIVATE_GUIDE_SESSION_KEY'])
    if(!settings.bindings.some(b=>b.name===name))secretUpdates[name]=randomBytes(32).toString('base64url');
const zones=await cf('/zones?name=runfast.stream&account.id='+account);
if(zones.length!==1)throw new Error('Expected the runfast.stream zone.');
const zone=zones[0],existingRoutes=await cf('/zones/'+zone.id+'/workers/routes');
const wanted='runfast.stream/cvnka-purge*';
if(existingRoutes.some(r=>r.pattern===wanted&&r.script!==worker))throw new Error('The private route is already owned by another Worker.');
const routes=[{pattern:wanted,zone_id:zone.id}];
if(existingRoutes.some(r=>r.script===worker&&r.pattern!==wanted))throw new Error('The purge Worker has an unexpected route. Review it before publishing.');

let database;
for(let page=1;!database;page++){
    const list=await cf(base+'/d1/database?per_page=100&page='+page);
    database=list.find(d=>d.name===databaseName);
    if(list.length<100)break;
}
if(!database)database=await cf(base+'/d1/database','POST',{name:databaseName});

let namespace;
for(let page=1;!namespace;page++){
    const list=await cf(base+'/storage/kv/namespaces?per_page=100&page='+page);
    namespace=list.find(n=>n.title==='runfast-cvnka-purge-guide');
    if(list.length<100)break;
}
if(!namespace)namespace=await cf(base+'/storage/kv/namespaces','POST',{title:'runfast-cvnka-purge-guide'});
config.main=resolve(site,'src/purge-worker.ts').replaceAll('\\','/');
config.account_id=account;config.routes=routes;
config.vars.PURGE_KEY_ID=keyId;
config.d1_databases[0].database_id=database.uuid;
config.kv_namespaces=[{binding:'PRIVATE_GUIDE_CONTENT',id:namespace.id}];
const deployConfig=resolve(privateDir,'deploy-purge.json');await writeFile(deployConfig,JSON.stringify(config,null,2));
cli(['d1','execute',databaseName,'--config',deployConfig,'--remote','--file',resolve(site,'purge-schema.sql')]);
for(const [key,file]of [['cvnka-purge-guide-v1','guide.json'],['cvnka-purge-login-v1','login.html']]){
    await cf(base+'/storage/kv/namespaces/'+namespace.id+'/values/'+key,'PUT',await readFile(resolve(privateDir,file)),true);
}
// Publish only normal Hugo output. The private HTML stays in KV.
const pagesDir=resolve(privateDir,'pages-release');await mkdir(pagesDir,{recursive:true});
await writeFile(resolve(pagesDir,'wrangler.json'),JSON.stringify({name:'runfast',pages_build_output_dir:resolve(site,'public').replaceAll('\\','/'),compatibility_date:'2026-01-20'}));
cli(['pages','deploy',resolve(site,'public'),'--project-name','runfast','--branch','main','--commit-dirty=true'],pagesDir);
cli(['deploy','--config',deployConfig]);
for(const [name,value]of Object.entries(secretUpdates))
    await cf(base+'/workers/scripts/'+worker+'/secrets','PUT',{name,type:'secret_text',text:value});
cli(['deploy','--config',resolve(root,'wrangler.jsonc')],root);
await writeFile(resolve(privateDir,'last-published.json'),JSON.stringify({published:new Date().toISOString(),release:manifest.created,worker,database:database.uuid,namespace:namespace.id,guide:'https://runfast.stream/cvnka-purge/',overlays:'https://cvnkas-chat-overlay.acidflow.stream/purge/'},null,2));
console.log('Published the private guide, purge API and hosted OBS overlays. Run the production checks before starting the event.');
