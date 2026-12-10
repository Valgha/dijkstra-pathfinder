'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build } = require('../scripts/build-pages');
const { createApp } = require('../server');

function buildToTemp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dp-pages-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return build(dir);
}

// GitHub Pages serves the site from /<repo>/, where a root-absolute URL would 404.
function assertLocalFile(dir, from, url) {
  assert.ok(!url.startsWith('/'), `${from}: "${url}" must be relative`);
  const file = path.resolve(dir, path.dirname(from), url);
  assert.ok(fs.existsSync(file), `${from}: "${url}" is missing from the build`);
}

test('static build resolves every reference under a subpath', (t) => {
  const dir = buildToTemp(t);
  const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');

  for (const [, url] of read('index.html').matchAll(/(?:href|src)="([^"]+)"/g)) {
    if (!/^(https:|#)/.test(url)) assertLocalFile(dir, 'index.html', url);
  }
  for (const file of fs.readdirSync(path.join(dir, 'js'))) {
    for (const [, url] of read(`js/${file}`).matchAll(/from '([^']+)'/g)) {
      assertLocalFile(dir, `js/${file}`, url);
    }
  }
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.ok(!manifest.start_url.startsWith('/'), 'start_url must be relative');
  for (const icon of manifest.icons) assertLocalFile(dir, 'manifest.webmanifest', icon.src);
});

// GitHub Pages can't send headers, so the page repeats the server's CSP in a <meta> tag.
test('static page carries the same CSP the server sends', async (t) => {
  const html = fs.readFileSync(path.join(buildToTemp(t), 'index.html'), 'utf8');
  const meta = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
  assert.ok(meta, 'CSP <meta> tag is missing');

  const server = createApp({ log: false });
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const res = await fetch(`http://localhost:${server.address().port}/`);
  const header = res.headers.get('content-security-policy');
  await res.arrayBuffer();

  // Browsers ignore frame-ancestors in a <meta> tag.
  assert.equal(meta[1], header.replace("; frame-ancestors 'none'", ''));
});
