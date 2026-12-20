import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('checkout migration changes only availability, leaving original calculations and ID replay intact',async()=>{
  const original=await readFile(new URL('../db/schema.sql',import.meta.url),'utf8');
  const migration=await readFile(new URL('../db/migrations/001_admin_merchandise.sql',import.meta.url),'utf8');
  const body=sql=>sql.match(/create (?:or replace )?function public\.pos_checkout\([\s\S]*?as \$\$([\s\S]*?)\$\$;/i)[1]
    .replace(/--[^\r\n]*/g,'').replace(/\s+/g,'').replace(/;$/,'');
  assert.equal(body(migration).replace('ornotr.active',''),body(original));
});
