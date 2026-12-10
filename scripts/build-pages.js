'use strict';

// Assembles the static playground for GitHub Pages into dist/. The page runs the
// algorithm in the browser, so only the JSON API needs the Node server.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function build(outDir = path.join(ROOT, 'dist')) {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'public'), outDir, { recursive: true });
  // server.js serves this file at /lib/dijkstra.js; mirror that layout.
  fs.mkdirSync(path.join(outDir, 'lib'));
  fs.copyFileSync(path.join(ROOT, 'src', 'dijkstra.js'), path.join(outDir, 'lib', 'dijkstra.js'));
  return outDir;
}

if (require.main === module) {
  console.log(`Static site written to ${build()}`);
}

module.exports = { build };
