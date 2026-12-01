// Vérifie que l'adresse de production n'est écrite qu'à un seul endroit.
// Sans ces tests, une adresse changeait dans site.config.json mais restait
// périmée dans une page légale, le sitemap ou robots.txt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, rewrite, staleFiles } from '../scripts/site-url.mjs';

test('site.config.json donne une adresse https sans chemin', () => {
  const { origin, previewOrigin } = readConfig();
  assert.match(origin, /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}$/i);
  assert.ok(!previewOrigin.endsWith('/'), 'l’adresse d’aperçu ne garde pas de « / » final');
});

test('les fichiers écrits en dur suivent site.config.json', () => {
  assert.deepEqual(staleFiles(), [], 'ancienne adresse restée : lance `npm run site-url`');
});

test('une autre adresse devient celle du fichier de configuration', () => {
  const config = { origin: 'https://site-nouveau.freebuff.page', previewOrigin: 'https://site-apercu.freebuff.page' };
  const text = 'https://site-ancien.freebuff.page/page et https://site-apercu.freebuff.page/page';
  assert.equal(
    rewrite(text, config),
    'https://site-nouveau.freebuff.page/page et https://site-apercu.freebuff.page/page',
  );
});
