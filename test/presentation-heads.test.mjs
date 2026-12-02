// Garde les têtes des pages de présentation : langue, titre, adresse canonique,
// liens hreflang et aperçu partagé.
//
// Pourquoi ce test : `presentation-en.html` et `presentation-ar.html` sont
// générés par `scripts/presentation.mjs` à partir de `presentation.html`. Avant,
// les deux pages anglaises et arabes annonçaient le titre français, et aucune des
// trois n'avait d'adresse canonique ni de liens hreflang : deux pages passaient
// pour la même, et la version arabe n'était rattachée à aucune langue. Une
// retouche du générateur pouvait le ramener sans que `npm test` ne le voie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../scripts/site-url.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const ORIGIN = readConfig().origin;

/* La langue de chaque page, son adresse, son titre, sa vignette et sa locale. */
const PAGES = {
  fr: {
    file: 'presentation.html',
    path: '/presentation',
    dir: 'ltr',
    title: 'Assistant Commercial — votre boutique dans votre poche',
    image: 'og.jpg',
    locale: 'fr_FR',
  },
  en: {
    file: 'presentation-en.html',
    path: '/presentation-en',
    dir: 'ltr',
    title: 'Assistant Commercial — your shop in your pocket',
    image: 'og-en.jpg',
    locale: 'en_US',
  },
  ar: {
    file: 'presentation-ar.html',
    path: '/presentation-ar',
    dir: 'rtl',
    title: 'Assistant Commercial — متجرك في جيبك',
    image: 'og-ar.jpg',
    locale: 'ar_SA',
  },
};

/* Les quatre liens hreflang attendus, les mêmes sur les trois pages. */
const ALTERNATES = {
  fr: '/presentation',
  en: '/presentation-en',
  ar: '/presentation-ar',
  'x-default': '/presentation',
};

const htmlOf = (file) => fs.readFileSync(path.join(PUBLIC, file), 'utf8');
const headOf = (html) => (html.match(/<head[^>]*>([\s\S]*?)<\/head>/i) || [null, ''])[1];
const langOf = (html) => (html.match(/<html lang="([^"]*)"/) || [])[1] || '';
const dirOf = (html) => (html.match(/<html[^>]*dir="([^"]*)"/) || [])[1] || 'ltr';
const titleOf = (head) => (head.match(/<title>([^<]*)<\/title>/) || [])[1] || '';
const metaName = (head, name) => new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(head)?.[1] || '';
const metaProperty = (head, name) => new RegExp(`<meta property="${name}" content="([^"]*)"`).exec(head)?.[1] || '';
const canonicalOf = (head) => (head.match(/<link rel="canonical" href="([^"]*)"/) || [])[1] || '';
const alternatesOf = (head) => [...head.matchAll(/<link rel="alternate" hreflang="([a-z-]+)" href="([^"]*)"/g)]
  .map(([, lang, href]) => ({ lang, href }));

test('chaque page de présentation annonce sa langue, son sens et son titre', () => {
  for (const [lang, page] of Object.entries(PAGES)) {
    const html = htmlOf(page.file);
    const head = headOf(html);
    assert.equal(langOf(html), lang, `${page.file} : langue « ${langOf(html)} » au lieu de « ${lang} »`);
    assert.equal(dirOf(html), page.dir, `${page.file} : sens d'écriture « ${dirOf(html)} » au lieu de « ${page.dir} »`);
    assert.equal(titleOf(head), page.title, `${page.file} : titre « ${titleOf(head)} »`);
  }
});

test('la description et l’aperçu partagé suivent la langue de la page', () => {
  for (const page of Object.values(PAGES)) {
    const head = headOf(htmlOf(page.file));
    const description = metaName(head, 'description');
    assert.ok(description.length > 60, `${page.file} : description absente ou trop courte`);
    assert.equal(metaProperty(head, 'og:title'), titleOf(head), `${page.file} : titre partagé « ${metaProperty(head, 'og:title')} »`);
    assert.equal(metaProperty(head, 'og:description'), description, `${page.file} : description partagée différente du texte de la page`);
    assert.equal(metaProperty(head, 'og:locale'), page.locale, `${page.file} : locale « ${metaProperty(head, 'og:locale')} » au lieu de « ${page.locale} »`);
    assert.ok(
      metaProperty(head, 'og:image').endsWith('/' + page.image),
      `${page.file} : vignette « ${metaProperty(head, 'og:image')} » au lieu de ${page.image}`,
    );
  }
});

test('les trois langues n’ont pas la même description', () => {
  const descriptions = Object.values(PAGES).map((page) => metaName(headOf(htmlOf(page.file)), 'description'));
  assert.equal(new Set(descriptions).size, 3, 'la même description sert sur plusieurs langues');
});

test('chaque page de présentation donne sa propre adresse canonique', () => {
  for (const page of Object.values(PAGES)) {
    const head = headOf(htmlOf(page.file));
    assert.equal(canonicalOf(head), ORIGIN + page.path, `${page.file} : adresse canonique « ${canonicalOf(head)} »`);
    assert.equal(metaProperty(head, 'og:url'), canonicalOf(head), `${page.file} : adresse partagée « ${metaProperty(head, 'og:url')} »`);
  }
});

test('les liens hreflang couvrent les trois langues sur chaque page', () => {
  for (const page of Object.values(PAGES)) {
    const head = headOf(htmlOf(page.file));
    const alternates = alternatesOf(head);
    assert.equal(alternates.length, 4, `${page.file} : ${alternates.length} lien(s) hreflang au lieu de 4`);
    assert.deepEqual(
      alternates.map((item) => item.lang).sort(),
      Object.keys(ALTERNATES).sort(),
      `${page.file} : langues « ${alternates.map((item) => item.lang).join(', ')} »`,
    );
    for (const { lang, href } of alternates) {
      assert.equal(href, ORIGIN + ALTERNATES[lang], `${page.file} : hreflang « ${lang} » pointe sur « ${href} »`);
    }
  }
});
