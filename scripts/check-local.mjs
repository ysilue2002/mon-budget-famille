// Vérifie en local ce que la production doit servir, sans rien modifier.
//
//   node scripts/check-local.mjs          (ou `npm run check-local`)
//   CHECK_PORT=8899 npm run check-local  (si le port 8796 est pris)
//
// Contrôlé : accueil, six pages légales (langue, sens arabe, canonical,
// pied de page lisible), page inconnue servie en 404, sitemap, robots, et le
// compteur de visites — une visite de /presentation doit l'incrémenter.
//
// Rien de la production n'est touché : Wrangler démarre ici, sur une base D1
// de test, dans un dossier temporaire hors du projet, et s'arrête à la fin.
// Aucun code d'administration n'est écrit dans ce fichier : il est tiré au
// hasard à chaque lancement et n'ouvre que cette base de test.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.CHECK_PORT || 8796);
const BASE = `http://127.0.0.1:${PORT}`;
/* Base D1 de test et fichiers de Wrangler : hors du projet, effacés à la fin. */
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-commercial-check-'));
const EMAIL = 'check@local.test';
const CODE = crypto.randomBytes(12).toString('hex');

const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const ORIGIN = String(config.origin || '').replace(/\/+$/, '');

/* Les six pages légales, avec leur langue et leur sens de lecture. */
const LEGAL = [
    ['/confidentialite', 'fr', 'ltr'],
    ['/conditions', 'fr', 'ltr'],
    ['/confidentialite-en', 'en', 'ltr'],
    ['/conditions-en', 'en', 'ltr'],
    ['/confidentialite-ar', 'ar', 'rtl'],
    ['/conditions-ar', 'ar', 'rtl'],
];

/* Le pied de page doit rester lisible : liens de 44 px, texte de 16 px.
   Même hauteur pour le lien du logo et les liens e-mail/WhatsApp du texte. */
const FOOTER = 'footer a{display:inline-flex;align-items:center;min-height:44px';
const BRAND = 'min-height:44px;font-weight:800';
const TEXT_LINK = 'a[href^="mailto"], a[href^="https://wa.me"]{display:inline-flex;align-items:center;min-height:44px';

