// Az admin felület fájljait a Worker csomagjába ágyazza (src/admin-assets.ts), hogy csak belépés után legyenek elérhetők.
import { readFileSync, writeFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
const min = (path: string) => path.endsWith('.js') ? transformSync(readFileSync(path, 'utf8'), { minify: true, loader: 'js' }).code : path.endsWith('.css') ? transformSync(readFileSync(path, 'utf8'), { minify: true, loader: 'css' }).code : readFileSync(path, 'utf8');
const files: Record<string, [string, string]> = {
  '/admin/index.html': ['public/admin/index.html', 'text/html; charset=utf-8'],
  '/admin/style.css': ['public/admin/style.css', 'text/css; charset=utf-8'],
  '/admin/app.js': ['public/admin/app.js', 'text/javascript; charset=utf-8'],
  '/admin/logo.svg': ['public/admin/logo.svg', 'image/svg+xml'],
  '/admin/icons.js': ['public/admin/icons.js', 'text/javascript; charset=utf-8'],
  '/admin/flatpickr.js': ['public/admin/vendor/flatpickr.min.js', 'text/javascript; charset=utf-8'],
  '/admin/flatpickr-hu.js': ['public/admin/vendor/flatpickr-hu.js', 'text/javascript; charset=utf-8'],
  '/admin/flatpickr.css': ['public/admin/vendor/flatpickr.css', 'text/css; charset=utf-8'],
  '/admin/licenses.txt': ['public/admin/licenses.txt', 'text/plain; charset=utf-8'],
};
let out = '// GENERÁLT FÁJL: npm run embed (scripts/embed-assets.ts). Ne szerkeszd kézzel.\nexport const ADMIN_ASSETS: Record<string, { type: string; body: string }> = {\n';
for (const [url, [path, type]] of Object.entries(files)) out += `  ${JSON.stringify(url)}: { type: ${JSON.stringify(type)}, body: ${JSON.stringify(min(path))} },\n`;
writeFileSync('src/admin-assets.ts', out + '};\n');
console.log('admin-assets.ts kész');
