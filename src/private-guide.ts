import type {PurgeEnv} from './purge-env';
// Hugo renders both pages. KV keeps their content out of public assets.
const BASE = '/cvnka-purge';
const COOKIE = 'runfast-guide';
const SESSION_SECONDS = 12 * 60 * 60;
const encoder = new TextEncoder();

type GuideDocument = { title: string; instructions: string; html: string; setupImport?: string; undoImport?: string };
type GuideEnv = Pick<PurgeEnv, 'PRIVATE_GUIDE_PASSWORD' | 'PRIVATE_GUIDE_SESSION_KEY' | 'PRIVATE_GUIDE_CONTENT' | 'CB_RATELIMIT'>;

const privacyHeaders = {
    'Cache-Control': 'private, no-store, max-age=0',
    'CDN-Cache-Control': 'no-store',
    'Cloudflare-CDN-Cache-Control': 'no-store',
    'Vary': 'Cookie',
    'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function respond(request: Request, body: string, status = 200, extra: Record<string, string> = {}) {
    const headers = { 'Content-Type': 'text/plain; charset=utf-8', ...privacyHeaders, ...extra };
    if (headers['Content-Type'].startsWith('text/html')) {
        // Hugo's native code-copy controls include an inline script. Authorize
        // this rendered document with a fresh nonce, without changing the theme.
        const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))));
        body = body.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`);
        headers['Content-Security-Policy'] = headers['Content-Security-Policy'].replace("script-src 'self'", `script-src 'self' 'nonce-${nonce}'`);
    }
    return new Response(request.method === 'HEAD' ? null : body, {
        status, headers,
    });
}

export { respond as guideResponse };

const encode = (value: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(value)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function sessionKey(env: GuideEnv) {
    return crypto.subtle.importKey('raw', encoder.encode(env.PRIVATE_GUIDE_SESSION_KEY!),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function validSession(request: Request, env: GuideEnv, key: CryptoKey) {
    const cookie = (request.headers.get('Cookie') || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${COOKIE}=`));
    if (!cookie) return false;
    const match = /^(\d{10})\.([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})$/.exec(cookie.slice(COOKIE.length + 1));
    if (!match) return false;
    const [, expiry, nonce, signature] = match;
    const now = Math.floor(Date.now() / 1000);
    if (Number(expiry) <= now || Number(expiry) > now + SESSION_SECONDS) return false;
    return crypto.subtle.verify('HMAC', key, decode(signature),
        encoder.encode(`session:${expiry}.${nonce}:${env.PRIVATE_GUIDE_PASSWORD}`));
}

async function loginPage(request: Request, env: GuideEnv, status = 200, error = false) {
    const html = await env.PRIVATE_GUIDE_CONTENT!.get('cvnka-purge-login-v1', 'text');
    if (!html) return respond(request, 'The guide is unavailable.', 503);
    return respond(request, html.replace('<!--PRIVATE_GUIDE_ERROR-->', error ? '<p role="alert">Incorrect password.</p>' : ''),
        status, { 'Content-Type': 'text/html; charset=utf-8' });
}

function validDocument(value: unknown): value is GuideDocument {
    if (!value || typeof value !== 'object') return false;
    const doc = value as GuideDocument;
    return typeof doc.title === 'string' && typeof doc.instructions === 'string'
        && typeof doc.html === 'string' && doc.html.startsWith('<!DOCTYPE html>')
        && [doc.setupImport, doc.undoImport].every(x => x === undefined || typeof x === 'string');
}