let failures = 0;
let checks = 0;
function check(label, pass, detail = '') {
    checks += 1;
    if (pass) {
        console.log(`  ✓ ${label}${detail ? ' · ' + detail : ''}`);
    } else {
        failures += 1;
        console.log(`  ✗ ${label}${detail ? ' · ' + detail : ''}`);
    }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const get = (url, init = {}) => fetch(BASE + url, { redirect: 'manual', ...init });

let child = null;
let log = '';
function start() {
    /* Une seule commande citée à la main : les valeurs (dossier temporaire,
       code tiré au hasard) passent par des guillemets, jamais par un shell
       laissé deviner. */
    const command = [
        'npx', 'wrangler', 'dev',
        '--port', String(PORT),
        '--ip', '127.0.0.1',
        '--persist-to', JSON.stringify(STATE),
        '--var', JSON.stringify(`ADMIN_EMAILS:${EMAIL}`),
        '--var', JSON.stringify(`ADMIN_CODE:${CODE}`),
    ].join(' ');
    child = spawn(command, {
        cwd: ROOT,
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' },
    });
    const keep = (chunk) => { log = (log + String(chunk)).slice(-4000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', keep);
}

function stop() {
    if (!child || child.killed) return;
    try {
        if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else child.kill('SIGTERM');
    } catch { /* rien à faire : le serveur s'arrête avec le terminal */ }
    child = null;
    try { fs.rmSync(STATE, { recursive: true, force: true }); } catch {}
}

async function ready() {
    for (let i = 0; i < 120; i += 1) {
        try {
            if ((await get('/')).ok) return true;
        } catch { /* le serveur n'écoute pas encore */ }
        await sleep(1000);
    }
    return false;
}

async function pages() {
    check('accueil', (await get('/')).status === 200);

    for (const [url, lang, dir] of LEGAL) {
        const response = await get(url, { headers: { accept: 'text/html' } });
        const html = await response.text();
        /* L'arabe annonce son sens ; le français et l'anglais n'écrivent pas
           de dir, et ne doivent surtout pas hériter de rtl. */
        const tag = dir === 'rtl' ? `<html lang="${lang}" dir="rtl"` : `<html lang="${lang}"`;
        const wrongWay = dir === 'ltr' && html.includes('dir="rtl"');
        check(
            `page ${url}`,
            response.status === 200 && html.includes(tag) && !wrongWay && html.includes(`<link rel="canonical" href="${ORIGIN}${url}">`),
            `HTTP ${response.status} · ${html.includes(tag) && !wrongWay ? lang + '/' + dir : 'langue ou sens absent'}`,
        );
        check(`pied de page ${url}`, html.includes(FOOTER), html.includes(FOOTER) ? '16 px, liens de 44 px' : 'pied de page trop petit');
        check(`lien du logo ${url}`, html.includes(BRAND), html.includes(BRAND) ? '44 px' : 'logo trop petit');
        check(`liens du texte ${url}`, html.includes(TEXT_LINK), html.includes(TEXT_LINK) ? '44 px' : 'liens du texte trop petits');
    }

    const missing = await get('/page-inexistante', { headers: { accept: 'text/html' } });
    const missingHtml = await missing.text();
    check(
        'page inconnue',
        missing.status === 404 && missingHtml.includes('Page introuvable'),
        'HTTP ' + missing.status,
    );
    check(
        'pied de page 404',
        missingHtml.includes(FOOTER),
        missingHtml.includes(FOOTER) ? '16 px, lien de 44 px' : 'pied de page trop petit',
    );

    const map = await get('/sitemap.xml');
    const locs = [...(await map.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((row) => row[1]);
    check(
        'sitemap',
        map.status === 200 && locs.length === 10 && locs.every((url) => url.startsWith(ORIGIN)),
        `${locs.length} adresse(s)`,
    );

    const robots = await (await get('/robots.txt')).text();
    check('robots', robots.includes(`${ORIGIN}/sitemap.xml`), 'sitemap annoncé');

    /* Une page qui porte un script écrit dans son corps reçoit la règle
       appliquée (qui l'accepte) et une règle en observation (qui le refuse),
       sans rien bloquer. Ses rapports arrivent à une adresse qui répond 204. */
    const flyer = await get('/flyer', { headers: { accept: 'text/html' } });
    const observed = flyer.headers.get('content-security-policy-report-only') || '';
    check(
        'CSP en observation sur /flyer',
        flyer.status === 200 && /script-src 'self';/.test(observed)
            && !/script-src[^;]*unsafe-inline/.test(observed)
            && observed.includes('report-uri /api/csp-report'),
        observed ? 'règle stricte, aucun script en ligne' : 'en-tête absent',
    );
    const report = await fetch(`${BASE}/api/csp-report`, {
        method: 'POST',
        headers: { 'content-type': 'application/csp-report' },
        body: JSON.stringify({
            'csp-report': {
                'document-uri': `${BASE}/flyer`,
                'violated-directive': 'script-src',
                'blocked-uri': 'inline',
            },
        }),
    });
    check('rapport CSP accepté', report.status === 204, 'HTTP ' + report.status);
}

async function audience() {
    const login = await fetch(`${BASE}/api/admin/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: BASE },
        body: JSON.stringify({ email: EMAIL, code: CODE }),
    });
    const jar = (login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie') || ''])
        .map((line) => String(line).split(';')[0].trim())
        .filter(Boolean)
        .join('; ');
    check('connexion admin (base de test)', login.status === 200 && !!jar, 'HTTP ' + login.status);
    if (!jar) return;

    /* Sauvegarde : fermée sans session, et un fichier daté quand on est entré. */
    const anonymous = await fetch(`${BASE}/api/admin/export?type=backup`);
    check('sauvegarde fermée sans session', anonymous.status === 401, 'HTTP ' + anonymous.status);
    const backup = await fetch(`${BASE}/api/admin/export?type=backup`, { headers: { cookie: jar } });
    const dump = backup.ok ? await backup.json().catch(() => null) : null;
    check('sauvegarde téléchargeable', backup.status === 200 && !!dump && !!dump.counts && Array.isArray(dump.tables?.users),
        `HTTP ${backup.status} · ${Array.isArray(dump?.tables?.users) ? dump.tables.users.length : 0} compte(s)`);
    check('sauvegarde nommée en pièce jointe', /filename="sauvegarde-/.test(backup.headers.get('content-disposition') || ''),
        backup.headers.get('content-disposition') || 'en-tête absent');

    /* Restauration : le fichier exporté doit revenir sans perte, jamais sans
       confirmation, et sans toucher aux réglages (donc au code admin). */
    const restorePost = (payload) => fetch(`${BASE}/api/admin/restore`, {
        method: 'POST',
        headers: { cookie: jar, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
    });
    const noConfirm = await restorePost({ tables: dump?.tables || {} });
    check('restauration refusée sans confirmation', noConfirm.status === 400, 'HTTP ' + noConfirm.status);
    const restore = await restorePost({ confirm: 'RESTAURER', tables: dump?.tables || {} });
    const done = restore.ok ? await restore.json().catch(() => null) : null;
    check('restauration du fichier exporté',
        restore.status === 200 && !!done && done.restored?.users === dump?.counts?.users && (done.errors || []).length === 0,
        `HTTP ${restore.status} · ${done ? JSON.stringify(done.restored) : 'illisible'}`);
    const guarded = await restorePost({ confirm: 'RESTAURER', tables: { app_config: [{ key: 'adminCodeHash', value: 'x' }] } });
    const guardedBody = guarded.ok ? await guarded.json().catch(() => null) : null;
    check('restauration bornée aux données métier',
        guarded.status === 200 && !!guardedBody && !('app_config' in (guardedBody.restored || {})),
        'réglages ignorés');

    const health = async () => {
        /* ?fresh=1 : deux lectures rapprochées doivent voir la base, pas la
           réponse de dix secondes gardée en mémoire. */
        const response = await fetch(`${BASE}/api/admin/health?fresh=1`, { headers: { cookie: jar } });
        return { status: response.status, body: response.ok ? await response.json() : null };
    };
    const before = await health();
    const reported = (before.body?.cspReports || []).length;
    check('rapport CSP au journal', reported >= 1, `${reported} ligne(s) sur 7 jours`);
    const today = Number(before.body?.visits?.today);
    check('santé lisible', before.status === 200 && Number.isFinite(today), `HTTP ${before.status} · aujourd’hui ${Number.isFinite(today) ? today : '—'}`);
    if (!Number.isFinite(today)) return;

    await get('/presentation', { headers: { accept: 'text/html' } });
    const after = await health();
    const now = Number(after.body?.visits?.today);
    check('compteur de visites', now > today, `${today} → ${Number.isFinite(now) ? now : '—'} aujourd’hui`);
    const withBackup = await health();
    check('sauvegarde datée dans la santé', Number(withBackup.body?.backupAt) > 0,
        Number(withBackup.body?.backupAt) ? new Date(Number(withBackup.body.backupAt)).toISOString() : 'aucune date');

    /* Une restauration qui n'écrit rien ne prouverait rien : deux lignes
       fabriquées doivent revenir, puis apparaître dans les compteurs. */
    const seeded = await restorePost({
        confirm: 'RESTAURER',
        tables: {
            users: [{ id: 'check-restore', email: 'restore@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 }],
            state: [{ user_id: 'check-restore', json: '{"shop":"test"}', rev: 1, updated: 1 }],
        },
    });
    const seedBody = seeded.ok ? await seeded.json().catch(() => null) : null;
    check('restauration écrit les lignes',
        seeded.status === 200 && seedBody?.restored?.users === 1 && seedBody?.restored?.state === 1,
        seedBody ? JSON.stringify(seedBody.restored) : 'HTTP ' + seeded.status);
    /* Un e-mail déjà pris par un autre compte : REPLACE effacerait ce compte.
       La ligne doit être refusée, et le compte existant rester en place. */
    const clash = await restorePost({
        confirm: 'RESTAURER',
        tables: { users: [{ id: 'check-other', email: 'restore@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 }] },
    });
    const clashBody = clash.ok ? await clash.json().catch(() => null) : null;
    check('e-mail déjà pris · ligne ignorée',
        clash.status === 200 && clashBody?.restored?.users === 0 && (clashBody.errors || []).length > 0,
        clashBody ? JSON.stringify(clashBody.errors) : 'HTTP ' + clash.status);
    const afterRestore = await health();
    check('restauration visible dans la santé', Number(afterRestore.body?.counts?.users) >= 1,
        `${afterRestore.body?.counts?.users} compte(s) après restauration`);

    /* La liste « Boutique (facultatif) » se fabrique avec le script de la page
       d'administration, à partir d'un vrai export : une ligne par compte (deux
       comptes d'un même nom restent deux lignes), le nom de la boutique quand
       le fichier en porte un, l'e-mail sinon. */
    const shopSeed = await restorePost({
        confirm: 'RESTAURER',
        tables: {
            users: [
                { id: 'check-noshop', email: 'sans-boutique@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 },
                { id: 'check-sameshop', email: 'meme-boutique@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 },
            ],
            state: [{ user_id: 'check-sameshop', json: '{\"shop\":\"test\"}', rev: 1, updated: 1 }],
        },
    });
    check('liste des boutiques · lignes fabriquées', shopSeed.status === 200, 'HTTP ' + shopSeed.status);
    const shopExport = await fetch(`${BASE}/api/admin/export?type=backup`, { headers: { cookie: jar } });
    const shopFile = shopExport.ok ? await shopExport.json().catch(() => null) : null;
    /* Le script servi à la page est importé tel quel : ce n'est pas une copie
       de la logique, c'est celui que la page d'administration exécute. */
    await import(pathToFileURL(path.join(ROOT, 'public', 'restore-shops.js')).href);
    const shopList = globalThis.RestoreShops && typeof globalThis.RestoreShops.list === 'function'
        ? globalThis.RestoreShops.list(shopFile) : [];
    const shopLabel = (id) => (shopList.find((shop) => shop.id === id) || {}).label || '';
    check('liste des boutiques · une ligne par compte', shopList.length === 3,
        `${shopList.length} boutique(s) · ${shopList.map((shop) => shop.label).join(' | ') || '—'}`);
    check('liste des boutiques · nom de la boutique',
        shopLabel('check-restore') === 'test · restore@local.test', shopLabel('check-restore') || 'absente');
    check('liste des boutiques · compte seul, une fois',
        shopLabel('check-noshop') === 'sans-boutique@local.test', shopLabel('check-noshop') || 'absente');
    check('liste des boutiques · deux comptes, un nom',
        shopLabel('check-sameshop') === 'test · meme-boutique@local.test', shopLabel('check-sameshop') || 'absente');
    check('liste des boutiques · classées par nom',
        shopList.map((shop) => shop.id).join(',') === shopList.slice().sort((a, b) => String(a.label).localeCompare(String(b.label), 'fr', { sensitivity: 'base' })).map((shop) => shop.id).join(','),
        shopList.map((shop) => shop.label).join(' | ') || '—');
    const shopScript = await fetch(`${BASE}/restore-shops.js`);
    check('liste des boutiques · script servi',
        shopScript.status === 200 && /javascript/.test(shopScript.headers.get('content-type') || ''),
        'HTTP ' + shopScript.status);
    const adminPage = await fetch(`${BASE}/admin`, { headers: { cookie: jar } });
    check('liste des boutiques · page reliée au script',
        adminPage.ok && (await adminPage.text()).includes('restore-shops.js'), 'HTTP ' + adminPage.status);

    /* Suppression d'une boutique : refusée sans confirmation, puis effective. */
    const delNoConfirm = await fetch(`${BASE}/api/admin/delete-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-restore' }),
    });
    check('suppression · confirmation requise', delNoConfirm.status === 400,
        'HTTP ' + delNoConfirm.status);
    const beforeDel = await health();
    const del = await fetch(`${BASE}/api/admin/delete-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-restore', confirm: 'SUPPRIMER' }),
    });
    const delBody = del.ok ? await del.json().catch(() => null) : null;
    check('suppression · boutique effacée',
        del.status === 200 && !!delBody && Number(delBody.deleted?.users) === 1,
        delBody ? JSON.stringify(delBody.deleted) : 'HTTP ' + del.status);
    const afterDel = await health();
    check('suppression · compteurs mis à jour',
        Number(afterDel.body?.counts?.users) === Number(beforeDel.body?.counts?.users) - 1,
        `${beforeDel.body?.counts?.users} → ${afterDel.body?.counts?.users}`);
}

async function main() {
    console.log(`Vérification locale · ${BASE} · base D1 de test hors du projet\n`);
    start();
    try {
        if (!(await ready())) {
            check('serveur de test', false, 'Wrangler ne répond pas (port occupé ? CHECK_PORT=8899)');
            console.log('\n' + log.trim().split('\n').slice(-12).join('\n'));
            return;
        }
        await pages();
        await audience();
    } catch (error) {
        check('vérification', false, error && error.message ? error.message : String(error));
    } finally {
        stop();
    }
    console.log(`\n${checks - failures}/${checks} vérification(s) passée(s)${failures ? ` · ${failures} échec(s)` : ''}`);
    process.exitCode = failures ? 1 : 0;
}

await main();
