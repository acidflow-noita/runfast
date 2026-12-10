import type {PurgeEnv} from './purge-env';

export type AuthEnv=Pick<PurgeEnv,'PURGE_EVENT_KEY'>;
const encoder=new TextEncoder();
async function digest(value:string){return new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value)));}
const base64=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export async function purgeDigest(value:string){return [...await digest(value)].map(x=>x.toString(16).padStart(2,'0')).join('');}
export const purgeEventId=(env:AuthEnv)=>purgeDigest('cvnka-purge:'+env.PURGE_EVENT_KEY);
export const purgeTestKey=async(key:string)=>base64(await digest('cvnka-purge:test:'+key));
function same(a:Uint8Array,b:Uint8Array){let difference=0;for(let i=0;i<a.length;i++)difference|=a[i]^b[i];return difference===0;}

// One event key, supplied by the private import. No Twitch login or session store.
export async function authorizePurge(request:Request,env:AuthEnv):Promise<{eventId:string;credentialId:string;role:'production'|'test'}|null>{
    if(!env.PURGE_EVENT_KEY||!/^[A-Za-z0-9_-]{43}$/.test(env.PURGE_EVENT_KEY))return null;
    const match=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('Authorization')||'');
    if(!match)return null;
    const given=await digest(match[1]);
    const production=same(given,await digest(env.PURGE_EVENT_KEY));
    const test=same(given,await digest(await purgeTestKey(env.PURGE_EVENT_KEY)));
    if(!production&&!test)return null;
    return {eventId:await purgeEventId(env),credentialId:await purgeDigest(match[1]),role:production?'production':'test'};
}
