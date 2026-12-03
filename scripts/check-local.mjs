// Vérifie en local ce que la production doit servir, sans rien modifier.
//
//   node scripts/check-local.mjs          (ou `npm run check-local`)
//   CHECK_PORT=8899 npm run check-local  (pour forcer le port du premier
//                                          serveur ; les autres restent
//                                          choisis par le système)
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
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/* Ports libres : le système en donne un, puis on le relâche juste avant de
   démarrer Wrangler. Deux vérifications lancées en même temps, ou un serveur
   resté ouvert sur 8796, ne se disputent donc plus le port. CHECK_PORT force
   seulement le port du premier serveur. */
const freePort = () => new Promise((done, fail) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address();
        probe.close(() => done(port));
    });
});
async function distinctPort(taken) {
    for (let i = 0; i < 10; i += 1) {
        const port = await freePort();
        if (!taken.includes(port)) return port;
    }
    return freePort();
}
const PORT = Number(process.env.CHECK_PORT) || await distinctPort([]);
const INSPECTOR = await distinctPort([PORT]);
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
        '--inspector-port', String(INSPECTOR),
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
    /* Cron quotidien : la déclaration et le branchement vont ensemble. Sans
       la déclaration, l'entretien ne part que sur une visite. */
    const wrangler = fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8');
    const crons = (wrangler.match(/"crons"\s*:\s*\[([^\]]*)\]/) || [])[1] || '';
    check('cron quotidien · déclaré', /"0 \d{1,2} \* \* \*"/.test(crons), crons.trim() || 'aucun cron');
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker.js'), 'utf8');
    check('cron quotidien · entretien branché',
        /async scheduled\s*\(/.test(workerSrc) && /purgeExpired\(env\)/.test(workerSrc),
        'scheduled → purgeExpired');
    const devScript = (JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts || {}).dev || '';
    check('cron quotidien · réveil local', /--test-scheduled/.test(devScript),
        devScript || 'npm run dev sans --test-scheduled');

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
    /* Un fichier ne peut pas injecter un état de suppression : la colonne
       deleted est ignorée, le compte reste actif. */
    const stripUser = await restorePost({
        confirm: 'RESTAURER',
        tables: { users: [{ id: 'check-restore', email: 'restore@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1, deleted: 1, deleted_at: 999 }] },
    });
    const stripBody = stripUser.ok ? await stripUser.json().catch(() => null) : null;
    check('colonne deleted ignorée à la restauration',
        stripUser.status === 200 && (stripBody?.errors || []).length === 0,
        stripBody ? JSON.stringify(stripBody.restored) : 'HTTP ' + stripUser.status);

    /* Un fichier ne peut pas ressusciter un compte supprimé : la ligne est
       ignorée et la restauration passe par « Rétablir ». */
    await restorePost({
        confirm: 'RESTAURER',
        tables: { users: [{ id: 'check-delres', email: 'delres@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 }] },
    });
    await fetch(`${BASE}/api/admin/delete-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-delres', confirm: 'SUPPRIMER' }),
    });
    const resUser = await restorePost({
        confirm: 'RESTAURER',
        tables: { users: [{ id: 'check-delres', email: 'delres@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 }] },
    });
    const resBody = resUser.ok ? await resUser.json().catch(() => null) : null;
    check('compte supprimé · résurrection bloquée',
        resUser.status === 200 && (resBody?.errors || []).length > 0,
        resBody ? JSON.stringify(resBody.errors) : 'HTTP ' + resUser.status);
    /* remise en état */
    await fetch(`${BASE}/api/admin/restore-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-delres', confirm: 'RESTAURER' }),
    });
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
    /* Chaque compte ne fait qu'une ligne, quel que soit le nombre d'autres
       comptes créés par les vérifications précédentes : le test ne dépend
       plus de leur ordre. */
    check('liste des boutiques · une ligne par compte',
        ['check-restore', 'check-noshop', 'check-sameshop'].every((rid) => shopList.filter((shop) => shop.id === rid).length === 1),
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
    /* Jours avant l'effacement automatique : la liste des boutiques supprimées
       les donne, et le serveur les compte (trente jours après la suppression).
       La page d'administration porte l'indicateur qui les affiche. */
    const deletedList = await fetch(`${BASE}/api/admin/users?deleted=1`, { headers: { cookie: jar } });
    const deletedBody = deletedList.ok ? await deletedList.json().catch(() => null) : null;
    const goneShop = ((deletedBody && deletedBody.users) || []).find((u) => u.id === 'check-restore') || null;
    check('jours avant l’effacement · trente jours annoncés',
        !!goneShop && Number(goneShop.purgeIn) === 30,
        goneShop ? `${goneShop.purgeIn} jour(s)` : 'boutique absente de la liste');
    const adminDays = await fetch(`${BASE}/admin`, { headers: { cookie: jar } });
    check('jours avant l’effacement · indiqué sur la page',
        adminDays.ok && (await adminDays.text()).includes('restoreShopState'),
        'HTTP ' + adminDays.status);
    /* Concurrence : deux suppressions simultanées du même compte ne cassent
       pas le serveur et ne suppriment qu'une fois. */
    const [c1, c2] = await Promise.all([
        fetch(`${BASE}/api/admin/delete-shop`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: jar }, body: JSON.stringify({ id: 'check-restore', confirm: 'SUPPRIMER' }) }),
        fetch(`${BASE}/api/admin/delete-shop`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: jar }, body: JSON.stringify({ id: 'check-restore', confirm: 'SUPPRIMER' }) }),
    ]);
    check('concurrence · pas de crash', c1.status === 404 || c2.status === 404 || c1.status === 400 || c2.status === 400,
        `HTTP ${c1.status} / ${c2.status}`);

    /* Suppression douce : la boutique est marquée, pas effacée ; on peut la
       rétablir et le journal d'administration la retient. */
    const auditBefore = await fetch(`${BASE}/api/admin/log`, { headers: { cookie: jar } });
    const auditBody = auditBefore.ok ? await auditBefore.json().catch(() => null) : null;
    check('journal admin · lecture',
        auditBefore.status === 200 && Array.isArray(auditBody && auditBody.entries),
        'HTTP ' + auditBefore.status);
    const restoreNoConfirm = await fetch(`${BASE}/api/admin/restore-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-restore' }),
    });
    check('rétablissement · confirmation requise', restoreNoConfirm.status === 400,
        'HTTP ' + restoreNoConfirm.status);
    const restoreUnknown = await fetch(`${BASE}/api/admin/restore-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'inexistant', confirm: 'RESTAURER' }),
    });
    check('rétablissement · inconnu refusé', restoreUnknown.status === 404,
        'HTTP ' + restoreUnknown.status);
    const restoreShop = await fetch(`${BASE}/api/admin/restore-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-restore', confirm: 'RESTAURER' }),
    });
    check('rétablissement · boutique rétablie', restoreShop.status === 200,
        'HTTP ' + restoreShop.status);
    const purgeAnon = await fetch(`${BASE}/api/admin/purge-deleted`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ days: 30, confirm: 'PURGER' }),
    });
    check('purge supprimés · réservée à l’administration', purgeAnon.status === 401,
        'HTTP ' + purgeAnon.status);
    const purgeNoConfirm = await fetch(`${BASE}/api/admin/purge-deleted`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ days: 30 }),
    });
    check('purge supprimés · confirmation requise', purgeNoConfirm.status === 400,
        'HTTP ' + purgeNoConfirm.status);
    /* Une boutique supprimée il y a un instant reste : trente jours doivent
       passer avant que l'entretien l'efface. Elle est donc encore rétablie
       juste après. */
    const purgeRecent = await fetch(`${BASE}/api/admin/purge-deleted`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ days: 30, confirm: 'PURGER' }),
    });
    const purgeRecentBody = purgeRecent.ok ? await purgeRecent.json().catch(() => null) : null;
    check('purge supprimés · boutiques récentes conservées',
        purgeRecent.status === 200 && Number(purgeRecentBody?.purged) === 0,
        `HTTP ${purgeRecent.status} · ${purgeRecentBody?.purged} purge(s)`);
    const afterUndelete = await health();
    check('rétablissement · compteurs mis à jour',
        Number(afterUndelete.body?.counts?.users) === Number(beforeDel.body?.counts?.users),
        `${afterDel.body?.counts?.users} → ${afterUndelete.body?.counts?.users}`);

    /* Purge définitive : une boutique supprimée puis purgée (« 0 jour »)
       disparaît pour de bon, ses données avec elle, et ne peut plus être
       rétablie. Les autres comptes restent en place. */
    const beforePurge = await health();
    const delGone = await fetch(`${BASE}/api/admin/delete-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-noshop', confirm: 'SUPPRIMER' }),
    });
    check('purge définitive · boutique supprimée', delGone.status === 200, 'HTTP ' + delGone.status);
    const purgeNow = await fetch(`${BASE}/api/admin/purge-deleted`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ days: 0, confirm: 'PURGER' }),
    });
    const purgeNowBody = purgeNow.ok ? await purgeNow.json().catch(() => null) : null;
    check('purge définitive · boutique effacée',
        purgeNow.status === 200 && Number(purgeNowBody?.purged) === 1 && (purgeNowBody?.failed || []).length === 0,
        `HTTP ${purgeNow.status} · ${purgeNowBody?.purged} purge(s) · ${(purgeNowBody?.failed || []).length} échec(s)`);
    const goneRestore = await fetch(`${BASE}/api/admin/restore-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-noshop', confirm: 'RESTAURER' }),
    });
    check('purge définitive · rétablissement refusé', goneRestore.status === 404,
        'HTTP ' + goneRestore.status);
    const afterPurge = await health();
    check('purge définitive · compteurs mis à jour',
        Number(afterPurge.body?.counts?.users) === Number(beforePurge.body?.counts?.users) - 1,
        `${beforePurge.body?.counts?.users} → ${afterPurge.body?.counts?.users}`);

    /* Réessai de la purge, exercé contre le serveur local : refusé sans
       session ou sans le mot PURGER, puis il reprend les boutiques dues.
       Une suppression récente n'est jamais touchée et reste rétablissable. */
    const retryAnon = await fetch(`${BASE}/api/admin/purge-retry`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: 'PURGER' }),
    });
    check('réessai purge · réservé à l’administration', retryAnon.status === 401,
        'HTTP ' + retryAnon.status);
    const retryNoConfirm = await fetch(`${BASE}/api/admin/purge-retry`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({}),
    });
    check('réessai purge · confirmation requise', retryNoConfirm.status === 400,
        'HTTP ' + retryNoConfirm.status);
    const retrySeed = await restorePost({
        confirm: 'RESTAURER',
        tables: { users: [{ id: 'check-retry', email: 'retry@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 }] },
    });
    await fetch(`${BASE}/api/admin/delete-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-retry', confirm: 'SUPPRIMER' }),
    });
    const retryNow = await fetch(`${BASE}/api/admin/purge-retry`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ confirm: 'PURGER' }),
    });
    const retryBody = retryNow.ok ? await retryNow.json().catch(() => null) : null;
    check('réessai purge · suppression récente conservée',
        retrySeed.status === 200 && retryNow.status === 200
            && Number(retryBody?.due) === 0 && Number(retryBody?.purged) === 0,
        `HTTP ${retryNow.status} · ${retryBody?.due} due(s) · ${retryBody?.purged} purge(s)`);
    const retryRestore = await fetch(`${BASE}/api/admin/restore-shop`, {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: jar },
        body: JSON.stringify({ id: 'check-retry', confirm: 'RESTAURER' }),
    });
    check('réessai purge · boutique rétablie', retryRestore.status === 200,
        'HTTP ' + retryRestore.status);
}

