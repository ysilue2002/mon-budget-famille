// Garde la taille du pied de page et du lien du logo.
//
// Règle du projet : tout ce qui se touche fait au moins 44 px de haut, avec un
// texte d'au moins 16 px. Les pages légales, la page 404 et les pages de
// présentation vivent hors de l'application (HTML autonome) : une retouche de
// style pouvait ramener les mentions en petits caractères sans que `npm test`
// ne le voie. Ces tests lisent les fichiers servis et échouent avant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

/* Les pages qui portent un pied de page. */
const PAGES = [
    '404.html',
    'confidentialite.html',
    'conditions.html',
    'confidentialite-en.html',
    'conditions-en.html',
    'confidentialite-ar.html',
    'conditions-ar.html',
    'presentation.html',
    'presentation-en.html',
    'presentation-ar.html',
];

/* Les pages légales : leur logo est aussi un lien. */
const LEGAL = PAGES.filter((file) => file !== '404.html' && !file.startsWith('presentation'));

/* Toutes les règles des blocs <style> d'une page, sélecteurs séparés. */
function rulesOf(file) {
    const html = fs.readFileSync(path.join(PUBLIC, file), 'utf8');
    const style = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
    const rules = [];
    for (const [, selectors, body] of style.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        rules.push({
            selectors: selectors.split(',').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean),
            body,
        });
    }
    return rules;
}

/* Une déclaration d'un bloc, ou une chaîne vide si elle est absente. */
function declaration(body, name) {
    const found = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(body);
    return found ? found[1].trim() : '';
}

/* Une taille en pixels, 0 si elle n'est pas lisible. */
const pixels = (value) => {
    const number = Number(String(value).replace(/[^\d.]/g, ''));
    return Number.isFinite(number) ? number : 0;
};

test('le texte du pied de page reste à 16 px', () => {
    for (const file of PAGES) {
        const footers = rulesOf(file).filter((rule) => rule.selectors.includes('footer'));
        assert.ok(footers.length, `${file} : aucune règle de pied de page`);
        const sizes = footers.map((rule) => pixels(declaration(rule.body, 'font-size'))).filter(Boolean);
        assert.ok(sizes.length, `${file} : le pied de page ne fixe pas la taille de son texte`);
        for (const size of sizes) {
            assert.ok(size >= 16, `${file} : pied de page à ${size} px, il faut au moins 16 px`);
        }
    }
});

test('les liens du pied de page restent à toucher à 44 px', () => {
    for (const file of PAGES) {
        const links = rulesOf(file).filter((rule) => rule.selectors.some((selector) => selector.startsWith('footer') && /\ba$/.test(selector)));
        assert.ok(links.length, `${file} : aucun lien de pied de page n’a de règle`);
        for (const rule of links) {
            const height = pixels(declaration(rule.body, 'min-height'));
            assert.ok(height >= 44, `${file} : « ${rule.selectors.join(', ')} » fait ${height || 0} px de haut, il faut 44 px`);
            const size = pixels(declaration(rule.body, 'font-size'));
            if (size) assert.ok(size >= 16, `${file} : « ${rule.selectors.join(', ')} » à ${size} px, il faut 16 px`);
        }
    }
});

test('les liens écrits dans le texte restent à toucher à 44 px', () => {
    for (const file of LEGAL) {
        const rule = rulesOf(file).find((item) => item.selectors.some((selector) => selector.includes('href^="mailto"')));
        assert.ok(rule, `${file} : aucun réglage pour le lien e-mail écrit dans le texte`);
        const height = pixels(declaration(rule.body, 'min-height'));
        assert.ok(height >= 44, `${file} : lien écrit dans le texte à ${height || 0} px de haut, il faut 44 px`);
        assert.ok(
            rule.selectors.some((selector) => selector.includes('wa.me')),
            `${file} : le lien WhatsApp écrit dans le texte n’a pas le même réglage`,
        );
    }
});

test('le lien du logo reste à toucher à 44 px', () => {
    for (const file of LEGAL) {
        const brand = rulesOf(file).filter((rule) => rule.selectors.includes('.brand'));
        assert.ok(brand.length, `${file} : aucune règle pour le lien du logo`);
        const height = pixels(declaration(brand[0].body, 'min-height'));
        assert.ok(height >= 44, `${file} : le lien du logo fait ${height || 0} px de haut, il faut 44 px`);
    }
});
