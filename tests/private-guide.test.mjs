import test from 'node:test';
import assert from 'node:assert/strict';
import { privateGuide } from '../src/private-guide.ts';

const password = 'TEST-GUIDE-PASS';
const document = {
    title: 'Private instructions', instructions: 'PRIVATE GUIDE CONTENT',
    html: '<!DOCTYPE html><html><body><article>PRIVATE GUIDE CONTENT</article></body></html>',
    setupImport: 'PRIVATE SETUP IMPORT', undoImport: 'PRIVATE UNDO IMPORT',
};
const loginHtml = '<!DOCTYPE html><html><body><form method="post" action="/cvnka-purge/login"><label>Password<input name="password" type="password"></label><!--PRIVATE_GUIDE_ERROR--><button>Open guide</button></form></body></html>';
const request = (path = '/cvnka-purge/', options = {}) => new Request(`https://runfast.stream${path}`, options);
const loginRequest = (pass = password, origin = 'https://runfast.stream') => request('/cvnka-purge/login', {
    method: 'POST', headers: { Origin: origin }, body: new URLSearchParams({ password: pass }),
});
function fixture(doc = document) {
    let privateReads = 0;
    const env = {
        PRIVATE_GUIDE_PASSWORD: password,
        PRIVATE_GUIDE_SESSION_KEY: 'test-session-signing-key-with-at-least-32-characters',
        PRIVATE_GUIDE_CONTENT: { get: async (key, type) => {
            if (key === 'cvnka-purge-login-v1') { assert.equal(type, 'text'); return loginHtml; }
            assert.equal(key, 'cvnka-purge-guide-v1'); assert.equal(type, 'json');
            privateReads++; return doc;
        } },
        CB_RATELIMIT: { limit: async ({ key }) => { assert.match(key, /^private-guide:/); return { success: true }; } },
    };
    return { env, reads: () => privateReads };
}
async function login(env) {
    const response = await privateGuide(loginRequest(), env);
    assert.equal(response.status, 303);
    return response.headers.get('Set-Cookie').split(';')[0];
}
function privacy(response) {
    assert.match(response.headers.get('Cache-Control'), /no-store/);
    assert.equal(response.headers.get('Cloudflare-CDN-Cache-Control'), 'no-store');
    assert.match(response.headers.get('X-Robots-Tag'), /noindex/);
    assert.equal(response.headers.get('Vary'), 'Cookie');
    assert.equal(response.headers.get('Referrer-Policy'), 'same-origin');
    assert.match(response.headers.get('Content-Security-Policy'), /form-action 'self'/);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
}

test('public pages and the existing emote callback stay outside this handler', async () => {
    const f = fixture();
    for (const path of ['/', '/emotes/twitch-callback', '/twitch/7tv/', '/cvnka-purge-other']) assert.equal(await privateGuide(request(path), f.env), null);
    assert.equal(f.reads(), 0);
});

test('visitors get only a password form; direct downloads cannot expose the guide', async () => {
    const f = fixture();
    for (const path of ['/cvnka-purge', '/cvnka-purge/', '/cvnka-purge/index.html', '/cvnka-purge/login', '/cvnka-purge/setup.txt', '/cvnka-purge/setup.sb.txt', '/cvnka-purge/undo.sb.txt']) {
        const response = await privateGuide(request(path), f.env);
        assert.equal(response.status, path.endsWith('.txt') ? 401 : 200);
        const html = await response.text();
        assert.match(html, /name="password"/);
        assert.doesNotMatch(html, /username|PRIVATE GUIDE|PRIVATE SETUP|PRIVATE UNDO|TEST-GUIDE-PASS/);
        assert.equal(response.headers.get('WWW-Authenticate'), null);
        privacy(response);
    }
    assert.equal(f.reads(), 0);
});

test('only the exact password opens a session, with no username', async () => {
    const f = fixture();
    for (const wrong of ['', 'test-guide-pass', 'Test-Guide-Pass', 'TEST-GUIDE-PASS ', '<script>bad()</script>']) {
        const response = await privateGuide(loginRequest(wrong), f.env);
        assert.equal(response.status, 401);
        assert.match(await response.text(), /Incorrect password/);
        assert.equal(response.headers.get('Set-Cookie'), null);
        privacy(response);
    }
    const response = await privateGuide(loginRequest(), f.env);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('Location'), '/cvnka-purge/');
    const cookie = response.headers.get('Set-Cookie');
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/cvnka-purge']) assert.ok(cookie.includes(flag));
    assert.doesNotMatch(cookie, /TEST-GUIDE-PASS/);
    assert.equal(f.reads(), 0);
});

test('a session allows the Hugo article and exact download strings', async () => {
    const f = fixture();
    const Cookie = await login(f.env);
    for (const [path, expected] of [['', document.html], ['setup.sb.txt', document.setupImport], ['undo.sb.txt', document.undoImport]]) {
        const response = await privateGuide(request(`/cvnka-purge/${path}`, { headers: { Cookie } }), f.env);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), expected);
        privacy(response);
    }
    const text = await privateGuide(request('/cvnka-purge/setup.txt', { headers: { Cookie } }), f.env);
    assert.match(await text.text(), /PRIVATE GUIDE CONTENT/);
    assert.match(text.headers.get('Content-Disposition'), /^attachment;/);
});

