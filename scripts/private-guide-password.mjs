import {readFile} from 'node:fs/promises';

// Private deployment input. Never put the live password in tracked source.
export async function privateGuidePassword() {
    if (process.env.PRIVATE_GUIDE_PASSWORD) return process.env.PRIVATE_GUIDE_PASSWORD;
    let settings;
    try { settings = JSON.parse(await readFile(new URL('../.private-guide/access.json', import.meta.url), 'utf8')); }
    catch { throw new Error('Set PRIVATE_GUIDE_PASSWORD or add password to the ignored .private-guide/access.json file.'); }
    if (typeof settings.password !== 'string' || !settings.password) throw new Error('The private guide password is missing.');
    return settings.password;
}
