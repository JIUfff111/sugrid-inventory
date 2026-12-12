const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const distDir = process.env.NEXT_DIST_DIR?.trim() || '.next';
const cssDirectory = path.join(root, distDir, 'static', 'css');
const cssFiles = fs.readdirSync(cssDirectory).filter(file => file.endsWith('.css'));

assert(cssFiles.length > 0, `No production CSS files found in ${cssDirectory}`);

const css = cssFiles.map(file => fs.readFileSync(path.join(cssDirectory, file), 'utf8')).join('\n');
assert(!css.includes('@media source('), 'Tailwind source() directive must be compiled before delivery');
assert(!css.includes('@theme'), 'Tailwind theme directive must be compiled before delivery');
assert.match(css, /\.flex\s*\{[^}]*display:flex/, 'production CSS must include Tailwind flex utilities');
assert.match(css, /\.grid\s*\{[^}]*display:grid/, 'production CSS must include Tailwind grid utilities');

console.log(`Production CSS passed (${cssFiles.length} files, Tailwind utilities compiled).`);