test('tampered cookies and rotated passwords or signing keys cannot open the article', async () => {
    const f = fixture();
    const cookie = await login(f.env);
    for (const Cookie of ['runfast-guide=TEST-GUIDE-PASS', cookie.replace(/\d/, '0'), cookie.slice(0, -4) + 'aaaa']) {
        const response = await privateGuide(request('/cvnka-purge/', { headers: { Cookie } }), f.env);
        assert.doesNotMatch(await response.text(), /PRIVATE GUIDE CONTENT/);
    }
    for (const override of [{ PRIVATE_GUIDE_PASSWORD: 'NEW' }, { PRIVATE_GUIDE_SESSION_KEY: 'a-different-session-signing-key-123456789' }]) {
        const response = await privateGuide(request('/cvnka-purge/setup.txt', { headers: { Cookie: cookie } }), { ...f.env, ...override });
        assert.equal(response.status, 401);
    }
    assert.equal(f.reads(), 0);
});

test('signed but expired or excessively long sessions are refused', async () => {
    const f = fixture();
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(f.env.PRIVATE_GUIDE_SESSION_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const nonce = 'a'.repeat(32);
    for (const offset of [-1, 43260]) {
        const expiry = Math.floor(Date.now() / 1000) + offset;
        const signature = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`session:${expiry}.${nonce}:${password}`))).toString('base64url');
        const response = await privateGuide(request('/cvnka-purge/setup.txt', { headers: { Cookie: `runfast-guide=${expiry}.${nonce}.${signature}` } }), f.env);
        assert.equal(response.status, 401);
    }
    assert.equal(f.reads(), 0);
});

test('cross-origin posts, oversized forms and non-form bodies are rejected', async () => {
    const f = fixture();
    assert.equal((await privateGuide(loginRequest(password, 'https://other.example'), f.env)).status, 403);
    assert.equal((await privateGuide(loginRequest(password, ''), f.env)).status, 403);
    assert.equal((await privateGuide(loginRequest('x'.repeat(5000)), f.env)).status, 413);
    assert.equal((await privateGuide(request('/cvnka-purge/login', { method: 'POST', headers: { Origin: 'https://runfast.stream', 'Content-Type': 'application/json' }, body: '{}' }), f.env)).status, 415);
    assert.equal(f.reads(), 0);
});

test('missing configuration, rate limits and provider failures close the route', async () => {
    const f = fixture();
    for (const override of [{ PRIVATE_GUIDE_PASSWORD: undefined }, { PRIVATE_GUIDE_SESSION_KEY: undefined }, { PRIVATE_GUIDE_CONTENT: undefined }, { CB_RATELIMIT: undefined }]) {
        const response = await privateGuide(request(), { ...f.env, ...override });
        assert.equal(response.status, 404); privacy(response);
    }
    const limited = await privateGuide(request(), { ...f.env, CB_RATELIMIT: { limit: async () => ({ success: false }) } });
    assert.equal(limited.status, 429); privacy(limited);
    const broken = await privateGuide(request(), { ...f.env, PRIVATE_GUIDE_CONTENT: { get: async () => { throw new Error('PRIVATE PROVIDER ERROR'); } } });
    assert.equal(broken.status, 503); assert.doesNotMatch(await broken.text(), /PRIVATE/); privacy(broken);
});

test('HTTP, unknown routes, HEAD and alternate origins never bypass the form', async () => {
    const f = fixture();
    const insecure = await privateGuide(new Request('http://runfast.stream/cvnka-purge/'), f.env);
    assert.equal(insecure.status, 426); privacy(insecure);
    const alternate = await privateGuide(new Request('https://example.workers.dev/cvnka-purge/setup.txt'), f.env);
    assert.equal(alternate.status, 401);
    for (const path of ['/cvnka-purge/private.json', '/cvnka-purge/%2fsetup.sb.txt', '/cvnka-purge/%ZZ']) assert.equal((await privateGuide(request(path), f.env)).status, 404);
    const head = await privateGuide(request('/cvnka-purge/setup.txt', { method: 'HEAD' }), f.env);
    assert.equal(head.status, 401); assert.equal(await head.text(), '');
    assert.equal((await privateGuide(request('/cvnka-purge/', { method: 'POST' }), f.env)).status, 405);
});

test('missing draft downloads and invalid guide documents are unavailable', async () => {
    const f = fixture({ title: 'Draft', instructions: 'Pending.', html: '<!DOCTYPE html><html>Draft</html>' });
    const Cookie = await login(f.env);
    assert.equal((await privateGuide(request('/cvnka-purge/undo.sb.txt', { headers: { Cookie } }), f.env)).status, 404);
    for (const doc of [null, { instructions: 123 }]) {
        const invalid = fixture(doc);
        assert.equal((await privateGuide(request('/cvnka-purge/', { headers: { Cookie } }), invalid.env)).status, 503);
    }
});
