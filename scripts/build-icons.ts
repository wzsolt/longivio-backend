// Font Awesome Free (CC BY 4.0) ikonok kigyűjtése az admin felülethez: nincs külső CDN, csak a használt ikonok kerülnek a csomagba.
import { readFileSync, writeFileSync } from 'node:fs';
const NAMES = ['floppy-disk', 'trash-can', 'plus', 'arrows-rotate', 'key', 'plug', 'power-off', 'check', 'eye-slash', 'play', 'folder-open', 'file-export', 'file-csv', 'right-from-bracket',
  'gauge-high', 'microchip', 'list-check', 'scale-balanced', 'sliders', 'list', 'utensils', 'gear', 'bell', 'rotate-left', 'xmark', 'arrow-left', 'arrow-right', 'magnifying-glass', 'circle-check', 'circle-info', 'eye', 'angles-down', 'image', 'angles-left', 'angles-right', 'angle-left', 'angle-right', 'pen-to-square', 'file-lines'];
const dir = 'node_modules/@fortawesome/fontawesome-free/svgs/solid/';
const ver = JSON.parse(readFileSync('node_modules/@fortawesome/fontawesome-free/package.json', 'utf8')).version;
const icons: Record<string, [number, string]> = {};
for (const n of NAMES) {
  const s = readFileSync(`${dir}${n}.svg`, 'utf8');
  const w = Number(/viewBox="0 0 (\d+) 512"/.exec(s)![1]); const d = /<path[^>]* d="([^"]+)"/.exec(s)![1]!;
  icons[n] = [w, d];
}
const out = `/*! Font Awesome Free ${ver} by @fontawesome - https://fontawesome.com License - https://fontawesome.com/license/free (Icons: CC BY 4.0, Fonts: SIL OFL 1.1, Code: MIT License) Copyright Fonticons, Inc. */
// GENERÁLT FÁJL: npm run icons (scripts/build-icons.ts). Ne szerkeszd kézzel.
window.IC = ${JSON.stringify(icons)};
`;
writeFileSync('public/admin/icons.js', out);
writeFileSync('public/admin/licenses.txt', `Az admin felület ikonjai: Font Awesome Free ${ver} (https://fontawesome.com), licenc: CC BY 4.0 (ikonok), SIL OFL 1.1 (betűk), MIT (kód). https://fontawesome.com/license/free\nIdőszak-választó: flatpickr (MIT, https://flatpickr.js.org), a vendor/ mappában.\n`);
console.log('icons.js kész:', Object.keys(icons).length, 'ikon');
