// Loopback-only preview. No Cloudflare, Twitch, Streamlabs, or 7TV calls.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateGuide } from '../src/private-guide.ts';
import {privateGuidePassword} from './private-guide-password.mjs';

const directory = new URL('../.private-guide/', import.meta.url);
await mkdir(directory, { recursive: true });
const password = await privateGuidePassword();
const port = 4184;
const access = { url: `http://127.0.0.1:${port}/cvnka-purge/`, password };
await writeFile(new URL('preview-access.json', directory), JSON.stringify(access, null, 2));
const env = {
    PRIVATE_GUIDE_PASSWORD: password,
    PRIVATE_GUIDE_SESSION_KEY: randomBytes(32).toString('base64url'),
    PRIVATE_GUIDE_CONTENT: {
        get: async (key) => key === 'cvnka-purge-login-v1'
            ? readFile(new URL('login.html', directory), 'utf8')
            : JSON.parse(await readFile(new URL('guide.json', directory), 'utf8')),
    },
    CB_RATELIMIT: { limit: async () => ({ success: true }) },
};
const server = createServer(async (incoming, outgoing) => {
    try {
        // Simulate the HTTPS edge only on a server bound to 127.0.0.1.
        const target = new URL(incoming.url, 'https://runfast.stream');
        if (target.origin !== 'https://runfast.stream') throw new Error('Invalid origin');
        const headers = new Headers(incoming.headers);
        if (headers.get('Origin') === `http://127.0.0.1:${port}`) headers.set('Origin', target.origin);
        const init = { method: incoming.method, headers };
        if (incoming.method !== 'GET' && incoming.method !== 'HEAD') {
            init.body = incoming;
            init.duplex = 'half';
        }
        const request = new Request(target, init);
        let response = await privateGuide(request, env);
        if (!response) {
            const site = resolve(fileURLToPath(new URL('site/', directory)));
            const file = resolve(site, `.${decodeURIComponent(target.pathname)}`);
            const types = {'.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml', '.png':'image/png', '.webp':'image/webp', '.ico':'image/x-icon', '.json':'application/json', '.woff2':'font/woff2', '.webmanifest':'application/manifest+json'};
            // Only public theme assets. Never serve generated HTML around the password check.
            if (file.startsWith(site + sep) && types[extname(file)]) {
                try { response = new Response(await readFile(file), {headers: {'Content-Type':types[extname(file)]}}); } catch {}
            }
            response ||= new Response('Not found.', { status: 404 });
        }
        // Secure stays mandatory at the HTTPS edge. This exception is loopback preview only.
        if (response.headers.has('Set-Cookie')) response.headers.set('Set-Cookie', response.headers.get('Set-Cookie').replace('; Secure', ''));
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
        outgoing.writeHead(503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        outgoing.end('Local preview unavailable.');
    }
});
server.listen(port, '127.0.0.1', () => {
    console.log(`Private guide preview: ${access.url}`);
    console.log('Use the password from your private access settings. No username.');
});