/* Concurrence réelle : serveur isolé, base D1 isolée, exactement deux
   comptes actifs. Deux suppressions simultanées doivent en laisser partir
   une seule et refuser l'autre (« last »), puis un compte reste actif. */
async function concurrency() {
    const PORT2 = await distinctPort([PORT, INSPECTOR]);
    const INSPECTOR2 = await distinctPort([PORT, INSPECTOR, PORT2]);
    const BASE2 = `http://127.0.0.1:${PORT2}`;
    const STATE2 = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-commercial-conc-'));
    const command = [
        'npx', 'wrangler', 'dev',
        '--port', String(PORT2),
        '--ip', '127.0.0.1',
        '--inspector-port', String(INSPECTOR2),
        '--persist-to', JSON.stringify(STATE2),
        '--var', JSON.stringify(`ADMIN_EMAILS:${EMAIL}`),
        '--var', JSON.stringify(`ADMIN_CODE:${CODE}`),
    ].join(' ');
    const server = spawn(command, {
        cwd: ROOT,
        shell: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' },
    });
    const keep = (chunk) => { log = (log + String(chunk)).slice(-4000); };
    server.stdout.on('data', keep);
    server.stderr.on('data', keep);
    server.on('error', keep);
    const stopServer = () => {
        try {
            if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
            else server.kill('SIGTERM');
        } catch { /* rien à faire */ }
        try { fs.rmSync(STATE2, { recursive: true, force: true }); } catch {}
    };
    try {
        let up = false;
        for (let i = 0; i < 120 && !up; i += 1) {
            try { if ((await fetch(BASE2 + '/')).ok) up = true; } catch { /* pas encore */ }
            if (!up) await sleep(1000);
        }
        if (!up) { check('concurrence · serveur isolé', false, 'Wrangler ne répond pas (voir le journal)'); return; }
        const login = await fetch(`${BASE2}/api/admin/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: BASE2 },
            body: JSON.stringify({ email: EMAIL, code: CODE }),
        });
        const jar2 = (login.headers.getSetCookie ? login.headers.getSetCookie() : [login.headers.get('set-cookie') || ''])
            .map((line) => String(line).split(';')[0].trim()).filter(Boolean).join('; ');
        check('concurrence · connexion admin isolée', login.status === 200 && !!jar2, 'HTTP ' + login.status);
        if (!jar2) return;
        const seed = await fetch(`${BASE2}/api/admin/restore`, {
            method: 'POST', headers: { cookie: jar2, 'content-type': 'application/json' },
            body: JSON.stringify({ confirm: 'RESTAURER', tables: { users: [
                { id: 'conc-a', email: 'conc-a@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 },
                { id: 'conc-b', email: 'conc-b@local.test', phone: null, phone_digits: null, pass: 'x', salt: 'y', created: 1 },
            ] } }),
        });
        check('concurrence · deux comptes actifs', seed.status === 200, 'HTTP ' + seed.status);
        const del = (id) => fetch(`${BASE2}/api/admin/delete-shop`, {
            method: 'POST', headers: { cookie: jar2, 'content-type': 'application/json' },
            body: JSON.stringify({ id, confirm: 'SUPPRIMER' }),
        });
        const [a, b] = await Promise.all([del('conc-a'), del('conc-b')]);
        const statuses = [a.status, b.status].sort((x, y) => x - y);
        const lost = a.status === 400 ? a : b.status === 400 ? b : null;
        const lostBody = lost ? await lost.json().catch(() => null) : null;
        check('concurrence réelle · une seule suppression sur deux',
            statuses[0] === 200 && statuses[1] === 400 && lostBody?.error === 'last',
            `HTTP ${a.status} / ${b.status}`);
        const concHealth = await fetch(`${BASE2}/api/admin/health?fresh=1`, { headers: { cookie: jar2 } });
        const concBody = concHealth.ok ? await concHealth.json().catch(() => null) : null;
        check('concurrence réelle · un compte reste actif',
            Number(concBody?.counts?.users) === 1,
            `HTTP ${concHealth.status} · ${concBody?.counts?.users} compte(s)`);
    } finally {
        stopServer();
    }
}

async function main() {
    console.log(`Vérification locale · ${BASE} · base D1 de test hors du projet\n`);
    start();
    try {
        if (!(await ready())) {
            check('serveur de test', false, 'Wrangler ne répond pas (journal ci-dessous · CHECK_PORT=8899 pour forcer un port)');
            console.log('\n' + log.trim().split('\n').slice(-12).join('\n'));
            return;
        }
        await pages();
        await audience();
        await concurrency();
    } catch (error) {
        check('vérification', false, error && error.message ? error.message : String(error));
    } finally {
        stop();
    }
    console.log(`\n${checks - failures}/${checks} vérification(s) passée(s)${failures ? ` · ${failures} échec(s)` : ''}`);
    process.exitCode = failures ? 1 : 0;
}

await main();
