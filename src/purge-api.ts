import { authorizePurge, type AuthEnv } from './purge-auth.ts';
import type {PurgeEnv as WorkerEnv} from './purge-env';

const BASE = '/cvnka-purge-api';
const SET = '01GJMVE0HG000B7KWN3FNPZGFB';
const OWNER = '01GJMVB3RR000024X2J42SSRJQ';
const BOT = '01H6M38F4R000DB8T06388XCF4';
const idPattern = /^(?:[0-7][0-9A-HJKMNP-TV-Z]{25}|[0-9a-f]{24})$/i;
const requestPattern = /^[A-Za-z0-9:._-]{1,180}$/;
type Operation = { request_id: string; emote_id: string; status: string };
type PurgeEnv = AuthEnv & Pick<WorkerEnv, 'DB' | 'CB_RATELIMIT' | 'PURGE_API_ENABLED' | 'SEVENTV_JWT' | 'PURGE_OVERLAYS'>;

function reply(status: string, code = 200) {
    return Response.json({ status }, { status: code, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' } });
}
/** The only permitted mutation is removal from cvnka's fixed set. */
export async function purgeApi(request: Request, env: PurgeEnv, upstream: typeof fetch = fetch): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.pathname !== BASE && !url.pathname.startsWith(`${BASE}/`)) return null;
    if (url.protocol !== 'https:' || env.PURGE_API_ENABLED !== 'true' || !env.PURGE_EVENT_KEY || !env.SEVENTV_JWT) return reply('unavailable', 404);
    let authorization;
    try { authorization = await authorizePurge(request, env); } catch { return reply('unavailable', 503); }
    if (!authorization) {
        const limit = await env.CB_RATELIMIT.limit({ key: `purge-auth:${request.headers.get('CF-Connecting-IP') || 'unknown'}` });
        return reply('unauthorized', limit.success ? 401 : 429);
    }
    const keyId = authorization.eventId;
    const path = url.pathname.slice(BASE.length);
    if (authorization.role !== 'production') {
        if (path === '/end' && request.method === 'POST') {
            await env.DB.prepare('INSERT OR IGNORE INTO purge_day_revoked_keys (key_id) VALUES (?)').bind(authorization.credentialId).run();
            return reply('ended');
        }
        return reply('test-connection-only', 403);
    }
    const bearer = async () => {
        const value = (await env.SEVENTV_JWT.get()).trim().replace(/^Bearer(?:\s+|$)/i, '').trim();
        if (!value || /[\s\x00-\x1f\x7f]/.test(value)) throw new Error('7TV secret unavailable');
        return value;
    };
    const graph = async (query: string, variables: Record<string, string> = {}, token?: string) => {
        token ??= await bearer();
        const response = await upstream('https://7tv.io/v3/gql', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(10000),
        });
        if (response.status >= 500) throw new Error('uncertain upstream response');
        if (!response.ok) return null;
        const result = await response.json() as any;
        return result.errors ? null : result.data;
    };
    const membership = async () => {
        const response = await upstream(`https://7tv.io/v3/emote-sets/${SET}`, { signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error('set unavailable');
        const set = await response.json() as any;
        if (set.id !== SET || set.owner?.id !== OWNER || !Array.isArray(set.emotes)) throw new Error('wrong set');
        return new Set<string>(set.emotes.map((e: any) => String(e.id).toUpperCase()));
    };
    const update = async (id: string, status: string) => {
        await env.DB.prepare('UPDATE purge_day_requests SET status = ? WHERE request_id = ?').bind(status, id).run();
        return reply(status);
    };
    try {
        const revoked = await env.DB.prepare('SELECT key_id FROM purge_day_revoked_keys WHERE key_id = ?').bind(keyId).first();
        if (path === '/end' && request.method === 'POST') {
            await env.DB.prepare('INSERT OR IGNORE INTO purge_day_revoked_keys (key_id) VALUES (?)').bind(keyId).run();
            if (env.PURGE_OVERLAYS) {
                const relay = env.PURGE_OVERLAYS.get(env.PURGE_OVERLAYS.idFromName('cvnka-purge'));
                const frames = ['cvnka.purge', 'cvnka.purge.test'].map(channel => ({ channel, type: 'state', data: { phase: 'ended', now: Date.now(), deadline: 0 } }));
                const closed = await relay.fetch(new Request('https://relay/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ frames }) }));
                if (!closed.ok) return reply('unavailable', 503);
            }
            return reply('ended');
        }
        if (revoked) return reply('ended', 403);
        if (path === '/check' && request.method === 'GET') {
            const data = await graph('query { actor { id editor_of { permissions user { id } } } }');
            if (data?.actor?.id !== BOT || !data.actor.editor_of?.some((e: any) => e.user?.id === OWNER && (Number(e.permissions) & 17) !== 0)) return reply('editor-access-missing', 403);
            await membership();
            return reply('ready');
        }
        if (path.startsWith('/status/') && request.method === 'GET') {
            const requestId = decodeURIComponent(path.slice(8));
            if (!requestPattern.test(requestId)) return reply('invalid', 400);
            const id = `${keyId}:${requestId}`;
            const operation = await env.DB.prepare('SELECT request_id, emote_id, status FROM purge_day_requests WHERE request_id = ?').bind(id).first<Operation>();
            if (!operation) return reply('pending'); // A timed-out request may still be in flight. Never retry it blindly.
            if (operation.status === 'pending' && !(await membership()).has(operation.emote_id.toUpperCase())) return update(id, 'removed');
            return reply(operation.status);
        }
        if (path !== '/remove' || request.method !== 'POST') return reply('not-found', 404);
        if (!request.headers.get('Content-Type')?.startsWith('application/json')) return reply('invalid', 415);
        if (Number(request.headers.get('Content-Length')) > 1024) return reply('invalid', 413);
        const text = await request.text();
        if (text.length > 1024) return reply('invalid', 413);
        let input: any;
        try { input = JSON.parse(text); } catch { return reply('invalid', 400); }
        if (!input || typeof input.requestId !== 'string' || !requestPattern.test(input.requestId) || typeof input.emoteId !== 'string' || !idPattern.test(input.emoteId)
            || Object.keys(input).some(k => k !== 'requestId' && k !== 'emoteId')) return reply('invalid', 400);
        const id = `${keyId}:${input.requestId}`;
        const inserted = await env.DB.prepare("INSERT OR IGNORE INTO purge_day_requests (request_id, emote_id, status) VALUES (?, ?, 'pending')").bind(id, input.emoteId).run();
        if (!inserted.meta.changes) {
            const previous = await env.DB.prepare('SELECT request_id, emote_id, status FROM purge_day_requests WHERE request_id = ?').bind(id).first<Operation>();
            return previous && previous.emote_id === input.emoteId ? reply(previous.status) : reply('conflict', 409);
        }
        let present: Set<string>;
        try { present = await membership(); } catch { return update(id, 'failed'); } // No write has been sent.
        if (!present.has(input.emoteId.toUpperCase())) return update(id, 'absent');
        let token: string;
        try { token = await bearer(); } catch { return update(id, 'failed'); } // No 7TV mutation was sent.
        try {
            const result = await graph('mutation Remove($set: ObjectID!, $emote: ObjectID!) { emoteSet(id: $set) { emotes(id: $emote, action: REMOVE) { id } } }', { set: SET, emote: input.emoteId }, token);
            const remains = (await membership()).has(input.emoteId.toUpperCase());
            if (!remains) return update(id, 'removed');
            if (!result) return update(id, 'failed');
            return reply('pending');
        } catch { return reply('pending'); }
    } catch { return reply('unavailable', 503); }
}
