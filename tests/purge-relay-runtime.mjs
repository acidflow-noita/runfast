// Exercise actual WebSocket upgrades and Durable Object behavior in workerd.
import {Miniflare} from 'miniflare';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
const bundled=await build({stdin:{contents:`export {PurgeOverlayRelay} from './src/purge-overlay.ts'; export default {fetch(request,env){return env.PURGE_OVERLAYS.get(env.PURGE_OVERLAYS.idFromName('test')).fetch(request);}};`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'browser'});
const mf=new Miniflare({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-01-20',durableObjects:{PURGE_OVERLAYS:{className:'PurgeOverlayRelay',useSQLite:true}}});
const sockets=[];
const next=(socket,type='message')=>new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('No '+type+' from relay')),5000);
    socket.addEventListener(type,event=>{clearTimeout(timeout);resolve(event);},{once:true});
});
try{
    const connect=async channel=>{const response=await mf.dispatchFetch('https://relay/'+channel,{headers:{Upgrade:'websocket'}});assert.equal(response.status,101);const socket=response.webSocket;socket.accept();sockets.push(socket);return socket;};
    const testSocket=await connect('test'),production=await connect('production');
    let productionMessages=0;production.addEventListener('message',()=>productionMessages++);
    const now=Date.now(),frame={channel:'cvnka.purge.test',type:'state',data:{phase:'protection',now,deadline:now+600000,round:1}};
    const waiting=next(testSocket);
    assert.equal((await mf.dispatchFetch('https://relay/publish',{method:'POST',body:JSON.stringify({frames:[frame]})})).status,200);
    assert.deepEqual(JSON.parse((await waiting).data),frame);
    const lateResponse=await mf.dispatchFetch('https://relay/test',{headers:{Upgrade:'websocket'}});
    const late=lateResponse.webSocket;sockets.push(late);const latest=next(late);late.accept();
    assert.equal(JSON.parse((await latest).data).data.phase,'protection','late viewer gets latest state');
    assert.equal(productionMessages,0,'Test frames do not reach Production');
    const closed=next(testSocket,'close');testSocket.send('attempted injection');
    assert.equal((await closed).code,1008,'browser cannot publish');
    console.log('workerd relay passed: real upgrades, delivery, channel isolation, reconnect state and read-only viewers.');
}finally{for(const socket of sockets)try{socket.close();}catch{}await mf.dispose();}
