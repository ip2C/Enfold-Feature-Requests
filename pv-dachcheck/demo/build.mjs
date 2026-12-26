// Baut eine eigenständige Demo der App (ohne Server) nach demo/dist/.
// Aufruf: npm run build:demo
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const out = new URL('demo/dist/', root);
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

for (const f of ['app.js', 'styles.css', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest']) {
  await copyFile(new URL(`public/${f}`, root), new URL(f, out));
}
for (const f of ['pv-calculator.js', 'roof-layout.js']) await copyFile(new URL(`server/${f}`, root), new URL(f, out));
await copyFile(new URL('demo/demo-api.js', root), new URL('demo-api.js', out));

let html = await readFile(new URL('public/index.html', root), 'utf8');
html = html
  .replace('<html lang="de">', '<html lang="de" data-camera-on-click>')
  .replace(
    '</title>',
    '</title>\n  <meta name="claude:search" content="Klickbare Demo eines Solar-Dachchecks für Photovoltaik: Kontakt eingeben, zwei Hausfotos mit Hilfsraster aufnehmen, Ziegel zählen und eine Live-Modulbelegung mit Ertrag und Ersparnis sehen. Weiß mit Gelb, Orange und Blau, im Stil einer Handy-App.">',
  )
  .replace(
    '<main id="steps">',
    '<p class="demo-banner">Demo-Version: Es wird nichts gespeichert oder versendet. Die KI-Werte sind Beispiele.</p>\n  <main id="steps">',
  )
  .replace('<script type="module" src="app.js"></script>', '<script type="module" src="demo-api.js"></script>\n<script type="module" src="app.js"></script>');

let css = await readFile(new URL('styles.css', out), 'utf8');
css += '\n.demo-banner { margin: 8px 16px 0; padding: 8px 12px; border-radius: 10px; background: #fff4e5; color: #8a4600; font-size: .85rem; text-align: center; }\n';
await writeFile(new URL('styles.css', out), css);
await writeFile(new URL('index.html', out), html);
console.log('Demo gebaut:', out.pathname);
