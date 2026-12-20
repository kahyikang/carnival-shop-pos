import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createPreviewServer} from '../scripts/serve.mjs';

test('local preview serves the app and keeps project/private files inaccessible', async t => {
  const server = createPreviewServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const base = 'http://127.0.0.1:' + server.address().port;

  await t.test('HTML, ES modules, CSS and HEAD requests work', async () => {
    const index = await fetch(base + '/');
    assert.equal(index.status, 200);
    assert.match(index.headers.get('content-type'), /text\/html/);
    assert.match(await index.text(), /Carnival Shop POS/);
    for (const [path, type] of [['/app.js', 'text/javascript'], ['/pricing.js', 'text/javascript'], ['/style.css', 'text/css']]) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200);
      assert.ok(response.headers.get('content-type').startsWith(type));
      await response.arrayBuffer();
    }
    const head = await fetch(base + '/', {method:'HEAD'});
    assert.equal(head.status, 200);
    assert.ok(Number(head.headers.get('content-length')) > 0);
    assert.equal(await head.text(), '');
  });

  await t.test('private files, traversal and directory listings are blocked', async () => {
    for (const path of ['/private/stock.json', '/private/seed_stock.sql', '/.env', '/README.md', '/db/schema.sql', '/%2e%2e%2fprivate/stock.json', '/%2e%2e%5cprivate%5cstock.json', '/%2e%2e%2fdocs', '/missing']) {
      const response = await fetch(base + path);
      assert.equal(response.status, 404, path);
      assert.equal(await response.text(), '', path);
    }
  });

  await t.test('malformed paths and write requests are rejected', async () => {
    const malformed = await fetch(base + '/%ZZ');
    assert.equal(malformed.status, 400);
    const post = await fetch(base + '/', {method:'POST', body:'test only'});
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
  });
});

test('demo preview does not serve the configured live database connection', async t => {
  const server=createPreviewServer({demo:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve())));
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/config.js');
  assert.equal(response.status,200);
  assert.equal(await response.text(),'window.POS_CONFIG = { localDemo: true };\n');
});
