// Render private pages with Runfast's existing theme styles, outside public/.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {preparePrivateImports} from '../../../scripts/private-purge-import.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const privateRoot = resolve(root, '.private-guide');
const doc = JSON.parse(await readFile(resolve(privateRoot, 'guide.json'), 'utf8'));
const rawBody = (await readFile(resolve(privateRoot, 'guide.md'), 'utf8')).trim();
const imports=await preparePrivateImports(resolve(root,'../..'));
const setupImport=imports['CVNKA-Purge'];
const undoImport=imports['CVNKA-Purge-Undo'];
const body = rawBody.replaceAll('<!--SETUP_IMPORT-->', '```text\n' + setupImport + '\n```')
    .replace('<!--UNDO_IMPORT-->', '```text\n' + undoImport + '\n```');
doc.setupImport = setupImport;
doc.undoImport = undoImport;
const content = resolve(privateRoot, 'content');
await mkdir(resolve(content, 'cvnka-purge'), { recursive: true });
await mkdir(resolve(content, 'cvnka-purge-login'), { recursive: true });
const frontMatter = (title, url, toc) => JSON.stringify({
    title, url, type: 'cvnka-purge', toc, breadcrumbs: false, noindex: true, excludeSearch: true,
    outputs: ['HTML'], build: { list: 'never', publishResources: false, render: 'always' },
    sidebar: { exclude: true }, params: { page: { contextMenu: { enable: false } } },
});
await writeFile(resolve(content, 'cvnka-purge/index.md'), `${frontMatter(doc.title, '/cvnka-purge/', true)}\n\n${body}\n`);
const login = `<form method="post" action="/cvnka-purge/login" class="not-prose hx:flex hx:flex-col hx:items-start hx:gap-4" style="width:30%;min-width:min(100%,12rem)">
<img src="/images/nice.webp" alt="" width="100" class="hx:rounded-md">
<div class="hx:w-full">
<label for="guide-password" class="hx:block hx:mb-2">Password</label>
<input id="guide-password" name="password" type="password" autocomplete="current-password" required autofocus class="hx:w-full hx:rounded-lg hx:border hx:border-gray-300 hx:bg-gray-100 hx:px-3 hx:py-2 hx:dark:border-neutral-700 hx:dark:bg-neutral-800">
</div>
<!--PRIVATE_GUIDE_ERROR-->
<button type="submit" class="hx:w-full hx:font-medium hx:cursor-pointer hx:px-6 hx:py-3 hx:rounded-full hx:text-center hx:text-white hx:inline-block hx:bg-primary-600 hx:hover:bg-primary-700 hx:hextra-focus-visible hx:dark:bg-primary-600 hx:dark:hover:bg-primary-700">Open guide</button>
</form>`;
await writeFile(resolve(content, 'cvnka-purge-login/index.md'), `${frontMatter('Emote purge setup', '/cvnka-purge/login/', false)}\n\n${login}\n`);
await writeFile(resolve(privateRoot, 'hugo.json'), JSON.stringify({
    module: { mounts: [{ source: 'content', target: 'content' }, { source: '.private-guide/content', target: 'content' }] },
    services: { googleAnalytics: { ID: '' } },
}, null, 2));
const result = spawnSync('hugo', ['--config', 'hugo.yaml,.private-guide/hugo.json',
    '--destination', '.private-guide/site', '--baseURL', 'https://runfast.stream/'], { cwd: root, stdio: 'inherit', windowsHide: true });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
doc.instructions = body;
delete doc.notice;
doc.html = await readFile(resolve(privateRoot, 'site/cvnka-purge/index.html'), 'utf8');
const loginHtml = await readFile(resolve(privateRoot, 'site/cvnka-purge/login/index.html'), 'utf8');
if (!loginHtml.includes('<!--PRIVATE_GUIDE_ERROR-->')) throw new Error('The login error marker is missing.');
await writeFile(resolve(privateRoot, 'guide.json'), JSON.stringify(doc, null, 2));
await writeFile(resolve(privateRoot, 'login.html'), loginHtml);
await writeFile(resolve(privateRoot, 'SETUP-CVNKA.txt'), `${doc.title}\n\n${body}\n`);
console.log('Private article and login page built with the Runfast Hugo theme. Nothing was published.');
