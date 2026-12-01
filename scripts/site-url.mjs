// Une seule adresse pour tout le projet : site.config.json.
//
// Pourquoi ce script : l'origine de production était recopiée en dur dans les
// pages publiques, le sitemap, robots.txt et la documentation — une vingtaine
// d'endroits. Changer d'adresse demandait de tous les retrouver, et un oubli
// laissait une ancienne adresse dans un fichier.
//
// `npm run cache` l'appelle avant de générer le service worker ; la version du
// cache couvre donc aussi cette adresse. `--check` échoue si un fichier garde
// une autre adresse.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG = path.join(ROOT, 'site.config.json');

/* Fichiers qui écrivent l'adresse en dur. Les scripts (build.js, server.js)
   lisent site.config.json : ils n'ont rien à recopier. */
export const FIXED = [
  'public/index.html',
  'public/presentation.html',
  'public/presentation-en.html',
  'public/presentation-ar.html',
  'public/confidentialite.html',
  'public/confidentialite-en.html',
  'public/confidentialite-ar.html',
  'public/conditions.html',
  'public/conditions-en.html',
  'public/conditions-ar.html',
  'public/404.html',
  'public/sitemap.xml',
  'public/robots.txt',
  'README.md',
  'docs/fonctions-et-tests.md',
  'docs/render-et-nom-de-domaine.md',
];

/* Toute adresse Freebuff de la forme https://site-<identifiant>.freebuff.page. */
export const SITE_URL = /https:\/\/site-[a-z0-9]+\.freebuff\.page/g;

export function readConfig(file = CONFIG) {
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const origin = String(config.origin || '').replace(/\/+$/, '');
  if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}$/i.test(origin)) {
    throw new Error('site.config.json : « origin » doit être une adresse https:// sans chemin');
  }
  return { ...config, origin, previewOrigin: String(config.previewOrigin || '').replace(/\/+$/, '') };
}

/* Remplace toute autre adresse par celle du fichier de configuration ;
   l'adresse d'aperçu (une autre base) est conservée telle quelle. */
export function rewrite(text, { origin, previewOrigin }) {
  return String(text).replace(SITE_URL, (url) => (url === previewOrigin ? url : origin));
}

export function staleFiles(config = readConfig(), files = FIXED) {
  return files.filter((rel) => {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) return false;
    const text = fs.readFileSync(file, 'utf8');
    return rewrite(text, config) !== text;
  });
}

function main() {
  const config = readConfig();
  const check = process.argv.includes('--check');
  if (check) {
    const stale = staleFiles(config);
    if (stale.length) {
      console.error(`Adresse centrale ignorée dans : ${stale.join(', ')} — lance \`npm run site-url\`.`);
      process.exit(1);
    }
    console.log(`Adresse centrale respectée partout : ${config.origin}`);
    return;
  }
  let changed = 0;
  for (const rel of FIXED) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) continue;
    const before = fs.readFileSync(file, 'utf8');
    const after = rewrite(before, config);
    if (after === before) continue;
    fs.writeFileSync(file, after);
    changed++;
    console.log(`✓ ${rel}`);
  }
  console.log(`Adresse : ${config.origin} — ${changed} fichier(s) mis à jour.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
