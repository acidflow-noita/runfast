import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';

export function database() {
    const sqlite=new DatabaseSync(':memory:');
    sqlite.exec(readFileSync(new URL('../../purge-schema.sql',import.meta.url),'utf8'));
    const prepare=sql=>{
        const bind=(...args)=>({
            first:async()=>sqlite.prepare(sql).get(...args)||null,
            run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}}),
        });
        return {...bind(),bind};
    };
    return {prepare,sqlite};
}
