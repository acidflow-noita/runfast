import type {PurgeEnv} from './purge-env.ts';
import {privateGuide} from './private-guide.ts';
import {purgeOverlay} from './purge-overlay.ts';
import {purgeApi} from './purge-api.ts';
export {PurgeOverlayRelay} from './purge-overlay.ts';

export default {
    async fetch(request:Request,env:PurgeEnv):Promise<Response>{
        return await purgeOverlay(request,env)
            || await purgeApi(request,env)
            || await privateGuide(request,env)
            || new Response('Not found.',{status:404});
    },
} satisfies ExportedHandler<PurgeEnv>;
