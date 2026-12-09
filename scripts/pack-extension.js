// Eklentiyi addons.mozilla.org'a yüklenecek biçimde paketler (manifest.json zip'in kökünde).
// İmzalı .xpi'yi releases/firefox/w2g-eklenti-<sürüm>.xpi olarak koyunca sunucu onu /ext/ altında
// yayınlar ve Firefox/Zen güncellemeleri oradan bulur.
// Kullanım: npm run ext:pack  →  dist/w2g-eklenti-<sürüm>.zip
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipDir } from '../src/zip.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
const out = path.join(ROOT, 'dist', `w2g-eklenti-${version}.zip`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, zipDir(path.join(ROOT, 'extension')));
console.log(out);
