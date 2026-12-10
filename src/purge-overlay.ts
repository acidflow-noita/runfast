import {authorizePurge,type AuthEnv} from './purge-auth.ts';
import type {PurgeEnv} from './purge-env';

const BASE='/cvnka-purge-api/overlay/';
type Frame={channel:'cvnka.purge'|'cvnka.purge.test';type:'state'|'alert';data:Record<string,any>};
type OverlayEnv=AuthEnv&Pick<PurgeEnv,'DB'|'CB_RATELIMIT'|'PURGE_OVERLAYS'|'PURGE_API_ENABLED'>;
const headers={'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow'};
const reply=(status:string,code=200)=>Response.json({status},{status:code,headers});
export async function purgeOverlay(request:Request,env:OverlayEnv):Promise<Response|null>{
    const url=new URL(request.url);
    if(!url.pathname.startsWith(BASE))return null;
    if(url.protocol!=='https:'||!env.PURGE_OVERLAYS)return reply('unavailable',503);
    const path=url.pathname.slice(BASE.length),relay=env.PURGE_OVERLAYS.get(env.PURGE_OVERLAYS.idFromName('cvnka-purge'));
    if(['test','production'].includes(path)&&request.method==='GET'){
        if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket')return reply('websocket-required',426);
        if(request.headers.get('Origin')!=='https://cvnkas-chat-overlay.acidflow.stream')return reply('forbidden',403);
        const limit=await env.CB_RATELIMIT.limit({key:'purge-viewer:'+(request.headers.get('CF-Connecting-IP')||'unknown')});
        if(!limit.success)return reply('rate-limited',429);
        return relay.fetch(new Request('https://relay/'+path,{headers:request.headers}));
    }
    if(!['publish','check'].includes(path)||request.method!==(path==='check'?'GET':'POST'))return reply('not-found',404);
    try{
        const auth=await authorizePurge(request,env);
        if(!auth)return reply('unauthorized',401);
        if(await env.DB.prepare('SELECT key_id FROM purge_day_revoked_keys WHERE key_id IN (?, ?)').bind(auth.eventId,auth.credentialId).first())return reply('ended',403);
        if(path==='check')return reply('ready');
        if(!request.headers.get('Content-Type')?.startsWith('application/json')||Number(request.headers.get('Content-Length'))>65536)return reply('invalid',400);
        const reader=request.body?.getReader();if(!reader)return reply('invalid',400);
        let size=0,text='';const decoder=new TextDecoder();
        while(true){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>65536){await reader.cancel();return reply('invalid',400);}text+=decoder.decode(part.value,{stream:true});}
        let frames:Frame[];try{frames=JSON.parse(text+decoder.decode()).frames;}catch{return reply('invalid',400);}
        if(!Array.isArray(frames)||frames.length>32||!frames.length)return reply('invalid',400);
        for(const frame of frames){
            if(!frame||!['cvnka.purge','cvnka.purge.test'].includes(frame.channel)||!['state','alert'].includes(frame.type)||!frame.data||typeof frame.data!=='object'||Array.isArray(frame.data))return reply('invalid',400);
            if(auth.role==='test'&&frame.channel!=='cvnka.purge.test')return reply('test-connection-only',403);
            if(frame.type==='alert'&&(typeof frame.data.id!=='string'||frame.data.id.length>200))return reply('invalid',400);
        }
        return relay.fetch(new Request('https://relay/publish',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({frames})}));
    }catch{return reply('unavailable',503);}
}

export class PurgeOverlayRelay{
    state:DurableObjectState;
    latest:Record<string,{frame:Frame;at:number}>={};
    seen=new Set<string>();
    lastSaved=0;
    constructor(state:DurableObjectState){
        this.state=state;
        state.blockConcurrencyWhile(async()=>{this.latest=await state.storage.get('latest')||{};});
    }
    async fetch(request:Request):Promise<Response>{
        const path=new URL(request.url).pathname.slice(1);
        if(['test','production'].includes(path)&&request.headers.get('Upgrade')?.toLowerCase()==='websocket'){
            const pair=new WebSocketPair(),client=pair[0],server=pair[1];
            this.state.acceptWebSocket(server,[path]);
            const current=this.latest[path];
            if(current&&Date.now()-current.at<30000){
                const frame=structuredClone(current.frame);
                // Preserve the broadcaster's clock offset on a fresh OBS connection.
                frame.data.now=Number(frame.data.now)+Date.now()-current.at;
                server.send(JSON.stringify(frame));
            }
            return new Response(null,{status:101,webSocket:client});
        }
        if(path!=='publish'||request.method!=='POST')return reply('not-found',404);
        const {frames}=await request.json<{frames:Frame[]}>();
        let stateChanged=false;
        for(const frame of frames){
            const channel=frame.channel==='cvnka.purge.test'?'test':'production';
            if(frame.type==='alert'){
                const id=channel+':'+frame.data.id;
                if(this.seen.has(id))continue;
                this.seen.add(id);if(this.seen.size>4096)this.seen.delete(this.seen.values().next().value!);
            }else{this.latest[channel]={frame,at:Date.now()};stateChanged=true;}
            for(const socket of this.state.getWebSockets(channel)){
                try{socket.send(JSON.stringify(frame));}catch{try{socket.close(1011,'Reconnect');}catch{}}
            }
        }
        if(stateChanged&&Date.now()-this.lastSaved>5000){await this.state.storage.put('latest',this.latest);this.lastSaved=Date.now();}
        return reply('ok');
    }
    // Browser sources are read-only. They cannot inject a purge or test event.
    webSocketMessage(socket:WebSocket){socket.close(1008,'Read-only overlay');}
    webSocketClose(socket:WebSocket){try{socket.close();}catch{}}
    webSocketError(socket:WebSocket){try{socket.close();}catch{}}
}