/** Returns null only outside this area. Private routes never fall through to static files. */
export async function privateGuide(request: Request, env: GuideEnv): Promise<Response | null> {
    const url = new URL(request.url);
    let path: string;
    try { path = decodeURIComponent(url.pathname); }
    catch { return url.pathname.startsWith(BASE) ? respond(request, 'Not found.', 404) : null; }
    if (path !== BASE && !path.startsWith(`${BASE}/`)) return null;
    if (url.protocol !== 'https:') return respond(request, 'HTTPS is required.', 426);
    if (!env.PRIVATE_GUIDE_PASSWORD || !env.PRIVATE_GUIDE_SESSION_KEY || env.PRIVATE_GUIDE_SESSION_KEY.length < 32
        || !env.PRIVATE_GUIDE_CONTENT || !env.CB_RATELIMIT) return respond(request, 'Not found.', 404);

    try {
        const file = path === BASE ? '' : path.slice(BASE.length + 1);
        const login = file === 'login' || file === 'login/';
        if (!['', 'index.html', 'login', 'login/', 'setup.txt', 'setup.sb.txt', 'undo.sb.txt'].includes(file)) return respond(request, 'Not found.', 404);
        if (request.method !== 'GET' && request.method !== 'HEAD' && !(login && request.method === 'POST')) {
            return respond(request, 'Method not allowed.', 405, { Allow: login ? 'GET, HEAD, POST' : 'GET, HEAD' });
        }
        const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
        const { success } = await env.CB_RATELIMIT.limit({ key: `private-guide:${ip}` });
        if (!success) return respond(request, 'Please try again in a minute.', 429, { 'Retry-After': '60' });

        const key = await sessionKey(env);
        if (login && request.method === 'POST') {
            if (request.headers.get('Origin') !== url.origin) return respond(request, 'Forbidden.', 403);
            if (!request.headers.get('Content-Type')?.startsWith('application/x-www-form-urlencoded')) return respond(request, 'Unsupported form.', 415);
            if (Number(request.headers.get('Content-Length')) > 4096) return respond(request, 'Form too large.', 413);
            const reader = request.body?.getReader();
            if (!reader) return respond(request, 'Missing form.', 400);
            const chunks: Uint8Array[] = [];
            let size = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.length;
                if (size > 4096) { await reader.cancel(); return respond(request, 'Form too large.', 413); }
                chunks.push(value);
            }
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
            const supplied = new URLSearchParams(new TextDecoder().decode(bytes)).get('password') || '';
            const expected = await crypto.subtle.sign('HMAC', key, encoder.encode(`password:${env.PRIVATE_GUIDE_PASSWORD}`));
            if (!await crypto.subtle.verify('HMAC', key, expected, encoder.encode(`password:${supplied}`))) return await loginPage(request, env, 401, true);
            const expiry = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
            const nonce = encode(crypto.getRandomValues(new Uint8Array(24)));
            const signature = encode(await crypto.subtle.sign('HMAC', key, encoder.encode(`session:${expiry}.${nonce}:${env.PRIVATE_GUIDE_PASSWORD}`)));
            return respond(request, '', 303, {
                Location: `${BASE}/`,
                'Set-Cookie': `${COOKIE}=${expiry}.${nonce}.${signature}; Path=${BASE}; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Strict`,
            });
        }
        if (!await validSession(request, env, key)) return await loginPage(request, env, !file || file === 'index.html' || login ? 200 : 401);
        if (login) return respond(request, '', 303, { Location: `${BASE}/` });
        const doc: unknown = await env.PRIVATE_GUIDE_CONTENT.get('cvnka-purge-guide-v1', 'json');
        if (!validDocument(doc)) return respond(request, 'The guide is unavailable.', 503);
        if (!file || file === 'index.html') return respond(request, doc.html, 200, { 'Content-Type': 'text/html; charset=utf-8' });
        const body = file === 'setup.txt' ? `${doc.title}\n\n${doc.instructions}\n` : file === 'setup.sb.txt' ? doc.setupImport : doc.undoImport;
        if (!body) return respond(request, 'This download is not available yet.', 404);
        return respond(request, body, 200, { 'Content-Disposition': `attachment; filename="CVNKA-Purge-${file}"` });
    } catch {
        return respond(request, 'The guide is unavailable.', 503);
    }
}
