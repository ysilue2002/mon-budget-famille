const enc = new TextEncoder();
const SESSION_DAYS = 30;
/* Compte protégé : la fenêtre glissante retombe à sept jours. Un téléphone
   laissé de côté cesse d'être une porte ouverte une semaine plus tard, sans
   déconnecter le commerçant qui travaille tous les jours. */
const SESSION_DAYS_PROTECTED = 7;
const sessionDays = (guarded) => (Number(guarded) ? SESSION_DAYS_PROTECTED : SESSION_DAYS);
/* Plafond absolu : la date glisse à chaque usage, mais une session ne vit
   jamais plus de quatre-vingt-dix jours après son ouverture. Un téléphone
   perdu cesse donc d'être une porte ouverte, même utilisé chaque jour. */
const SESSION_MAX_DAYS = 90;
/* Verrouillage progressif d'un identifiant après des échecs de connexion. */
const LOCK_STEPS = [
  { fails: 10, ms: 15 * 60000 },
  { fails: 15, ms: 3600000 },
  { fails: 20, ms: 86400000 },
];
const MAX_BODY = 2_000_000;
/* Plafond général par adresse réseau : six cents appels d'API en dix minutes.
   Une boutique qui rouvre l'application soixante fois d'affilée n'y arrive pas ;
   un robot qui martèle l'API s'arrête tout de suite. Le compteur est propre à
   l'adresse, comme les autres : un cybercafé ne ferme pas toutes ses boutiques
   d'un coup. Le webhook de paiement est hors plafond : il vient de Stripe, pas
   d'un client, et un refus perdrait un paiement. */
const API_LIMIT = 600;
const API_WINDOW_MS = 10 * 60000;
/* L'écran Santé se relit souvent (bouton Actualiser, retour sur l'onglet)
   pour un tableau qui ne bouge pas plus vite que quelques secondes. La
   réponse reste donc dix secondes en mémoire du Worker : aucun aller-retour
   vers la base pour un rechargement rapproché. Toute action qui change le
   tableau (blocage, purge, levée, dépassement) jette ce cache. */
const HEALTH_CACHE_MS = 10000;
let healthCache = { at: 0, body: null };
const dropHealthCache = () => { healthCache = { at: 0, body: null }; };

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => new Uint8Array(s.match(/.{1,2}/g).map((b) => parseInt(b, 16)));

async function sha256(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

/* Sel fixe : sert à calculer un mot de passe factice quand l'identifiant
   n'existe pas, pour que la connexion prenne le même temps dans les deux cas
   et ne dise pas, par sa durée, quels comptes existent. */
const DUMMY_SALT = '00112233445566778899aabbccddeeff';

async function pbkdf2(password, saltHex) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: unhex(saltHex), iterations: 100000, hash: 'SHA-256' },
    key,
    256,
  );
  return hex(bits);
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const cookieOf = (request, name) => {
  const raw = request.headers.get('cookie') || '';
  const found = raw.split(';').map((p) => p.trim()).find((p) => p.startsWith(name + '='));
  return found ? decodeURIComponent(found.slice(name.length + 1)) : null;
};

const validEmail = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v.trim()) && v.length <= 190;
const validPhone = (v) => typeof v === 'string' && /^\+?[\d ().-]{8,25}$/.test(v.trim());
const digitsOf = (v) => String(v || '').replace(/\D/g, '').replace(/^00/, '');
const validPass = (v) => typeof v === 'string' && v.length >= 8 && v.length <= 200;
/* Canal d'où vient une installation (marche, flyer, radio…). Un mot simple,
   jamais une adresse : ce qui n'est pas une lettre ou un tiret disparaît. */
const cleanSrc = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
/* Code de parrainage : six signes sans I, O, 0 ni 1, faciles à lire et à
   dicter au téléphone. Un par boutique, créé au premier affichage. */
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newRefCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
}
/* Le canal d'une installation parrainée : p- suivi du code, en minuscules,
   comme tous les canaux. */
const refSrc = (code) => (code ? 'p-' + String(code).toLowerCase().replace(/[^a-z0-9]/g, '') : '');

/* Compteur de visites agrégé : un jour, une page, un nombre. Il ne garde ni
   l'adresse du visiteur ni son navigateur, donc il ne sert qu'à savoir quelles
   pages servent. Écriture silencieuse : une erreur de compteur ne casse jamais
   l'affichage d'une page. */
async function bumpVisit(env, path) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    await ensureSchema(env);
    await env.DB.prepare('INSERT INTO visits (day, path, hits) VALUES (?, ?, 1) ON CONFLICT(day, path) DO UPDATE SET hits = hits + 1').bind(day, path).run();
    if ((Number(new Date().getUTCDate()) === 1) && Math.random() < 0.05) {
      await env.DB.prepare('DELETE FROM visits WHERE day < ?').bind(new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10)).run();
    }
  } catch { /* le compteur ne bloque rien */ }
}

let schemaReady;
function ensureSchema(env) {
  if (schemaReady) return schemaReady;
  schemaReady = env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE, phone TEXT, phone_digits TEXT, pass TEXT NOT NULL, salt TEXT NOT NULL, created INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS state (user_id TEXT PRIMARY KEY, json TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS resets (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS mail_log (user_id TEXT PRIMARY KEY, day TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS throttle (key TEXT PRIMARY KEY, hits INTEGER NOT NULL, reset INTEGER NOT NULL)'),
    /* Verrouillage de connexion : un compteur par identifiant (e-mail ou
       numéro), avec la date de fin du blocage. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS login_locks (who TEXT PRIMARY KEY, fails INTEGER NOT NULL, until INTEGER NOT NULL, last INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS state_history (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, rev INTEGER NOT NULL, json TEXT NOT NULL, updated INTEGER NOT NULL, saved INTEGER NOT NULL)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS state_history_user ON state_history(user_id, id)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS public_docs (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, number TEXT NOT NULL, json TEXT NOT NULL, updated INTEGER NOT NULL)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS installs (src TEXT NOT NULL, day TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (src, day))'),
    /* Mesure d'audience maison : un compteur par jour et par page publique.
       Aucun cookie, aucune adresse IP, aucun identifiant de visiteur. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS visits (day TEXT NOT NULL, path TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, path))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)'),
    /* Liste noire d'adresses réseau, décidée par l'administration : chaque
       blocage a une date de fin, jamais une interdiction éternelle. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS ip_bans (ip TEXT PRIMARY KEY, until INTEGER NOT NULL, note TEXT, actor TEXT, created INTEGER NOT NULL)'),
    /* Défi de connexion : une petite addition à résoudre après cinq échecs
       depuis la même adresse. Seule l'empreinte de la réponse est gardée. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS login_challenges (id TEXT PRIMARY KEY, answer TEXT NOT NULL, expires INTEGER NOT NULL)'),
    /* Codes de réinitialisation : huit signes à dicter, valables trente
       minutes, utilisés une seule fois. Seul leur empreinte est stockée. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS reset_codes (code TEXT PRIMARY KEY, user_id TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)'),
    /* Vérification du numéro : un code court, valable quinze minutes, remplacé
       à chaque demande. Seule son empreinte est gardée. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS phone_codes (user_id TEXT PRIMARY KEY, code TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)'),
    /* Codes d'activation Premium : créés par l'admin après paiement, utilisés
       une seule fois par la boutique qui les saisit. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS premium_codes (code TEXT PRIMARY KEY, months INTEGER NOT NULL, created INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, used_by TEXT, expires INTEGER, used_at INTEGER)'),
    /* Journal d'administration : qui a fait quoi, quand. Une ligne ne dit que
       l'action et sa cible, jamais un mot de passe ni un code. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS admin_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS admin_log_at ON admin_log(at)'),
    /* Journal de sécurité par compte : connexions, codes refusés, changements
       sensibles. Le patron lit celui de son équipe ; un vendeur ne voit que le
       sien. Borné aux cent derniers événements par compte. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS security_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS security_log_user ON security_log(user_id, id)'),
    /* Demandes de paiement : Wave ou Orange Money validés à la main, carte
       confirmée par Stripe. La référence est ce que le commerçant écrit dans
       son transfert. */
    env.DB.prepare('CREATE TABLE IF NOT EXISTS payments (id TEXT PRIMARY KEY, ref TEXT NOT NULL, user_id TEXT NOT NULL, months INTEGER NOT NULL, amount INTEGER NOT NULL, method TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, paid_at INTEGER, actor TEXT, note TEXT)'),
  ]).then(async () => {
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN phone_digits TEXT').run(); } catch {}
    // Comptes par téléphone uniquement : l'e-mail et le téléphone deviennent facultatifs.
    const usersTable = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").first();
    const usersSql = usersTable ? String(usersTable.sql || '') : '';
    if (/email\s+TEXT\s+UNIQUE\s+NOT\s+NULL/i.test(usersSql) || /phone\s+TEXT\s+NOT\s+NULL/i.test(usersSql)) {
      // Migration atomique : tout réussit ou rien ne change.
      await env.DB.batch([
        env.DB.prepare('DROP TABLE IF EXISTS users_new'),
        env.DB.prepare('CREATE TABLE users_new (id TEXT PRIMARY KEY, email TEXT UNIQUE, phone TEXT, phone_digits TEXT, pass TEXT NOT NULL, salt TEXT NOT NULL, created INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER)'),
        env.DB.prepare('INSERT INTO users_new (id, email, phone, phone_digits, pass, salt, created, deleted, deleted_at) SELECT id, email, phone, phone_digits, pass, salt, created, 0, NULL FROM users'),
        env.DB.prepare('DROP TABLE users'),
        env.DB.prepare('ALTER TABLE users_new RENAME TO users'),
      ]);
    }
    /* Équipe : un vendeur rattaché au compte du patron travaille sur les mêmes
       données. Placé après la migration de la table users, sinon les colonnes
       ajoutées disparaîtraient avec l'ancienne table. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN owner_id TEXT').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN role TEXT').run(); } catch {}
    /* Droits accordés à chaque vendeur par le patron (JSON). */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN perms TEXT').run(); } catch {}
    /* Nom affiché dans le journal, à la place de l'e-mail. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN name TEXT').run(); } catch {}
    /* Canal de provenance, noté une fois à l'inscription. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN src TEXT').run(); } catch {}
    /* Code de parrainage de la boutique, stable une fois créé. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN ref_code TEXT').run(); } catch {}
    /* Numéro prouvé par un code SMS : la récupération du compte devient plus
       sûre, et l'admin sait à quoi s'en tenir. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN phone_verified INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    /* Abonnement Premium : date de fin, 0 ou vide = gratuit. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN premium_until INTEGER').run(); } catch {}
    /* Parrain d'une boutique et récompense déjà versée : un mois offert à
       chacun après la première vente du filleul, jamais à l'inscription. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN ref_by TEXT').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN referral_rewarded INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    /* Double authentification du commerçant : le secret n'est écrit qu'après
       validation d'un premier code ; totp_last retient le dernier pas de
       temps utilisé pour qu'un code ne serve pas deux fois. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN totp_secret TEXT').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN totp_on INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN totp_last INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    /* Repères des appareils connectés : date, adresse et navigateur. Les
       sessions ouvertes avant cette colonne restent valables, sans date. */
    try { await env.DB.prepare('ALTER TABLE sessions ADD COLUMN created INTEGER').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE sessions ADD COLUMN ip TEXT').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE sessions ADD COLUMN ua TEXT').run(); } catch {}
    /* Compte protégé : le commerçant choisit une fenêtre de session de sept
       jours au lieu de trente. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN guarded INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    /* Suppression douce : une boutique supprimée depuis l'administration
       reste dans la base, marquée, pour pouvoir être rétablie. Elle ne peut
       plus se connecter et n'apparaît plus dans les listes. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN deleted_at INTEGER').run(); } catch {}
    /* Codes d'activation : date de validité et date d'utilisation, pour
       n'accepter un code qu'un temps et savoir qui s'en est servi. */
    try { await env.DB.prepare('ALTER TABLE premium_codes ADD COLUMN expires INTEGER').run(); } catch {}
    try { await env.DB.prepare('ALTER TABLE premium_codes ADD COLUMN used_at INTEGER').run(); } catch {}
    /* Code nominatif : réservé à une boutique précise, pour qu'un code offert
       ne soit pas revendu à un tiers. */
    try { await env.DB.prepare('ALTER TABLE premium_codes ADD COLUMN for_user TEXT').run(); } catch {}
    /* Rappel J-7 : on retient la date de fin déjà annoncée, pour ne pas
       répéter le même e-mail chaque jour. */
    try { await env.DB.prepare('ALTER TABLE users ADD COLUMN premium_reminded INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    /* Relance d'une demande de paiement : une seule fois par demande. */
    try { await env.DB.prepare('ALTER TABLE payments ADD COLUMN notified INTEGER NOT NULL DEFAULT 0').run(); } catch {}
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, owner_id TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, used_by TEXT)',
    ).run(    );
  });
  /* Une panne passagère de la base ne doit pas condamner l'isolate : on oublie
     le schéma en échec pour retenter à la requête suivante. */
  schemaReady.catch(() => { schemaReady = null; });
  return schemaReady;
}

async function currentUser(request, env) {
  const token = cookieOf(request, 'ac_session');
  if (!token) return null;
  const hash = await sha256(token);
  /* Le vendeur hérite du Premium de la boutique, pas du sien. */
  const row = await env.DB.prepare(
    `SELECT s.user_id AS id, u.email, u.phone, u.phone_verified, u.name, u.owner_id, u.role, u.perms, u.totp_on, u.guarded, s.expires, s.created,
       CASE WHEN u.owner_id IS NULL THEN COALESCE(u.premium_until, 0)
            ELSE COALESCE((SELECT o.premium_until FROM users o WHERE o.id = u.owner_id), 0) END AS premium_until
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND COALESCE(u.deleted, 0) = 0`,
  ).bind(hash).first();
  if (!row) return null;
  const now = Date.now();
  const hardEnd = sessionHardEnd(row.created, row.expires);
  if (row.expires < now || now >= hardEnd) {
    await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(hash).run();
    return null;
  }
  /* Expiration glissante : chaque usage repousse la date, donc seule une
     session réellement inutilisée finit par expirer. L'écriture est limitée à
     une fois par heure par session pour ne pas alourdir chaque requête. La
     cible tient compte de la fenêtre (trente jours, sept pour un compte
     protégé) et du plafond absolu : activer le compte protégé raccourcit donc
     la session courante dès la requête suivante. */
  const days = sessionDays(row.guarded);
  const target = Math.min(now + days * 86400000, hardEnd);
  if (Math.abs(Number(row.expires) - target) > 3600000) {
    await env.DB.prepare('UPDATE sessions SET expires = ? WHERE token = ?').bind(target, hash).run();
  }
  return { id: row.id, email: row.email, phone: row.phone, phoneVerified: !!Number(row.phone_verified), name: row.name || null, ownerId: row.owner_id || null, role: row.role || 'owner', perms: parsePerms(row.perms), totp: !!Number(row.totp_on), guarded: !!Number(row.guarded), premiumUntil: Number(row.premium_until) || 0 };
}

/* Fin absolue d'une session : quatre-vingt-dix jours après son ouverture.
   Les sessions ouvertes avant l'ajout de la colonne `created` n'ont pas de
   date : on la déduit de leur expiration pour ne pas les prolonger à vie. */
function sessionHardEnd(created, expires) {
  const opened = Number(created) || Math.max(0, (Number(expires) || 0) - SESSION_DAYS * 86400000);
  return opened + SESSION_MAX_DAYS * 86400000;
}

/* La session garde de quoi la reconnaître dans la liste des appareils : date
   d'ouverture, adresse réseau et navigateur. Aucun de ces repères n'est un
   secret ; le jeton, lui, n'est jamais relu ni affiché. */
async function createSession(env, userId, request, days = SESSION_DAYS) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const windowDays = days === SESSION_DAYS_PROTECTED ? SESSION_DAYS_PROTECTED : SESSION_DAYS;
  const expires = Date.now() + windowDays * 86400000;
  const ip = (request && request.headers.get('cf-connecting-ip')) || 'local';
  const ua = String((request && request.headers.get('user-agent')) || '').slice(0, 200);
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires, created, ip, ua) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(await sha256(token), userId, expires, Date.now(), ip, ua).run();
  /* Cinq appareils au plus par compte : au-delà, la session la plus ancienne
     est fermée. Une boutique n'a jamais besoin de dix téléphones connectés, et
     une liste trop longue rend la révocation illisible. La plus récente (celle
     qu'on vient d'ouvrir) reste toujours dans les cinq. */
  await env.DB.prepare(
    'DELETE FROM sessions WHERE user_id = ? AND token NOT IN (SELECT token FROM sessions WHERE user_id = ? ORDER BY COALESCE(created, 0) DESC, expires DESC LIMIT 5)',
  ).bind(userId, userId).run();
  return `ac_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${windowDays * 86400}`;
}

/* Code de réinitialisation : huit signes sans I, O, 0 ni 1, faciles à dicter
   au téléphone quand le client n'a pas accès à son e-mail. */
function newResetCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
}
const normalizeResetCode = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/* SMS de récupération : le même code à huit signes, pour les boutiques qui
   n'ont qu'un numéro. Le fournisseur est branché par deux secrets
   (SENT_API_KEY et SENT_PROJECT_ID) : sans eux, rien ne part et l'assistance
   reste le recours. Aucun envoi n'est bloquant. */
const smsReady = (env) => !!(env.SENT_API_KEY && env.SENT_PROJECT_ID);
async function sendSms(env, to, text) {
  if (!smsReady(env)) return false;
  const digits = digitsOf(to);
  if (digits.length < 8) return false;
  try {
    const r = await fetch('https://api.sent.dm/v1/messages', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.SENT_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ project_id: env.SENT_PROJECT_ID, channel: 'sms', to: '+' + digits, text }),
    });
    return r.ok;
  } catch { return false; }
}
/* Un envoi SMS qui échoue — crédit épuisé, fournisseur en panne — laisse une
   ligne dans le journal d'administration. Sinon on le découvre par un client
   qui n'a jamais reçu son code. Seuls les quatre derniers chiffres servent de
   repère : le numéro complet n'a rien à faire dans un journal. */
async function noteSmsFail(env, to, why) {
  const digits = digitsOf(to);
  await adminLog(env, 'système', 'sms', digits ? '…' + digits.slice(-4) : null, `échec d'envoi · ${why}`);
}
async function sendResetSms(env, to, code) {
  if (!smsReady(env)) return false;
  return sendSms(env, to, `Assistant Commercial : votre code de réinitialisation est ${code}. Valable 30 minutes, à usage unique.`);
}

/* Vérification du numéro : six chiffres, valables quinze minutes. Elle prouve
   que le numéro est bien celui de la boutique avant de s'en servir pour la
   récupération. Un envoi qui échoue ne bloque jamais l'inscription. */
const PHONE_CODE_MS = 15 * 60000;
function newPhoneCode() {
  const bytes = crypto.getRandomValues(new Uint32Array(1));
  return String(100000 + (bytes[0] % 900000));
}
const normalizePhoneCode = (v) => String(v || '').replace(/\D/g, '').slice(0, 6);
async function sendVerifySms(env, to, code) {
  return sendSms(env, to, `Assistant Commercial : votre code de vérification est ${code}. Valable 15 minutes. Si vous n'avez rien demandé, ignorez ce message.`);
}
async function issuePhoneCode(env, userId, phone) {
  const code = newPhoneCode();
  await env.DB.prepare('DELETE FROM phone_codes WHERE user_id = ?').bind(userId).run();
  await env.DB.prepare('INSERT INTO phone_codes (user_id, code, created, expires, tries) VALUES (?, ?, ?, ?, 0)')
    .bind(userId, await sha256('phone:' + code), Date.now(), Date.now() + PHONE_CODE_MS).run();
  const sent = await sendVerifySms(env, phone, code);
  if (!sent) await env.DB.prepare('DELETE FROM phone_codes WHERE user_id = ?').bind(userId).run();
  return sent;
}

async function sendResetMail(env, to, code, link) {
  if (!env.RESEND_API_KEY) return false;
  const from = env.MAIL_FROM || 'Assistant Commercial <onboarding@resend.dev>';
  const text = `Bonjour,\n\nVotre code pour choisir un nouveau mot de passe Assistant Commercial :\n\n    ${code}\n\nIl est valable 30 minutes et ne sert qu'une fois. Ouvrez l'application ici :\n${link}\n\nDans l'application : « Mot de passe oublié ? », puis saisissez ce code et votre nouveau mot de passe.\n\nSi vous n'avez rien demandé, ignorez cet e-mail : votre mot de passe ne change pas.`;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: 'Assistant Commercial : votre code de réinitialisation', text }),
    });
    return r.ok;
  } catch { return false; }
}

/* Rappel de fin de Premium : un e-mail à J-7, une fois par période. Sans clé
   d'envoi, rien ne part : l'admin garde la liste « finit bientôt » pour
   prévenir à la main. */
async function sendPremiumMail(env, to, days, link) {
  if (!env.RESEND_API_KEY) return false;
  const from = env.MAIL_FROM || 'Assistant Commercial <onboarding@resend.dev>';
  const text = `Bonjour,\n\nVotre Premium Assistant Commercial se termine dans ${days} jour${days > 1 ? 's' : ''}.\n\nPour garder vos vendeurs et retirer les publicités, renouvelez depuis l'application :\n${link}\n\nRéglages → Premium → Payer maintenant.\n\nSi vous avez déjà renouvelé, ignorez ce message.`;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject: 'Assistant Commercial : votre Premium se termine bientôt', text }),
    });
    return r.ok;
  } catch { return false; }
}

/* Rappel J-7 : une fois par jour au maximum, et une seule fois par période
   Premium. Il part à la première requête de la journée (l'ouverture de
   l'application par n'importe qui), sans cron à configurer. Sans clé d'envoi,
   la date n'est pas retenue : le jour où la clé arrive, le rappel part. */
async function maybePremiumReminder(env, origin) {
  if (!env.RESEND_API_KEY) return;
  /* Une réservation par heure : plusieurs requêtes simultanées ne peuvent pas
     envoyer le même rappel, et dix boutiques par heure suffisent sans risquer
     de dépasser le temps d'un Worker. */
  const slot = new Date().toISOString().slice(0, 13);
  const claim = await env.DB.prepare(
    "INSERT INTO app_config (key, value) VALUES ('premiumRemindedOn', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE app_config.value <> excluded.value",
  ).bind(slot).run();
  if (!claim.meta || !claim.meta.changes) return;
  const now = Date.now();
  const soon = await env.DB.prepare(
    'SELECT id, email, premium_until FROM users WHERE owner_id IS NULL AND COALESCE(deleted, 0) = 0 AND premium_until > ? AND premium_until < ? AND email IS NOT NULL AND COALESCE(premium_reminded, 0) <> premium_until LIMIT 10',
  ).bind(now, now + 7 * 86400000).all();
  for (const u of soon.results || []) {
    /* Réservation par boutique : deux ouvertures simultanées n'envoient
       qu'un e-mail. Une réservation annulée si l'envoi échoue. */
    const until = Number(u.premium_until) || 0;
    const own = await env.DB.prepare('UPDATE users SET premium_reminded = ? WHERE id = ? AND COALESCE(premium_reminded, 0) <> ?')
      .bind(until, u.id, until).run();
    if (!own.meta || !own.meta.changes) continue;
    const days = Math.max(1, Math.ceil((until - now) / 86400000));
    const sent = await sendPremiumMail(env, u.email, days, origin);
    if (!sent) await env.DB.prepare('UPDATE users SET premium_reminded = 0 WHERE id = ?').bind(u.id).run();
  }
  /* Demandes de paiement oubliées : une relance, une seule fois, après 24 h.
     Le bouton de l'admin reste là pour relancer à la main. */
  const stale = await env.DB.prepare(
    "SELECT p.id, p.ref, p.months, p.amount, u.email FROM payments p JOIN users u ON u.id = p.user_id WHERE p.status = 'pending' AND COALESCE(p.notified, 0) = 0 AND p.created < ? AND u.email IS NOT NULL LIMIT 10",
  ).bind(now - 86400000).all();
  for (const p of stale.results || []) {
    const own = await env.DB.prepare('UPDATE payments SET notified = 1 WHERE id = ? AND COALESCE(notified, 0) = 0').bind(p.id).run();
    if (!own.meta || !own.meta.changes) continue;
    const text = `Bonjour,\n\nVotre demande Premium ${p.ref} (${p.months} mois, ${p.amount} FCFA) est toujours en attente.\n\nSi vous avez déjà transféré, envoyez-nous la preuve sur WhatsApp. Sinon, recommencez depuis l'application : Réglages → Premium → Payer maintenant.`;
    const sent = await sendTextMail(env, p.email, 'Assistant Commercial : paiement en attente', text);
    if (!sent) await env.DB.prepare('UPDATE payments SET notified = 0 WHERE id = ?').bind(p.id).run();
  }
}

/* Base32 (RFC 4648) : c'est l'alphabet que les applications
d'authentification affichent. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32decode(text) {
  const clean = String(text || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of clean) {
    value = (value << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
      /* On ne garde que les bits restants : sans ce masque, la valeur dépasse
         32 bits et les octets suivants sont faux. */
      value &= (1 << bits) - 1;
    }
  }
  return new Uint8Array(out);
}
/* Sens inverse : un secret aléatoire devient le texte que l'application
   d'authentification accepte (vingt octets, trente-deux signes). */
function b32encode(bytes) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += B32[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
const newTotpSecret = () => b32encode(crypto.getRandomValues(new Uint8Array(20)));
function totpUri(email, secret) {
  const name = String(email || '').trim();
  const label = 'Assistant Commercial' + (name ? ':' + name : '');
  return `otpauth://totp/${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent('Assistant Commercial')}&algorithm=SHA1&digits=6&period=30`;
}
async function hotp(secret, counter) {
  const key = await crypto.subtle.importKey('raw', b32decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const buf = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i -= 1) { buf[i] = c & 255; c = Math.floor(c / 256); }
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, buf));
  const off = mac[mac.length - 1] & 15;
  const num = ((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(num % 1000000).padStart(6, '0');
}
const totpAt = (secret, ms) => hotp(secret, Math.floor(Number(ms) / 30000));
/* Second facteur optionnel : « email:BASE32,email:BASE32 » dans ADMIN_TOTP.
   Une personne sans secret garde le seul code d'administration. */
function adminTotps(env) {
  const map = new Map();
  for (const part of String(env.ADMIN_TOTP || '').split(',')) {
    const at = part.indexOf(':');
    if (at < 1) continue;
    const mail = part.slice(0, at).trim().toLowerCase();
    const secret = part.slice(at + 1).trim();
    if (mail && secret) map.set(mail, secret);
  }
  return map;
}
/* Renvoie le pas de temps (compteur de 30 s) qui correspond au code, ou null.
   Le compteur sert aussi à refuser un code déjà utilisé : sans cela, six
   chiffres lus par-dessus une épaule resteraient valables quatre-vingt-dix
   secondes, et rejouables. */
async function totpMatch(secret, code, now) {
  const given = String(code || '').replace(/\D/g, '');
  if (!secret || given.length !== 6) return null;
  const at = Number(now) || Date.now();
  for (const step of [-1, 0, 1]) {
    const counter = Math.floor((at + step * 30000) / 30000);
    if (same(given, await hotp(secret, counter))) return counter;
  }
  return null;
}
async function totpOk(env, email, code) {
  const secret = adminTotps(env).get(String(email || '').trim().toLowerCase());
  if (!secret) return true;
  return (await totpMatch(secret, code, Date.now())) !== null;
}
async function totpLastUsed(env, email) {
  try {
    const row = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind('totp:' + email).first();
    return Number(row && row.value) || 0;
  } catch { return 0; }
}
async function totpRemember(env, email, counter) {
  try {
    await env.DB.prepare("INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind('totp:' + email, String(counter)).run();
  } catch { /* un échec mémoire ne doit pas empêcher la connexion */ }
}

/* Codes de secours : si le téléphone est perdu, un code à usage unique ouvre
   encore l'administration. Seule leur empreinte est gardée, comme un mot de
   passe : l'écran les affiche une fois, puis plus jamais. */
const BACKUP_COUNT = 8;
function newBackupCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const s = [...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
  return s.slice(0, 4) + '-' + s.slice(4);
}
const normalizeBackupCode = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const backupKey = (email) => 'totpb:' + String(email || '').trim().toLowerCase();
const backupHash = (email, code) => sha256('backup:' + String(email || '').trim().toLowerCase() + ':' + normalizeBackupCode(code));
async function backupHashes(env, email) {
  try {
    const row = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind(backupKey(email)).first();
    const list = row ? JSON.parse(String(row.value || '[]')) : [];
    return Array.isArray(list) ? list.map(String) : [];
  } catch { return []; }
}
async function backupCodesLeft(env, email) {
  return (await backupHashes(env, email)).length;
}
async function issueBackupCodes(env, email) {
  const list = [];
  for (let i = 0; i < BACKUP_COUNT; i += 1) list.push(newBackupCode());
  const hashes = [];
  for (const c of list) hashes.push(await backupHash(email, c));
  /* Une nouvelle liste remplace l'ancienne : un papier égaré ne doit pas
     rester une clé éternelle. */
  await env.DB.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(backupKey(email), JSON.stringify(hashes)).run();
  return list;
}
async function useBackupCode(env, email, code) {
  const plain = normalizeBackupCode(code);
  if (plain.length !== 8) return false;
  const key = backupKey(email);
  const hash = await backupHash(email, plain);
  /* Retrait sous condition sur l'ancienne valeur : deux essais simultanés du
     même code ne peuvent pas le dépenser deux fois. */
  for (let i = 0; i < 2; i += 1) {
    const row = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind(key).first().catch(() => null);
    if (!row) return false;
    let list;
    try { list = JSON.parse(String(row.value || '[]')); } catch { return false; }
    if (!Array.isArray(list) || !list.includes(hash)) return false;
    const next = JSON.stringify(list.filter((h) => h !== hash));
    const done = await env.DB.prepare('UPDATE app_config SET value = ? WHERE key = ? AND value = ?')
      .bind(next, key, String(row.value)).run().catch(() => null);
    if (done && done.meta && done.meta.changes) return true;
  }
  return false;
}

/* Codes de secours du commerçant : même principe que ceux de l'administration,
   mais rangés par identifiant de compte — une boutique peut n'avoir ni e-mail
   ni numéro. Sans eux, un téléphone perdu fermerait le compte pour de bon. */
const userBackupKey = (id) => 'utotpb:' + String(id || '');
const userBackupHash = (id, code) => sha256('ubackup:' + String(id || '') + ':' + normalizeBackupCode(code));
async function issueUserBackupCodes(env, id) {
  const list = [];
  for (let i = 0; i < BACKUP_COUNT; i += 1) list.push(newBackupCode());
  const hashes = [];
  for (const c of list) hashes.push(await userBackupHash(id, c));
  await env.DB.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(userBackupKey(id), JSON.stringify(hashes)).run();
  return list;
}
async function useUserBackupCode(env, id, code) {
  const plain = normalizeBackupCode(code);
  if (plain.length !== 8) return false;
  const key = userBackupKey(id);
  const hash = await userBackupHash(id, plain);
  for (let i = 0; i < 2; i += 1) {
    const row = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind(key).first().catch(() => null);
    if (!row) return false;
    let list;
    try { list = JSON.parse(String(row.value || '[]')); } catch { return false; }
    if (!Array.isArray(list) || !list.includes(hash)) return false;
    const next = JSON.stringify(list.filter((h) => h !== hash));
    const done = await env.DB.prepare('UPDATE app_config SET value = ? WHERE key = ? AND value = ?')
      .bind(next, key, String(row.value)).run().catch(() => null);
    if (done && done.meta && done.meta.changes) return true;
  }
  return false;
}

/* Une demande sans transfert au bout de trente jours n'est plus une demande :
   elle est marquée expirée, la boutique peut recommencer, et l'admin ne voit
   plus une ligne qui traîne. Le balayage se fait à la lecture, sans réveil
   planifié. */
const PENDING_DAYS = 30;
async function expireStalePayments(env, now) {
  const cutoff = (Number(now) || Date.now()) - PENDING_DAYS * 86400000;
  try {
    const r = await env.DB.prepare(
      "UPDATE payments SET status = 'expired', note = COALESCE(note, 'demande expirée') WHERE status = 'pending' AND created < ?",
    ).bind(cutoff).run();
    const n = Number((r.meta && r.meta.changes) || 0);
    if (n) await adminLog(env, 'systeme', 'request-expire', null, `${n} demande(s) sans transfert`);
    /* Les jetons d'accord, d'avertissement et de relance d'une demande qui
       n'est plus en attente ne servent plus à rien. */
    await env.DB.prepare(
      "DELETE FROM app_config WHERE (key LIKE 'payok:%' OR key LIKE 'paywarn:%' OR key LIKE 'paywait:%') AND substr(key, instr(key, ':') + 1) NOT IN (SELECT id FROM payments WHERE status = 'pending')",
    ).run().catch(() => {});
    return n;
  } catch { return 0; }
}

/* La boutique est prévenue trois jours avant l'expiration : elle a encore le
   temps de payer, ou d'annuler et de recommencer. Un seul avertissement par
   demande, celui qui a réellement pu partir. */
const PAY_WARN_DAYS = 3;
const needsExpiryWarning = (created, now) => {
  const age = (Number(now) || Date.now()) - (Number(created) || 0);
  return age >= (PENDING_DAYS - PAY_WARN_DAYS) * 86400000 && age < PENDING_DAYS * 86400000;
};
async function warnExpiringPayments(env, now) {
  const at = Number(now) || Date.now();
  try {
    const rows = await env.DB.prepare(
      "SELECT p.id, p.ref, p.months, p.amount, u.email FROM payments p JOIN users u ON u.id = p.user_id WHERE p.status = 'pending' AND p.created >= ? AND p.created < ? LIMIT 50",
    ).bind(at - PENDING_DAYS * 86400000, at - (PENDING_DAYS - PAY_WARN_DAYS) * 86400000).all();
    let n = 0;
    for (const r of rows.results || []) {
      const key = 'paywarn:' + r.id;
      const done = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind(key).first().catch(() => null);
      if (done) continue;
      const text = `Bonjour,\n\nVotre demande Premium ${r.ref} (${r.months} mois, ${r.amount} FCFA) expire dans ${PAY_WARN_DAYS} jours.\n\nSi vous avez déjà transféré, envoyez-nous la preuve sur WhatsApp. Sinon, annulez-la et recommencez depuis l'application.`;
      const mailed = await sendTextMail(env, r.email, 'Assistant Commercial : votre demande expire bientôt', text);
      if (!mailed) continue;
      await env.DB.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, String(at)).run();
      n += 1;
    }
    if (n) await adminLog(env, 'systeme', 'request-warn', null, `${n} boutique(s) prévenue(s) avant expiration`);
    return n;
  } catch { return 0; }
}

/* Un premier accord qui attend depuis quarante-huit heures est relancé auprès
   de celui qui l'a donné : sans cela, le mois reste fermé sans que personne
   ne s'en aperçoive. */
const APPROVAL_ALERT_HOURS = 48;
const needsApprovalAlert = (at, now) => {
  const since = (Number(now) || Date.now()) - (Number(at) || 0);
  return Number(at) > 0 && since >= APPROVAL_ALERT_HOURS * 3600000;
};
async function alertStaleApprovals(env, now) {
  const at = Number(now) || Date.now();
  try {
    const rows = await env.DB.prepare("SELECT key, value FROM app_config WHERE key LIKE 'payok:%'").all();
    let n = 0;
    for (const r of rows.results || []) {
      let appr;
      try { appr = JSON.parse(String(r.value)); } catch { continue; }
      if (!appr || !appr.by || !needsApprovalAlert(appr.at, at)) continue;
      const id = String(r.key).slice(6);
      const done = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind('paywait:' + id).first().catch(() => null);
      if (done) continue;
      const pay = await env.DB.prepare("SELECT ref, months, amount FROM payments WHERE id = ? AND status = 'pending'").bind(id).first().catch(() => null);
      if (!pay) continue;
      const text = `Bonjour,\n\nVotre accord sur ${pay.ref} (${pay.months} mois, ${pay.amount} FCFA) attend toujours un second administrateur. Ouvrez Administration, onglet Paiements, pour le faire confirmer.\n\nAucun mois n'est ouvert tant que personne n'a confirmé.`;
      const mailed = await sendTextMail(env, appr.by, 'Assistant Commercial : un second accord est attendu', text);
      if (!mailed) continue;
      await env.DB.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind('paywait:' + id, String(at)).run();
      n += 1;
    }
    if (n) await adminLog(env, 'systeme', 'payment-approval-alert', null, `${n} premier(s) accord(s) relancé(s)`);
    return n;
  } catch { return 0; }
}

/* Un seul balayage, à chaque lecture des demandes : expiration, avertissement
   avant échéance, relance d'un accord oublié. Aucun envoi n'est bloquant. */
async function sweepPayments(env) {
  const now = Date.now();
  const expired = await expireStalePayments(env, now);
  await warnExpiringPayments(env, now);
  await alertStaleApprovals(env, now);
  return expired;
}

/* Reçu de paiement : au commerçant, et en copie au support s'il est réglé.
   Sans clé d'envoi, le reçu reste affiché dans l'application et l'admin le
   transmet sur WhatsApp. */
async function sendReceiptMail(env, to, info) {
  if (!env.RESEND_API_KEY || !to) return false;
  const from = env.MAIL_FROM || 'Assistant Commercial <onboarding@resend.dev>';
  /* Une copie mal saisie ne doit pas faire échouer le reçu du commerçant. */
  const copy = validEmail(String(env.SUPPORT_EMAIL || '').trim()) ? String(env.SUPPORT_EMAIL).trim() : '';
  const text = `Bonjour${info.shop ? ' ' + info.shop : ''},\n\nNous avons reçu votre paiement.\n\n  ${info.months} mois de Premium · ${info.amount} FCFA\n  Référence : ${info.ref}\n  Premium valable jusqu'au ${new Date(info.until).toLocaleDateString('fr-FR')}\n\nMerci. L'équipe Assistant Commercial.`;
  try {
    const body = { from, to: [to], subject: 'Assistant Commercial : paiement reçu', text };
    if (copy) body.bcc = [copy];
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return r.ok;
  } catch { return false; }
}

/* Relance d'une demande en attente : e-mail simple, sans reçu. */
async function sendTextMail(env, to, subject, text) {
  if (!env.RESEND_API_KEY || !to) return false;
  const from = env.MAIL_FROM || 'Assistant Commercial <onboarding@resend.dev>';
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    return r.ok;
  } catch { return false; }
}

/* CSV pour la comptabilité : une cellule entre guillemets dès qu'elle contient
   une virgule, un guillemet ou un saut de ligne. Le BOM fait ouvrir le fichier
   en UTF-8 par Excel. */
const csvCell = (v) => {
  const s = String(v == null ? '' : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const csvOf = (rows) => '\ufeff' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

/* Journal d'administration. Écrit après coup, jamais à la place de l'action :
   une panne du journal ne doit pas empêcher d'offrir un mois ou de débloquer
   un compte. Conservé un peu plus d'un an, puis oublié. */
async function adminLog(env, actor, action, target, detail) {
  try {
    await env.DB.prepare('INSERT INTO admin_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)')
      .bind(Date.now(), String(actor || '—'), String(action), target ? String(target).slice(0, 120) : null, detail ? String(detail).slice(0, 300) : null).run();
    await env.DB.prepare('DELETE FROM admin_log WHERE at < ?').bind(Date.now() - 400 * 86400000).run();
  } catch { /* le journal ne fait jamais échouer une action */ }
}

/* Journal de sécurité d'un compte. Même règle : l'écriture ne doit jamais
   empêcher l'action qu'elle raconte. Une ligne ne contient ni mot de passe ni
   code, seulement le fait et un repère court. */
async function secLog(env, userId, action, detail = '') {
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO security_log (user_id, at, action, detail) VALUES (?, ?, ?, ?)')
        .bind(String(userId), Date.now(), String(action), detail ? String(detail).slice(0, 120) : null),
      env.DB.prepare('DELETE FROM security_log WHERE user_id = ? AND id NOT IN (SELECT id FROM security_log WHERE user_id = ? ORDER BY id DESC LIMIT 100)')
        .bind(String(userId), String(userId)),
      env.DB.prepare('DELETE FROM security_log WHERE at < ?').bind(Date.now() - 400 * 86400000),
    ]);
  } catch { /* le journal ne fait jamais échouer une action */ }
}

/* Taux d'échec de connexion en pourcentage, une décimale : les échecs de mot
   de passe et de code 2FA comparés aux connexions réussies. */
function loginFailRate(ok, fail) {
  const good = Math.max(0, Number(ok) || 0);
  const bad = Math.max(0, Number(fail) || 0);
  const total = good + bad;
  return total ? Math.round((bad / total) * 1000) / 10 : 0;
}

/* Stripe : carte bancaire. Rien ne s'active ici sans les deux secrets ; sans
   eux, l'écran propose Wave, Orange Money ou WhatsApp. */
async function stripeCheckout(env, origin, months, amount, userId) {
  if (!env.STRIPE_SECRET_KEY) return null;
  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', `${origin}/?paid=1`);
  form.set('cancel_url', `${origin}/?paid=0`);
  form.set('client_reference_id', userId);
  form.set('metadata[user_id]', userId);
  form.set('metadata[months]', String(months));
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', 'xof');
  form.set('line_items[0][price_data][unit_amount]', String(Math.round(amount)));
  form.set('line_items[0][price_data][product_data][name]', `Assistant Commercial — ${months} mois`);
  try {
    const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!r.ok) return null;
    const d = await r.json();
    return d && d.url ? { id: String(d.id || ''), url: String(d.url) } : null;
  } catch { return null; }
}

/* Signature Stripe : HMAC-SHA256 de « horodatage.corps ». Cinq minutes de
   tolérance, et une signature valide parmi celles annoncées suffit. */
async function stripeEvent(env, raw, header) {
  const secret = String(env.STRIPE_WEBHOOK_SECRET || '');
  if (!secret || !header) return null;
  const parts = String(header).split(',').map((p) => p.trim());
  const stamp = (parts.find((p) => p.startsWith('t=')) || '').slice(2);
  const sigs = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  const ts = Number(stamp);
  if (!Number.isFinite(ts) || !sigs.length) return null;
  if (Math.abs(Date.now() / 1000 - ts) > 300) return null;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${raw}`)));
  if (!sigs.some((s) => same(s, expected))) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/* Un seul lien officiel pour toute l'application : celui saisi dans
   l'administration. À défaut, l'adresse par laquelle la demande est arrivée. */
const OFFICIAL_URL_RE = /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s]*)?$/i;
async function officialBase(env, url) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'officialUrl'").first();
    const v = row ? String(row.value || '').trim() : '';
    if (v && OFFICIAL_URL_RE.test(v)) return v.replace(/\/+$/, '');
  } catch { /* base indisponible : on retombe sur l'adresse de la requête */ }
  return url.origin;
}

async function blocked(env, key, limit) {
  const row = await env.DB.prepare('SELECT hits, reset FROM throttle WHERE key = ?').bind(key).first();
  return !!row && row.reset > Date.now() && row.hits >= limit;
}

async function tooMany(env, key, limit, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT hits, reset FROM throttle WHERE key = ?').bind(key).first();
  if (!row || row.reset < now) {
    await env.DB.prepare('INSERT INTO throttle (key, hits, reset) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET hits = 1, reset = excluded.reset').bind(key, now + windowMs).run();
    return false;
  }
  if (row.hits >= limit) return true;
      await env.DB.prepare('UPDATE throttle SET hits = hits + 1 WHERE key = ?').bind(key).run();
  return false;
}

/* Plafond général d'une adresse réseau. Le comptage vit dans la mémoire du
   Worker : un appel ordinaire n'écrit donc rien dans la base, alors qu'un
   compteur en base écrivait une ligne par appel — dix mille lignes par jour
   offertes à qui martèle. La base ne retient qu'un blocage, une seule fois,
   quand une adresse dépasse le plafond : assez pour que l'administration le
   voie au lieu de le deviner. Le compteur est propre à l'isolate ; c'est un
   premier rideau, les verrous de connexion et la liste noire restent derrière. */
const API_MEMO_MAX = 5000;
const apiMemo = new Map();
function apiBucket(addr, now) {
  const slot = Math.floor(now / API_WINDOW_MS);
  const row = apiMemo.get(addr);
  if (row && row.slot === slot) {
    row.hits += 1;
    return row;
  }
  /* Une adresse ne se souvient que d'une fenêtre : les autres se jettent, pour
     qu'une liste d'adresses ne grossisse pas sans fin dans la mémoire. */
  if (apiMemo.size >= API_MEMO_MAX) {
    for (const [key, value] of apiMemo) if (value.slot !== slot) apiMemo.delete(key);
    if (apiMemo.size >= API_MEMO_MAX) apiMemo.clear();
  }
  const fresh = { slot, hits: 1, blocked: false };
  apiMemo.set(addr, fresh);
  return fresh;
}
/* Un dépassement n'est pas seulement refusé : il est signalé. Le journal en
   garde une ligne sept jours (l'écran Santé la montre), et le support reçoit
   un mot si l'envoi d'e-mails est configuré. Ni l'un ni l'autre ne retarde le
   refus ni ne le défait : une panne de journal ou d'e-mail laisse le 429
   intact. */
async function alertApiLimit(env, who, slot) {
  const until = (slot + 1) * API_WINDOW_MS;
  await adminLog(env, 'systeme', 'api-limit', who, `${API_LIMIT} appels en 10 min · refus jusqu'à ${new Date(until).toISOString().slice(11, 16)} UTC`);
  const support = validEmail(String(env.SUPPORT_EMAIL || '').trim()) ? String(env.SUPPORT_EMAIL).trim() : '';
  if (!support || !env.RESEND_API_KEY) return;
  await sendTextMail(
    env, support,
    'Assistant Commercial : une adresse a dépassé le plafond',
    `L'adresse ${who} a dépassé ${API_LIMIT} appels d'API en dix minutes. Elle est refusée jusqu'à ${new Date(until).toLocaleString('fr-FR')}.\n\nSi c'est un robot, bloquez-la depuis Administration → Santé. Si c'est un client, vérifiez qu'un appareil ne boucle pas.`,
  ).catch(() => false);
}
async function apiLimitReached(env, addr) {
  const who = String(addr || 'local');
  const row = apiBucket(who, Date.now());
  if (row.hits <= API_LIMIT) return row.blocked;
  if (!row.blocked) {
    row.blocked = true;
    /* Le blocage se retient une seule fois par fenêtre. Une base en panne
       n'ouvre pas la porte pour autant : le refus tient sans elle. */
    try {
      await env.DB.prepare(
        'INSERT INTO throttle (key, hits, reset) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET hits = excluded.hits, reset = excluded.reset',
      ).bind('api:' + who, API_LIMIT, (row.slot + 1) * API_WINDOW_MS).run();
    } catch { /* le journal du plafond ne fait pas échouer le refus */ }
    await alertApiLimit(env, who, row.slot);
    dropHealthCache();
  }
  return true;
}

/* Verrouillage progressif : dix échecs ferment un identifiant quinze minutes,
   quinze échecs une heure, vingt échecs un jour. Le compteur s'oublie après
   sept jours sans échec et une connexion réussie le remet à zéro. Le verrou
   vise l'identifiant, pas l'adresse réseau : un cybercafé ne bloque pas
   toutes ses boutiques d'un coup. */
function lockFor(fails) {
  const step = [...LOCK_STEPS].reverse().find((s) => fails >= s.fails);
  return step ? step.ms : 0;
}
const lockWho = (identifier) => {
  const id = String(identifier || '').trim();
  return id.includes('@') ? id.toLowerCase() : digitsOf(id);
};
async function lockState(env, who) {
  if (!who) return 0;
  const row = await env.DB.prepare('SELECT until FROM login_locks WHERE who = ?').bind(who).first().catch(() => null);
  const until = row ? Number(row.until) || 0 : 0;
  return until > Date.now() ? until : 0;
}
async function noteLoginFail(env, who) {
  if (!who) return 0;
  const now = Date.now();
  const row = await env.DB.prepare('SELECT fails, last FROM login_locks WHERE who = ?').bind(who).first().catch(() => null);
  const fresh = row && now - (Number(row.last) || 0) < 7 * 86400000;
  const fails = (fresh ? Number(row.fails) || 0 : 0) + 1;
  const until = now + lockFor(fails);
  await env.DB.prepare('INSERT INTO login_locks (who, fails, until, last) VALUES (?, ?, ?, ?) ON CONFLICT(who) DO UPDATE SET fails = excluded.fails, until = excluded.until, last = excluded.last')
    .bind(who, fails, until, now).run().catch(() => {});
  return until;
}
async function clearLoginLock(env, who) {
  if (!who) return;
  await env.DB.prepare('DELETE FROM login_locks WHERE who = ?').bind(who).run().catch(() => {});
}

/* Liste noire d'adresses : un refus net, avec une date de fin en base. Elle
   s'applique à la connexion et à l'inscription, jamais à une session déjà
   ouverte : on ne coupe pas une caisse en pleine journée de travail. */
const IP_RE = /^[0-9a-f:.]{3,45}$/i;
async function ipBanned(env, ip) {
  const addr = String(ip || '').trim();
  if (!IP_RE.test(addr)) return false;
  try {
    const row = await env.DB.prepare('SELECT until FROM ip_bans WHERE ip = ?').bind(addr).first();
    return !!row && Number(row.until) > Date.now();
  } catch { return false; }
}

/* Cinq échecs depuis une adresse : une petite addition à résoudre avant de
   réessayer. Elle coûte deux secondes à un humain et arrête les robots, avant
   que le verrou de quinze minutes ne tombe. Le défi sert une seule fois. */
const CAPTCHA_AFTER = 5;
async function ipFailures(env, ip) {
  try {
    const row = await env.DB.prepare('SELECT hits, reset FROM throttle WHERE key = ?').bind('login-ip:' + ip).first();
    return row && Number(row.reset) > Date.now() ? Number(row.hits) || 0 : 0;
  } catch { return 0; }
}
async function newChallenge(env) {
  const a = 2 + Math.floor(Math.random() * 8);
  const b = 2 + Math.floor(Math.random() * 8);
  const id = hex(crypto.getRandomValues(new Uint8Array(8)));
  const answer = String(a + b);
  await env.DB.prepare('INSERT INTO login_challenges (id, answer, expires) VALUES (?, ?, ?)')
    .bind(id, await sha256(id + ':' + answer), Date.now() + 10 * 60000).run();
  return { id, question: `${a} + ${b}`, expires: 600 };
}
async function challengeOk(env, id, answer) {
  const key = String(id || '').trim();
  const given = String(answer || '').replace(/\D/g, '').slice(0, 3);
  if (!/^[a-f0-9]{16}$/.test(key) || !given) return false;
  const row = await env.DB.prepare('SELECT answer, expires FROM login_challenges WHERE id = ?').bind(key).first().catch(() => null);
  /* Le défi est consommé même si la réponse est fausse : on ne laisse pas
     rejouer une addition jusqu'à tomber juste. */
  await env.DB.prepare('DELETE FROM login_challenges WHERE id = ?').bind(key).run().catch(() => {});
  if (!row || Number(row.expires) < Date.now()) return false;
  return same(await sha256(key + ':' + given), String(row.answer || ''));
}

/* Entretien de la base : sessions expirées, codes périmés, compteurs de
   limitation et invitations dépassées sont effacés au fil des requêtes. Un
   Worker n'a pas de tâche de fond garantie : la purge profite donc d'une
   requête, au plus une fois par jour (une seule ligne app_config la date). */
let purgeMark = 0;
async function purgeExpired(env) {
  const now = Date.now();
  if (now - purgeMark < 3600000) return;
  purgeMark = now;
  try {
    const last = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'purgeAt'").first();
    if (last && now - Number(last.value) < 86400000) return;
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now),
      env.DB.prepare('DELETE FROM resets WHERE expires < ?').bind(now),
      env.DB.prepare('DELETE FROM reset_codes WHERE expires < ?').bind(now),
      env.DB.prepare('DELETE FROM phone_codes WHERE expires < ?').bind(now),
      env.DB.prepare('DELETE FROM throttle WHERE reset < ?').bind(now),
      env.DB.prepare('DELETE FROM invites WHERE expires < ?').bind(now),
      /* Copies de factures que plus personne n'ouvre : même règle que lors de
         la publication, pour qu'un compte inactif ne les garde pas à vie. */
      env.DB.prepare('DELETE FROM public_docs WHERE updated < ?').bind(now - 400 * 86400000),
      /* Verrous de connexion expirés ou abandonnés depuis plus de sept jours :
         ils ne servent plus et encombreraient la table. */
      env.DB.prepare('DELETE FROM login_locks WHERE until < ? OR last < ?').bind(now, now - 7 * 86400000),
      /* Blocages d'adresses et défis de connexion périmés. */
      env.DB.prepare('DELETE FROM ip_bans WHERE until < ?').bind(now),
      env.DB.prepare('DELETE FROM login_challenges WHERE expires < ?').bind(now),
    ]);
    /* Boutiques supprimées depuis plus de trente jours : l'entretien les efface
       pour de bon, sans geste de l'administration. Une boutique récente reste
       rétablissable. Le journal garde la trace du nettoyage. */
    /* Les compteurs de la santé lisent les sessions et les boutiques : le lot
       ci-dessus les change, donc le cache tombe même quand aucune boutique
       n'est effacée. Il restait sinon périmé jusqu'à la minute suivante. */
    dropHealthCache();
    const gone = await purgeDeletedShops(env, now - DELETED_KEEP_DAYS * 86400000);
    if (gone && gone.purged) {
      await adminLog(env, 'entretien', 'purge-deleted', null,
        `${gone.purged} boutique(s) purgée(s) (>${DELETED_KEEP_DAYS} j)`);
    }
    /* Une boutique que la base refuse de purger ne doit pas disparaître en
       silence : elle reste à retenter, et le journal le dit. */
    if (gone && gone.failed.length) {
      await adminLog(env, 'entretien', 'purge-failed', null,
        `${gone.failed.length} non purgée(s) : ${logNames(gone.failed)}`);
    }
    /* La date d'entretien n'est écrite qu'après le travail, et seulement si
       les boutiques ont pu être lues : une lecture en panne est retentée à la
       requête suivante, pas repoussée de vingt-quatre heures. */
    if (gone) {
      await env.DB.prepare("INSERT INTO app_config (key, value) VALUES ('purgeAt', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(String(now)).run();
    }
  } catch (e) {
    /* Un entretien raté ne doit jamais faire échouer la requête du commerçant. */
    console.warn('purge', e && e.message);
  }
}

/* Délai pendant lequel une boutique supprimée reste rétablissable. Passé ce
   délai, l'entretien quotidien l'efface pour de bon. */
const DELETED_KEEP_DAYS = 30;
/* Suppression définitive d'une boutique supprimée avant `cutoff` : tout ce qui
   lui appartient (état, versions, copies de factures, paiements, sessions,
   codes d'accès, journal de sécurité, codes Premium qui lui étaient réservés,
   invitations) part avec elle, en un seul lot transactionnel par boutique.
   Un lot en échec ne laisse donc rien à moitié effacé. Le journal
   d'administration reste : il appartient au serveur et ne dit ni mot de passe
   ni code. */
async function purgeDeletedShops(env, cutoff) {
  const shops = [];
  try {
    /* Le nom vient de l'état, encore présent à ce moment : la ligne
       « purge-failed » nomme la boutique qui résiste, pas un identifiant. */
    const q = await env.DB.prepare('SELECT u.id, s.json FROM users u LEFT JOIN state s ON s.user_id = u.id WHERE COALESCE(u.deleted, 0) = 1 AND COALESCE(u.deleted_at, 0) < ?').bind(cutoff).all();
    for (const r of q.results || []) {
      const id = String(r.id || '');
      if (!id) continue;
      let name = '';
      try { const s = JSON.parse(String(r.json || '{}')); if (s && s.shop) name = String(s.shop).slice(0, 60); } catch {}
      shops.push({ id, name: name || id });
    }
  } catch { return null; }
  let purged = 0;
  /* Noms des boutiques que la base a refusées : le journal et la page les
     nomment, pour qu'on sache laquelle résiste. */
  const failed = [];
  for (const shop of shops) {
    const id = shop.id;
    try {
      /* Chaque effacement est gardé par « encore supprimée » : un
         rétablissement concurrent fait échouer la garde, et la boutique
         garde toutes ses données. Le lot est atomique : la garde et
         l'effacement ne se séparent pas. */
      const kept = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND COALESCE(deleted, 0) = 1)';
      const owned = (table, column) => env.DB.prepare(`DELETE FROM ${table} WHERE ${column} = ? AND ${kept}`).bind(id, id);
      await env.DB.batch([
        owned('state', 'user_id'),
        owned('state_history', 'user_id'),
        owned('public_docs', 'user_id'),
        owned('payments', 'user_id'),
        owned('sessions', 'user_id'),
        owned('resets', 'user_id'),
        owned('reset_codes', 'user_id'),
        owned('phone_codes', 'user_id'),
        owned('mail_log', 'user_id'),
        owned('security_log', 'user_id'),
        /* Codes Premium : réservés à la boutique ou utilisés par elle. */
        env.DB.prepare(`DELETE FROM premium_codes WHERE (for_user = ? OR used_by = ?) AND ${kept}`).bind(id, id, id),
        owned('invites', 'owner_id'),
        /* Le compte part en dernier, avec la même garde. */
        env.DB.prepare('DELETE FROM users WHERE id = ? AND COALESCE(deleted, 0) = 1').bind(id),
      ]);
      purged += 1;
    } catch {
      /* La boutique reste : elle sera retentée, et le journal la nomme au
         lieu de la laisser disparaître. */
      failed.push(shop.name);
    }
  }
  return { purged, failed };
}

/* Détail du journal : trois noms, puis « et N autre(s) ». Une ligne de
   journal ne porte pas des dizaines de noms tronqués au milieu d'un mot. */
function logNames(names, keep = 3) {
  const list = (names || []).map((x) => String(x || '')).filter(Boolean);
  if (!list.length) return '';
  const head = list.slice(0, keep).join(' · ');
  return list.length > keep ? `${head} · et ${list.length - keep} autre(s)` : head;
}

async function readBody(request) {
  /* Refuser avant de lire : un corps annoncé trop gros ne doit pas être
     chargé en mémoire pour être rejeté ensuite. */
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY) throw new Error('trop volumineux');
  const text = await request.text();
  if (text.length > MAX_BODY) throw new Error('trop volumineux');
  return text ? JSON.parse(text) : {};
}

/* Dix versions suffisent pour rattraper une erreur sans faire grossir la base. */
const HISTORY_KEEP = 10;
async function rememberState(env, userId, rev, json, updated) {
  await env.DB.prepare('INSERT INTO state_history (user_id, rev, json, updated, saved) VALUES (?, ?, ?, ?, ?)')
    .bind(userId, rev, json, updated, Date.now())
    .run();
  await env.DB.prepare(
    'DELETE FROM state_history WHERE user_id = ? AND id NOT IN (SELECT id FROM state_history WHERE user_id = ? ORDER BY id DESC LIMIT ?)',
  ).bind(userId, userId, HISTORY_KEEP).run();
}

/* Les données d'un vendeur sont celles de son patron. */
const dataOwner = (user) => user.ownerId || user.id;

/* Droits d'un vendeur, choisis par le patron. Par défaut tout est permis :
   retirer un droit est une décision explicite du patron. */
const FULL_PERMS = { del: true, price: true };
/* Le journal est borné côté client ; le serveur applique le même plafond
   lorsqu'il remet les lignes des autres après une sauvegarde de vendeur. */
const LOG_MAX = 300;
function parsePerms(raw) {
  if (!raw) return { ...FULL_PERMS };
  if (typeof raw === 'object') return { del: raw.del !== false, price: raw.price !== false };
  try {
    const p = JSON.parse(raw);
    return { del: p.del !== false, price: p.price !== false };
  } catch { return { ...FULL_PERMS }; }
}

/* Réponse de « mot de passe oublié » : identique que le compte existe ou non,
   et sans dire quels canaux il possède. Sinon la page devient un annuaire des
   adresses et des numéros inscrits. */
const forgotReply = (byMail, mailOn, smsOn) => (byMail
  ? { ok: true, mail: !!mailOn, support: !mailOn }
  : { ok: true, mail: false, sms: !!smsOn, support: !smsOn });

/* Ce qu'un vendeur à droits limités ne peut pas faire : supprimer un élément
   déjà enregistré (article, document, client, fournisseur, sa propre vente)
   ou changer un prix. Vérifié sur le serveur : griser un champ dans le
   navigateur n'empêche pas une requête fabriquée à la main. */
const PERM_LISTS = ['products', 'docs', 'parties', 'suppliers', 'debts', 'expenses', 'withdrawals'];
function permViolation(stored, mine, perms, viewerId = '') {
  if (!stored || !mine || typeof stored !== 'object' || typeof mine !== 'object') return null;
  if (!perms) return null;
  const ids = (list) => new Set((Array.isArray(list) ? list : []).filter((x) => x && x.id).map((x) => String(x.id)));
  if (!perms.del) {
    for (const key of PERM_LISTS) {
      const sent = ids(mine[key]);
      for (const item of (Array.isArray(stored[key]) ? stored[key] : [])) {
        if (item && item.id && !sent.has(String(item.id))) return 'del';
      }
    }
    /* Ses propres ventes : celles des autres sont remises par restoreMasked,
       donc seules celles du vendeur peuvent manquer volontairement. */
    const sentSales = ids(mine.sales);
    for (const sale of (Array.isArray(stored.sales) ? stored.sales : [])) {
      if (sale && sale.id && String(sale.byId || '') === String(viewerId) && !sentSales.has(String(sale.id))) return 'del';
    }
  }
  if (!perms.price) {
    const old = new Map((Array.isArray(stored.products) ? stored.products : []).filter((p) => p && p.id).map((p) => [String(p.id), p]));
    for (const p of (Array.isArray(mine.products) ? mine.products : [])) {
      if (!p || !p.id) continue;
      const before = old.get(String(p.id));
      if (before && Math.max(0, Number(p.sell) || 0) !== Math.max(0, Number(before.sell) || 0)) return 'price';
    }
    const oldDocs = new Map((Array.isArray(stored.docs) ? stored.docs : []).filter((d) => d && d.id).map((d) => [String(d.id), d]));
    for (const d of (Array.isArray(mine.docs) ? mine.docs : [])) {
      if (!d || !d.id) continue;
      const before = oldDocs.get(String(d.id));
      if (before && Math.round(Number(d.total) || 0) !== Math.round(Number(before.total) || 0)) return 'price';
    }
  }
  return null;
}

/* Réglages de l'alerte hors horaires : le patron les garde. Un vendeur peut
   envoyer son état, mais ces trois valeurs sont remises à celles du patron
   avant écriture, sinon il suffirait de décocher l'alerte pour la taire. */
function keepOwnerSettings(storedText, incomingText) {
  let stored;
  let incoming;
  try { stored = JSON.parse(storedText || '{}'); incoming = JSON.parse(incomingText || '{}'); } catch { return incomingText; }
  if (!stored || !incoming || typeof incoming !== 'object') return incomingText;
  const a = (stored && stored.settings) || {};
  incoming.settings = Object.assign({}, incoming.settings || {});
  for (const k of ['hoursAlert', 'openFrom', 'openTo']) {
    if (k in a) incoming.settings[k] = a[k];
    else delete incoming.settings[k];
  }
  return JSON.stringify(incoming);
}

/* Identité renvoyée au client : le rôle et les droits doivent être connus dès
   la connexion, sinon un vendeur est traité comme patron jusqu'au rechargement. */
function publicUser(u) {
  return {
    id: u.id,
    email: u.email || null,
    phone: u.phone || null,
    name: u.name || null,
    phoneVerified: !!Number(u.phoneVerified !== undefined ? u.phoneVerified : u.phone_verified),
    totp: !!Number(u.totp !== undefined ? u.totp : u.totp_on),
    guarded: !!Number(u.guarded !== undefined ? u.guarded : u.guarded_on),
    ownerId: u.ownerId || u.owner_id || null,
    role: u.role || 'owner',
    perms: parsePerms(u.perms),
    premiumUntil: Number(u.premiumUntil || u.premium_until) || 0,
  };
}

/* Premium : un mois s'ajoute à la date de fin si elle est encore à venir. */
const PREMIUM_MONTH_MS = 30 * 86400000;
function extendPremium(current, months) {
  const base = Math.max(Date.now(), Number(current) || 0);
  return months > 0 ? base + months * PREMIUM_MONTH_MS : 0;
}
const isPremiumUntil = (until) => Number(until) > Date.now();
/* Gratuit : un seul vendeur. Premium : autant que la boutique en veut. */
const canAddStaff = (count, premium) => !!premium || Number(count) < 1;
/* Code d'activation : huit signes sans I, O, 0 ni 1, dictés sans erreur au
   téléphone. Il vaut pour un nombre de mois, une seule fois. */
const newPremiumCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
};
async function createPremiumCode(env, months, expires, forUser) {
  for (let i = 0; i < 8; i += 1) {
    const code = newPremiumCode();
    try {
      await env.DB.prepare('INSERT INTO premium_codes (code, months, created, used, used_by, expires, for_user) VALUES (?, ?, ?, 0, NULL, ?, ?)')
        .bind(code, months, Date.now(), Number(expires) || null, forUser || null).run();
      return code;
    } catch { /* collision improbable : on retente */ }
  }
  return '';
}
/* Un code sans date de fin reste valable : c'est le cas des codes créés
   avant l'ajout des dates. */
const codeExpired = (expires, now) => !!Number(expires) && Number(expires) <= (Number(now) || Date.now());

/* Ce qu'un vendeur ne doit jamais recevoir : prix d'achat, marges, dépenses
   et montants fournisseurs. On les vide à la lecture et on les rétablit
   depuis l'état du patron à l'écriture, pour qu'une sauvegarde du vendeur ne
   les efface pas. */
const SECRET_FIELDS = {
  products: ['buy'],
  sales: ['cost'],
  docs: ['cost'],
  expenses: ['amount'],
  withdrawals: ['amount'],
  debts: ['amount', 'paid', 'pays'],
};

/* Comparaison des noms saisis à l'encaissement : espaces et casse ignorés.
   Une vente antérieure sans identifiant reste celle du vendeur qui porte ce
   nom, sans quoi il perdrait tout son historique d'avant les comptes. */
const normName = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');

function maskState(text, viewerId = '', viewerNames = []) {
  let db;
  try { db = JSON.parse(text || '{}'); } catch { return text; }
  if (!db || typeof db !== 'object') return text;
  for (const [key, fields] of Object.entries(SECRET_FIELDS)) {
    const list = db[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      for (const field of fields) if (field in item) item[field] = null;
    }
  }
  /* Un vendeur ne reçoit que son propre travail : ses ventes (noms de clients
     et montants compris) et ses lignes de journal. Celles du patron et des
     autres vendeurs ne quittent pas le serveur. Une vente antérieure, sans
     identifiant, reste au patron : il peut la rattacher à un vendeur. */
  const me = String(viewerId || '');
  const myNames = new Set((Array.isArray(viewerNames) ? viewerNames : []).map(normName).filter(Boolean));
  if (Array.isArray(db.sales)) {
    db.sales = db.sales.filter((s) => s && typeof s === 'object'
      && (String(s.byId || '') === me || (!s.byId && myNames.has(normName(s.by)))));
  }
  if (Array.isArray(db.log)) {
    db.log = db.log.filter((e) => e && typeof e === 'object' && String(e.byId || '') === me);
  }
  return JSON.stringify(db);
}

function restoreMasked(storedText, incomingText) {
  let stored;
  let incoming;
  try { stored = JSON.parse(storedText || '{}'); incoming = JSON.parse(incomingText || '{}'); } catch { return incomingText; }
  if (!stored || !incoming || typeof incoming !== 'object') return incomingText;
  const buyOf = new Map();
  if (Array.isArray(stored.products)) {
    for (const p of stored.products) if (p && p.id) buyOf.set(String(p.id), Math.max(0, Number(p.buy) || 0));
  }
  for (const [key, fields] of Object.entries(SECRET_FIELDS)) {
    const mine = incoming[key];
    if (!Array.isArray(mine)) continue;
    const theirs = Array.isArray(stored[key]) ? stored[key] : [];
    const byId = new Map(theirs.filter((x) => x && x.id).map((x) => [String(x.id), x]));
    for (let i = mine.length - 1; i >= 0; i--) {
      const item = mine[i];
      if (!item || typeof item !== 'object') continue;
      const source = item.id ? byId.get(String(item.id)) : null;
      if (source) {
        for (const field of fields) if (field in source) item[field] = source[field];
        continue;
      }
      /* Élément créé par le vendeur : le coût d'une vente se recalcule avec le
         prix d'achat du patron. Une dépense, un prélèvement ou un achat sans
         montant ne peut pas venir de son écran : on ne l'enregistre pas. */
      if (key === 'sales') {
        const pid = String(item.pid || '');
        if (pid && buyOf.has(pid)) {
          item.cost = (Number(item.qty) || 0) * buyOf.get(pid);
          item.costKnown = true;
        } else {
          item.cost = 0;
        }
        continue;
      }
      if (key === 'expenses' || key === 'withdrawals' || key === 'debts') mine.splice(i, 1);
    }
  }
  /* Ventes : le vendeur n'en reçoit que les siennes, on remet donc celles des
     autres avant écriture — sinon sa sauvegarde effacerait les ventes du
     patron. Elles sont ajoutées après le calcul des coûts : un coût déjà
     enregistré n'est pas recalculé. */
  if (Array.isArray(incoming.sales)) {
    const seen = new Set(incoming.sales.filter((s) => s && s.id).map((s) => String(s.id)));
    for (const s of (Array.isArray(stored.sales) ? stored.sales : [])) {
      if (s && s.id && !seen.has(String(s.id))) incoming.sales.push(s);
    }
  }
  /* Journal : le montant d'une entrée déjà connue vient du patron ; une entrée
     créée par le vendeur garde le montant de son action (il le connaît déjà).
     Le vendeur ne reçoit que ses propres lignes : celles des autres sont
     remises ici, sinon sa sauvegarde effacerait l'historique du patron. */
  if (Array.isArray(incoming.log)) {
    const storedArr = Array.isArray(stored.log) ? stored.log : [];
    const storedLog = new Map(storedArr.filter((x) => x && x.id).map((x) => [String(x.id), x]));
    for (const e of incoming.log) {
      if (!e || typeof e !== 'object') continue;
      const source = e.id ? storedLog.get(String(e.id)) : null;
      if (source && 'amount' in source) e.amount = source.amount;
      else e.amount = Math.max(0, Math.round(Number(e.amount) || 0));
    }
    const seen = new Set(incoming.log.filter((x) => x && x.id).map((x) => String(x.id)));
    for (const e of storedArr) if (e && e.id && !seen.has(String(e.id))) incoming.log.push(e);
    incoming.log = incoming.log
      .filter((e) => e && typeof e === 'object')
      .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
    if (incoming.log.length > LOG_MAX) incoming.log = incoming.log.slice(-LOG_MAX);
  }
  return JSON.stringify(incoming);
}

/* ---------------- administration ----------------
   La page /admin n'est pas protégée par un mot de passe séparé : elle exige un
   compte normal dont l'e-mail (ou le numéro) figure dans le secret
   ADMIN_EMAILS. Sans ce secret, personne n'entre : pas de compte par défaut. */
function adminList(env) {
  return String(env.ADMIN_EMAILS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}
function isAdmin(user, list) {
  if (!user || !Array.isArray(list) || !list.length) return false;
  const email = String(user.email || '').trim().toLowerCase();
  const digits = digitsOf(user.phone || '');
  return list.some((v) => (v.includes('@') ? v === email : digits.length > 0 && digitsOf(v) === digits));
}
/* Connexion d'administration : un e-mail de la liste et le code commun
   donnent un cookie signé, sans exiger un compte dans l'application. Le code
   n'est jamais envoyé au navigateur ; le cookie ne contient que l'e-mail et sa
   date d'expiration, signés avec le code. */
const ADMIN_COOKIE = 'ac_admin';
/* Huit heures : une journée de travail, pas une semaine. Un poste laissé
   ouvert le soir ne reste pas administrateur jusqu'au lendemain soir. */
const ADMIN_SESSION_MS = 8 * 3600000;
/* Chaque personne du support peut avoir son propre code : le secret
   ADMIN_CODES accepte « email:code,email:code ». Sans lui, le code commun
   ADMIN_CODE continue de fonctionner, donc rien ne casse. */
function adminCodes(env) {
  const map = new Map();
  for (const part of String(env.ADMIN_CODES || '').split(',')) {
    const at = part.indexOf(':');
    if (at < 1) continue;
    const mail = part.slice(0, at).trim().toLowerCase();
    const code = part.slice(at + 1).trim();
    if (mail && code) map.set(mail, code);
  }
  return map;
}
const adminSigningKey = (env) => String(env.ADMIN_CODE || [...adminCodes(env).values()][0] || '');
const codeForAdmin = (env, email) => adminCodes(env).get(String(email || '').trim().toLowerCase()) || String(env.ADMIN_CODE || '');
/* Le code commun peut être remplacé depuis Santé sans toucher aux secrets :
   seule son empreinte est gardée en base. Le secret ADMIN_CODE reste la
   valeur de départ, et un code personnel d'ADMIN_CODES passe toujours avant.
   Le retour au code des secrets efface la ligne (bouton dans Santé). */
async function adminCodeHash(env) {
  try {
    const row = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'adminCodeHash'").first();
    return row ? String(row.value || '') : '';
  } catch { return ''; }
}
/* Vingt caractères, sans 0/o/1/l : un code se lit au téléphone et se tape
   sans hésiter. */
function newAdminCode() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}

/* Clés de limitation à effacer pour débloquer un compte. Le « %: » devant
   l'identifiant est indispensable : sans lui, débloquer a@x.com effacerait
   aussi le verrou de aa@x.com. */
function unlockPatterns(email, phone) {
  const patterns = [];
  const mail = String(email || '').trim().toLowerCase();
  const digits = digitsOf(phone || '');
  if (mail) patterns.push('%:' + mail);
  if (digits.length >= 8) patterns.push('%:' + digits);
  return patterns;
}
const adminEmailOk = (email, list) => Array.isArray(list) && list.includes(String(email || '').trim().toLowerCase());

async function adminToken(env, email, expires) {
  const key = adminSigningKey(env);
  if (!key) return '';
  const payload = `${String(email).trim().toLowerCase()}|${Number(expires) || 0}`;
  const sig = (await sha256(payload + '|' + key)).slice(0, 32);
  /* Ni « | » ni « @ » ne sont interdits dans un cookie : la valeur reste
     lisible et se vérifie telle quelle. */
  return payload + '.' + sig;
}

/* Vérification silencieuse : cookie absent, mal signé, expiré ou e-mail retiré
   de la liste donnent tous « pas administrateur », jamais une erreur utile à
   un curieux. */
async function adminFromToken(env, raw) {
  const key = adminSigningKey(env);
  if (!key || !raw) return null;
  const at = raw.lastIndexOf('.');
  if (at < 1) return null;
  const payload = raw.slice(0, at);
  const sig = raw.slice(at + 1);
  const expected = (await sha256(payload + '|' + key)).slice(0, 32);
  if (!same(sig, expected)) return null;
  const parts = payload.split('|');
  if (parts.length !== 2) return null;
  const email = parts[0].trim().toLowerCase();
  const expires = Number(parts[1]) || 0;
  if (!(expires > Date.now())) return null;
  if (!adminEmailOk(email, adminList(env))) return null;
  return { email, expires };
}
const adminSession = (request, env) => adminFromToken(env, cookieOf(request, ADMIN_COOKIE));
/* Réglages communs à toute l'application : publicité, emplacements et numéro
   WhatsApp du support (activation Premium et aide). */
const EMPTY_CONFIG = { ads: false, adsClient: '', adsTop: '', adsBottom: '', adsMonetagTag: '', supportWa: '', supportMail: '', officialUrl: '', payWave: '', payOm: '', priceMonth: 0 };
async function readConfig(env) {
  const rows = await env.DB.prepare('SELECT key, value FROM app_config').all();
  const map = {};
  for (const r of rows.results || []) map[r.key] = r.value;
  return {
    ads: map.ads === '1',
    adsClient: map.adsClient || '',
    adsTop: map.adsTop || '',
    adsBottom: map.adsBottom || '',
    /* Monetag : le tag exact copié du tableau de bord, une balise <script>
       avec une source https. Chargé seulement après consentement, jamais pour
       un compte Premium. */
    adsMonetagTag: map.adsMonetagTag || '',
    supportWa: map.supportWa || '',
    /* Adresse de repli quand WhatsApp n'est pas renseigné : le commerçant
       garde un moyen d'écrire à l'équipe. */
    supportMail: map.supportMail || '',
    officialUrl: map.officialUrl || '',
    /* Encaissement du Premium : numéros Wave et Orange Money de l'équipe et
       prix d'un mois, en FCFA. Vides : seul le code ou WhatsApp reste. */
    payWave: map.payWave || '',
    payOm: map.payOm || '',
    priceMonth: Math.max(0, Math.round(Number(map.priceMonth) || 0)),
    /* Seuil du second accord : 0 = un seul administrateur suffit. */
    paySeuil: Math.max(0, Math.round(Number(map.paySeuil) || 0)),
  };
}
async function saveConfig(env, cfg) {
  const pairs = [['ads', cfg.ads ? '1' : '0'], ['adsClient', cfg.adsClient], ['adsTop', cfg.adsTop], ['adsBottom', cfg.adsBottom], ['adsMonetagTag', cfg.adsMonetagTag || ''], ['supportWa', cfg.supportWa || ''], ['supportMail', cfg.supportMail || ''], ['officialUrl', cfg.officialUrl || ''], ['payWave', cfg.payWave || ''], ['payOm', cfg.payOm || ''], ['priceMonth', String(Math.max(0, Math.round(Number(cfg.priceMonth) || 0)))], ['paySeuil', String(Math.max(0, Math.round(Number(cfg.paySeuil) || 0)))]];
  await env.DB.batch(pairs.map(([k, v]) => env.DB.prepare(
    'INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).bind(k, v)));
}
const ADMIN_REF = /^ca-pub-\d{10,20}$/;
const ADMIN_SLOT = /^\d{6,20}$/;
/* Numéro du support : 8 à 15 chiffres, indicatif compris. Un numéro local
   (07 00…) est accepté tel quel, wa.me s'en accommode. */
const validSupportWa = (v) => /^\d{8,15}$/.test(digitsOf(v));

/* 20 inscriptions par heure et par adresse IP : un patron et ses vendeurs
   partagent souvent le même Wi-Fi, et 10 les bloquait au milieu d'une mise en
   route. Renvoie vrai quand l'adresse doit attendre. */
const SIGNUP_LIMIT = 20;
const SIGNUP_WINDOW_MS = 60 * 60000;
async function signupGuard(env, ip) {
  const key = 'signup:' + (ip || 'local');
  if (await blocked(env, key, SIGNUP_LIMIT)) return true;
  await tooMany(env, key, SIGNUP_LIMIT, SIGNUP_WINDOW_MS);
  return false;
}

async function api(request, env, url, ctx) {
  const path = url.pathname.replace(/\/+$/, '');

  if (path === '/api/me' && request.method === 'GET') {
    const user = await currentUser(request, env);
    return json({ user });
  }

  /* Réglages communs, lus par tous les appareils, même avant connexion :
     seulement la publicité, aucun secret. */
  if (path === '/api/config' && request.method === 'GET') {
    try {
      const cfg = await readConfig(env);
      /* Le rappel J-7 part en tâche de fond : la réponse ne l'attend pas. */
      const job = maybePremiumReminder(env, await officialBase(env, url)).catch(() => {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
      /* Les numéros d'encaissement ne sortent que par /api/premium/offer : la
         configuration publique reste sans coordonnées de paiement. */
      const { payWave, payOm, priceMonth, ...pub } = cfg;
      /* L'application a besoin de savoir si le SMS ou l'e-mail est branché
         pour ne pas proposer un bouton d'envoi qui échouerait. */
      return json(Object.assign({}, pub, { sms: smsReady(env), mail: !!env.RESEND_API_KEY }));
    } catch { return json(EMPTY_CONFIG); }
  }

  /* Tarif et moyens de paiement du Premium : publics, ce ne sont pas des
     secrets — le commerçant doit les voir avant même de se connecter. */
  if (path === '/api/premium/offer' && request.method === 'GET') {
    const cfg = await readConfig(env);
    return json({
      priceMonth: cfg.priceMonth,
      payWave: cfg.payWave,
      payOm: cfg.payOm,
      supportWa: cfg.supportWa,
      card: !!env.STRIPE_SECRET_KEY,
    });
  }

  /* Rapprochement automatique : Wave, Orange Money ou un agrégateur appellent
     ici après un transfert. La signature partage PAY_HOOK_SECRET, le montant
     doit couvrir la demande, et une référence ne s'ouvre qu'une fois. */
  if (path === '/api/payments/hook' && request.method === 'POST') {
    const secret = String(env.PAY_HOOK_SECRET || '');
    if (!secret) return json({ error: 'notconfigured' }, 503);
    const raw = await request.text();
    const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const expected = hex(await crypto.subtle.sign('HMAC', key, enc.encode(raw)));
    if (!same(String(request.headers.get('x-pay-signature') || ''), expected)) return json({ error: 'signature' }, 401);
    let body = {};
    try { body = JSON.parse(raw); } catch { return json({ error: 'body' }, 400); }
    const ref = String(body.ref || '').trim().toUpperCase();
    const amount = Math.round(Number(body.amount) || 0);
    const provider = String(body.provider || 'wave').slice(0, 20);
    const pay = await env.DB.prepare('SELECT * FROM payments WHERE ref = ? ORDER BY created DESC LIMIT 1').bind(ref).first();
    if (!pay) return json({ error: 'ref' }, 404);
    if (pay.status === 'paid') return json({ ok: true, duplicate: true });
    if (pay.status !== 'pending') return json({ error: 'closed' }, 409);
    if (amount < Number(pay.amount)) return json({ error: 'amount' }, 400);
    const claim = await env.DB.prepare("UPDATE payments SET status = 'paid', paid_at = ?, actor = ?, note = ? WHERE id = ? AND status = 'pending'")
      .bind(Date.now(), provider, 'rapprochement automatique', pay.id).run();
    if (!claim.meta || !claim.meta.changes) return json({ ok: true, duplicate: true });
    const months = Math.max(1, Math.min(12, Number(pay.months) || 1));
    await env.DB.prepare('UPDATE users SET premium_until = MAX(?, COALESCE(premium_until, 0)) + ?, premium_reminded = 0 WHERE id = ?')
      .bind(Date.now(), months * PREMIUM_MONTH_MS, pay.user_id).run();
    const fresh = await env.DB.prepare('SELECT premium_until, email, phone FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(pay.user_id).first();
    const until = Number(fresh && fresh.premium_until) || 0;
    const mailed = await sendReceiptMail(env, fresh && fresh.email, { shop: '', months, amount: Number(pay.amount) || 0, ref, until });
    await adminLog(env, provider, 'payment', (fresh && (fresh.email || fresh.phone)) || pay.user_id, `${months} mois · ${pay.amount} FCFA · ${ref} · automatique`);
    return json({ ok: true, months, premiumUntil: until, mail: mailed });
  }

  /* Stripe appelle ici sans cookie ni origine : sa signature fait foi. La
     réponse est toujours 200 quand l'événement est authentique, même s'il ne
     concerne pas nos comptes, sinon Stripe réessaie sans fin. */
  if (path === '/api/stripe/webhook' && request.method === 'POST') {
    const raw = await request.text();
    const ev = await stripeEvent(env, raw, request.headers.get('stripe-signature'));
    if (!ev) return json({ error: 'signature' }, 400);
    if (ev.type === 'checkout.session.completed') {
      const obj = ev.data && ev.data.object ? ev.data.object : {};
      const userId = String((obj.metadata && obj.metadata.user_id) || obj.client_reference_id || '');
      const months = Math.max(1, Math.min(12, Math.round(Number(obj.metadata && obj.metadata.months) || 0)));
      const eventId = 'ev-' + String(ev.id || '');
      /* Une session « terminée » peut être impayée (moyens asynchrones) : seul
         un paiement réellement encaissé en francs ouvre un mois. */
      const settled = String(obj.payment_status || '') === 'paid' && String(obj.currency || '').toLowerCase() === 'xof';
      if (userId && months && ev.id && settled) {
        /* Stripe peut renvoyer le même événement : l'identifiant rend l'ajout
           idempotent, un mois n'est jamais offert deux fois. */
        const seen = await env.DB.prepare('SELECT id FROM payments WHERE id = ?').bind(eventId).first();
        if (!seen) {
          const row = await env.DB.prepare('SELECT email FROM users WHERE id = ? AND owner_id IS NULL AND COALESCE(deleted, 0) = 0').bind(userId).first();
          if (row) {
            await env.DB.batch([
              /* MAX(...) en SQL : deux webhooks simultanés ne s'écrasent pas. */
              env.DB.prepare('UPDATE users SET premium_until = MAX(?, COALESCE(premium_until, 0)) + ?, premium_reminded = 0 WHERE id = ?')
                .bind(Date.now(), months * PREMIUM_MONTH_MS, userId),
              env.DB.prepare("INSERT INTO payments (id, ref, user_id, months, amount, method, status, created, paid_at, actor, note) VALUES (?, ?, ?, ?, ?, 'card', 'paid', ?, ?, 'Stripe', ?)")
                .bind(eventId, String(obj.id || ''), userId, months, Math.round(Number(obj.amount_total) || 0), Date.now(), Date.now(), 'carte'),
            ]);
            const paidRow = await env.DB.prepare('SELECT premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(userId).first();
            await sendReceiptMail(env, row.email, { shop: '', months, amount: Math.round(Number(obj.amount_total) || 0), ref: String(obj.id || eventId), until: Number(paidRow && paidRow.premium_until) || 0 });
            await adminLog(env, 'Stripe', 'payment', row.email || userId, `${months} mois par carte · ${Math.round(Number(obj.amount_total) || 0)} FCFA`);
          }
        }
      }
    }
    return json({ received: true });
  }

  if (path === '/api/signup' && request.method === 'POST') {
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    if (await ipBanned(env, ip)) return json({ error: 'banned' }, 403);
    if (await signupGuard(env, ip)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    const email = String(body.email || '').trim().toLowerCase();
    const phone = String(body.phone || '').trim();
    const password = String(body.password || '');
    // Un compte peut être créé avec un e-mail, un numéro, ou les deux.
    if (!email && !phone) return json({ error: 'identifier' }, 400);
    if (email && !validEmail(email)) return json({ error: 'email' }, 400);
    if (phone && !validPhone(phone)) return json({ error: 'phone' }, 400);
    if (!validPass(password)) return json({ error: 'password' }, 400);
    if (email) {
      const exists = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND COALESCE(deleted, 0) = 0').bind(email).first();
      if (exists) return json({ error: 'exists' }, 409);
    }
    const phoneDigits = phone ? digitsOf(phone) : null;
    if (phoneDigits) {
      const samePhone = await env.DB.prepare('SELECT id FROM users WHERE phone_digits = ? AND COALESCE(deleted, 0) = 0').bind(phoneDigits).first();
      if (samePhone) return json({ error: 'phone_taken' }, 409);
    }
    const id = crypto.randomUUID();
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const pass = await pbkdf2(password, salt);
    const src = cleanSrc(body.src);
    /* Un lien de parrainage porte le code du parrain : la récompense attend la
       première vraie vente du filleul, pas la simple inscription. */
    let refBy = null;
    if (src.startsWith('p-')) {
      const inviter = await env.DB.prepare('SELECT id FROM users WHERE ref_code = ? AND COALESCE(deleted, 0) = 0').bind(src.slice(2).toUpperCase()).first();
      if (inviter) refBy = inviter.id;
    }
    await env.DB.prepare('INSERT INTO users (id, email, phone, phone_digits, pass, salt, created, src, ref_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(id, email || null, phone || null, phoneDigits, pass, salt, Date.now(), src || null, refBy).run();
    /* Compteur par canal : aucun nom, aucun compte, juste combien d'installations. */
    if (src) {
      const day = new Date().toISOString().slice(0, 10);
      await env.DB.prepare('INSERT INTO installs (src, day, hits) VALUES (?, ?, 1) ON CONFLICT(src, day) DO UPDATE SET hits = hits + 1').bind(src, day).run();
      /* Le compteur ne raconte que six mois : au-delà, il ne dit plus rien. */
      await env.DB.prepare('DELETE FROM installs WHERE day < ?').bind(new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10)).run();
    }
    /* Numéro à vérifier : le code part tout de suite si le SMS est branché.
       L'inscription n'attend pas la réponse : sans réseau SMS, elle réussit
       quand même et la vérification reste proposée dans les réglages. */
    let verify = false;
    if (phoneDigits && smsReady(env)) {
      try { verify = await issuePhoneCode(env, id, phone); } catch { verify = false; }
    }
    await secLog(env, id, 'signup', email ? 'e-mail' : 'téléphone');
    const cookie = await createSession(env, id, request);
    return json({ user: publicUser({ id, email: email || null, phone: phone || null, phoneVerified: 0, premiumUntil: 0 }), verify }, 200, { 'set-cookie': cookie });
  }

  /* Défi anti-robot : une addition simple, servie seulement quand l'adresse
     a déjà échoué plusieurs fois. Aucun service externe, aucun cookie. */
  if (path === '/api/login/challenge' && request.method === 'GET') {
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    if (await blocked(env, 'captcha:' + ip, 40)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'captcha:' + ip, 40, 10 * 60000);
    try {
      return json(await newChallenge(env));
    } catch { return json({ error: 'server' }, 500); }
  }

  if (path === '/api/login' && request.method === 'POST') {
    const body = await readBody(request);
    const identifier = String(body.login || body.email || '').trim();
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const ipKey = 'login-ip:' + ip;
    /* Une adresse sur liste noire est refusée avant tout calcul de mot de
       passe : inutile de faire travailler le processeur pour un refus connu. */
    if (await ipBanned(env, ip)) return json({ error: 'banned' }, 403);
    /* Deux compteurs, pas un : une boutique, un cybercafé ou un réseau mobile
       partagent une adresse IP. Une personne qui se trompe de mot de passe ne
       doit pas bloquer ses vendeurs — seul son propre identifiant se bloque. */
    const who = identifier.includes('@') ? identifier.toLowerCase() : digitsOf(identifier);
    const idKey = 'login-id:' + ip + ':' + who;
    /* Troisième compteur, par compte seul : une attaque répartie sur plusieurs
       adresses ne doit pas essayer indéfiniment le même e-mail ou numéro.
       L'admin lève ce verrou d'un clic depuis la fiche de la boutique. */
    const userKey = 'login-user:' + who;
    /* Verrou progressif : un identifiant qui échoue dix fois est fermé, même
       si l'attaquant change d'adresse réseau. Le message dit combien de
       minutes attendre, au lieu d'un « trop d'essais » sans repère. */
    const lockedUntil = await lockState(env, who);
    if (lockedUntil) {
      return json({ error: 'locked', minutes: Math.max(1, Math.ceil((lockedUntil - Date.now()) / 60000)) }, 429);
    }
    if (await blocked(env, idKey, 10) || await blocked(env, ipKey, 100) || await blocked(env, userKey, 10)) return json({ error: 'slow' }, 429);
    /* Cinq échecs depuis cette adresse : petite addition avant de réessayer.
       Un échec de défi ne touche pas au verrou du compte visé, pour qu'un
       plaisantin ne ferme pas la boutique d'un autre en se trompant exprès. */
    if (await ipFailures(env, ip) >= CAPTCHA_AFTER && !(await challengeOk(env, body.captcha, body.answer))) {
      return json({ error: 'captcha', need: true }, 401);
    }
    const password = String(body.password || '');
    let user = null;
    if (identifier.includes('@')) {
      user = await env.DB.prepare('SELECT * FROM users WHERE email = ? AND COALESCE(deleted, 0) = 0').bind(identifier.toLowerCase()).first();
    } else {
      const digits = digitsOf(identifier);
      if (digits.length >= 8) {
        user = await env.DB.prepare('SELECT * FROM users WHERE phone_digits = ? AND COALESCE(deleted, 0) = 0').bind(digits).first();
        if (!user) {
          const rows = await env.DB.prepare('SELECT * FROM users WHERE phone_digits LIKE ? AND COALESCE(deleted, 0) = 0').bind('%' + digits).all();
          const list = rows.results || [];
          if (list.length === 1) user = list[0];
        }
        if (!user) {
          const old = await env.DB.prepare('SELECT * FROM users WHERE phone_digits IS NULL AND COALESCE(deleted, 0) = 0').all();
          const match = (old.results || []).filter((u) => digitsOf(u.phone) === digits || digitsOf(u.phone).endsWith(digits));
          if (match.length === 1) user = match[0];
        }
      }
    }
    if (!user) {
      /* Même calcul que pour un compte réel : la durée de la réponse ne dit
         pas si l'identifiant existe. */
      await pbkdf2(password || 'x', DUMMY_SALT);
      await noteLoginFail(env, who);
      await tooMany(env, idKey, 10, 15 * 60000);
      await tooMany(env, ipKey, 100, 15 * 60000);
      await tooMany(env, userKey, 10, 15 * 60000);
      return json({ error: 'credentials' }, 401);
    }
    const hash = await pbkdf2(password, user.salt);
    if (!same(hash, user.pass)) {
      await secLog(env, user.id, 'login-fail', 'mot de passe');
      await noteLoginFail(env, who);
      await tooMany(env, idKey, 10, 15 * 60000);
      await tooMany(env, ipKey, 100, 15 * 60000);
      await tooMany(env, userKey, 10, 15 * 60000);
      return json({ error: 'credentials' }, 401);
    }
    /* Double authentification : le mot de passe seul n'ouvre plus la session.
       Le code à six chiffres est à usage unique ; un code de secours (huit
       signes) remplace le téléphone perdu, une seule fois lui aussi. */
    let how = 'mot de passe';
    if (Number(user.totp_on)) {
      const code = String(body.totp || body.code || '').trim();
      if (!code) return json({ error: 'totp', need: true }, 401);
      let counter = await totpMatch(user.totp_secret, code, Date.now());
      let second = counter !== null && counter > Number(user.totp_last || 0);
      if (second) how = 'mot de passe + 2FA';
      if (!second) {
        counter = null;
        second = await useUserBackupCode(env, user.id, code);
        if (second) how = 'mot de passe + code de secours';
      }
      if (!second) {
        await secLog(env, user.id, 'totp-fail', 'connexion');
        await noteLoginFail(env, who);
        await tooMany(env, idKey, 10, 15 * 60000);
        await tooMany(env, ipKey, 100, 15 * 60000);
        await tooMany(env, userKey, 10, 15 * 60000);
        return json({ error: 'totp', need: true }, 401);
      }
      if (counter !== null) await env.DB.prepare('UPDATE users SET totp_last = ? WHERE id = ?').bind(counter, user.id).run();
    }
    await clearLoginLock(env, who);
    await secLog(env, user.id, 'login', ip && ip !== 'local' ? `${how} · ${ip}` : how);
    /* Compte protégé : la nouvelle session naît déjà avec la fenêtre courte. */
    const cookie = await createSession(env, user.id, request, sessionDays(user.guarded));
    return json({ user: publicUser(user) }, 200, { 'set-cookie': cookie });
  }

  /* Demande de réinitialisation : un compte se retrouve par e-mail ou par
     téléphone, comme à la connexion. Un code à huit signes part par e-mail
     quand l'envoi est configuré. Sans e-mail sur le compte, la réponse le dit
     franchement et l'assistance remet le code par WhatsApp (onglet Boutiques). */
  if (path === '/api/forgot' && request.method === 'POST') {
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    const mailOn = !!env.RESEND_API_KEY;
    const smsOn = smsReady(env);
    const body = await readBody(request);
    const ident = String(body.ident || body.email || '').trim();
    const shape = forgotReply(ident.includes('@'), mailOn, smsOn);
    if (await blocked(env, 'forgot:' + ip, 10)) return json(shape);
    await tooMany(env, 'forgot:' + ip, 10, 60 * 60000);
    let user = null;
    if (ident.includes('@')) {
      const email = ident.toLowerCase();
      if (!validEmail(email)) return json(shape);
      user = await env.DB.prepare('SELECT id, email, phone FROM users WHERE email = ? AND COALESCE(deleted, 0) = 0').bind(email).first();
    } else {
      /* Même tolérance qu'à la connexion : le numéro complet, ou sa fin quand
         elle ne désigne qu'un seul compte. */
      const digits = digitsOf(ident);
      if (digits.length < 8) return json(shape);
      user = await env.DB.prepare('SELECT id, email, phone FROM users WHERE phone_digits = ? AND COALESCE(deleted, 0) = 0').bind(digits).first();
      if (!user) {
        const rows = await env.DB.prepare('SELECT id, email, phone FROM users WHERE phone_digits LIKE ? AND COALESCE(deleted, 0) = 0').bind('%' + digits).all();
        const found = rows.results || [];
        if (found.length === 1) user = found[0];
      }
    }
    /* La réponse ne dépend plus du compte trouvé : mêmes champs pour un
       identifiant inconnu, un compte sans e-mail ou un compte complet. */
    if (!user) return json(shape);
    /* Un compte tenu par son téléphone seulement n'a de code que si le
       fournisseur SMS est branché ; sinon l'assistance le remet à la main. */
    if (!user.email && !smsOn) return json(shape);
    const last = await env.DB.prepare('SELECT created FROM reset_codes WHERE user_id = ? ORDER BY created DESC LIMIT 1').bind(user.id).first();
    if (last && Date.now() - last.created < 5 * 60000) return json(shape);
    await env.DB.prepare('DELETE FROM reset_codes WHERE user_id = ?').bind(user.id).run();
    const code = newResetCode();
    await env.DB.prepare('INSERT INTO reset_codes (code, user_id, created, expires, used) VALUES (?, ?, ?, ?, 0)')
      .bind(await sha256('reset:' + code), user.id, Date.now(), Date.now() + 30 * 60000).run();
    /* Les deux canaux partent quand ils existent : beaucoup de boutiques ont
       un e-mail saisi à l'inscription mais ne le lisent pas. */
    const mailed = user.email ? await sendResetMail(env, user.email, code, await officialBase(env, url)) : false;
    const texted = user.phone ? await sendResetSms(env, user.phone, code) : false;
    if (user.phone && smsOn && !texted) await noteSmsFail(env, user.phone, 'code de récupération');
    /* Les échecs d'envoi se voient dans le journal du serveur, pas dans la
       réponse : un fournisseur en panne ne doit pas devenir un indice. */
    if (!mailed && !texted) console.warn('forgot: aucun envoi', { mail: !!user.email, sms: !!user.phone });
    return json(shape);
  }

  /* Nouveau mot de passe avec le code reçu. L'ancien lien à jeton reste
     accepté pour les e-mails déjà partis. */
  if (path === '/api/reset' && request.method === 'POST') {
    const body = await readBody(request);
    const password = String(body.password || '');
    if (!validPass(password)) return json({ error: 'password' }, 400);
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    if (await blocked(env, 'reset:' + ip, 20)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'reset:' + ip, 20, 60 * 60000);
    const code = normalizeResetCode(body.code);
    const token = String(body.token || '');
    const codeHash = code ? await sha256('reset:' + code) : '';
    let userId = null;
    if (code) {
      const row = await env.DB.prepare('SELECT user_id, expires, used FROM reset_codes WHERE code = ?').bind(codeHash).first();
      if (!row || row.used || row.expires < Date.now()) return json({ error: 'code' }, 400);
      userId = row.user_id;
      await env.DB.prepare('UPDATE reset_codes SET used = 1 WHERE code = ?').bind(codeHash).run();
    } else if (/^[a-f0-9]{64}$/.test(token)) {
      const tokenHash = await sha256(token);
      const row = await env.DB.prepare('SELECT user_id, expires, used FROM resets WHERE token = ?').bind(tokenHash).first();
      if (!row || row.used || row.expires < Date.now()) return json({ error: 'code' }, 400);
      userId = row.user_id;
      await env.DB.prepare('UPDATE resets SET used = 1 WHERE token = ?').bind(tokenHash).run();
    } else {
      return json({ error: 'code' }, 400);
    }
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const pass = await pbkdf2(password, salt);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET pass = ?, salt = ? WHERE id = ?').bind(pass, salt, userId),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    ]);
    await secLog(env, userId, 'reset', 'code de récupération');
    return json({ ok: true });
  }

  /* Vérifier le numéro du compte : un code à six chiffres par SMS. Le compte
     reste utilisable sans cette preuve ; elle sert surtout à la récupération. */
  if (path === '/api/phone/start' && request.method === 'POST') {
    const account = await currentUser(request, env);
    if (!account) return json({ error: 'auth' }, 401);
    if (!account.phone) return json({ error: 'phone' }, 400);
    if (!smsReady(env)) return json({ error: 'sms' }, 503);
    if (await blocked(env, 'phone:' + account.id, 5)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'phone:' + account.id, 5, 60 * 60000);
    /* Un code par minute au plus : deux appuis ne font pas deux SMS payants. */
    const last = await env.DB.prepare('SELECT created FROM phone_codes WHERE user_id = ?').bind(account.id).first();
    if (last && Date.now() - Number(last.created) < 60000) {
      return json({ ok: true, wait: Math.ceil((60000 - (Date.now() - Number(last.created))) / 1000) });
    }
    const sent = await issuePhoneCode(env, account.id, account.phone);
    if (!sent) {
      await noteSmsFail(env, account.phone, 'vérification du numéro');
      return json({ error: 'send' }, 502);
    }
    return json({ ok: true });
  }

  if (path === '/api/phone/confirm' && request.method === 'POST') {
    const account = await currentUser(request, env);
    if (!account) return json({ error: 'auth' }, 401);
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    if (await blocked(env, 'phonec:' + ip, 20)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'phonec:' + ip, 20, 60 * 60000);
    const body = await readBody(request);
    const code = normalizePhoneCode(body.code);
    if (code.length !== 6) return json({ error: 'code' }, 400);
    const row = await env.DB.prepare('SELECT code, expires FROM phone_codes WHERE user_id = ?').bind(account.id).first();
    /* Cinq essais puis le code est brûlé : six chiffres ne se devinent pas au
       hasard, mais pas non plus en boucle. Le compteur est incrémenté avant
       la comparaison, pour que cinq requêtes simultanées ne valent pas cinq
       essais chacune. */
    if (!row || Number(row.expires) < Date.now()) {
      await env.DB.prepare('DELETE FROM phone_codes WHERE user_id = ?').bind(account.id).run();
      return json({ error: 'code' }, 400);
    }
    const claim = await env.DB.prepare('UPDATE phone_codes SET tries = tries + 1 WHERE user_id = ? AND tries < 5').bind(account.id).run();
    if (!claim.meta || !claim.meta.changes) {
      await env.DB.prepare('DELETE FROM phone_codes WHERE user_id = ?').bind(account.id).run();
      return json({ error: 'code' }, 400);
    }
    if (!same(await sha256('phone:' + code), row.code)) return json({ error: 'code' }, 400);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET phone_verified = 1 WHERE id = ?').bind(account.id),
      env.DB.prepare('DELETE FROM phone_codes WHERE user_id = ?').bind(account.id),
    ]);
    await secLog(env, account.id, 'phone-verified', account.phone ? digitsOf(account.phone).slice(-4) : '');
    return json({ ok: true, user: Object.assign({}, account, { phoneVerified: true }) });
  }

  if (path === '/api/logout' && request.method === 'POST') {
    const token = cookieOf(request, 'ac_session');
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(await sha256(token)).run();
    return json({ ok: true }, 200, { 'set-cookie': 'ac_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
  }

  /* Page de connexion de l'administration : e-mail autorisé + code commun.
     Aucun compte n'est créé, aucun mot de passe d'application n'est demandé. */
  if (path === '/api/admin/login' && request.method === 'POST') {
    const list = adminList(env);
    if (!list.length || !adminSigningKey(env)) return json({ error: 'notconfigured' }, 503);
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    if (await ipBanned(env, ip)) return json({ error: 'banned' }, 403);
    const body = await readBody(request);
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '');
    /* Deux verrous, pas un : l'adresse réseau et l'e-mail visé. Sans le second,
       une attaque répartie sur plusieurs adresses essaie sans fin le compte
       d'un administrateur dont l'e-mail est connu. */
    const ipKey = 'admin-login:' + ip;
    const mailKey = 'admin-mail:' + (email || 'vide');
    if (await blocked(env, ipKey, 20) || await blocked(env, mailKey, 8)) return json({ error: 'slow' }, 429);
    /* Le code est comparé par empreintes : même longueur, même temps, et
       aucune trace du vrai code dans la réponse. */
    const personal = adminCodes(env).get(email);
    const storedHash = personal ? '' : await adminCodeHash(env);
    const expectedHash = personal
      ? await sha256(personal)
      : (storedHash || (env.ADMIN_CODE ? await sha256(String(env.ADMIN_CODE)) : ''));
    /* Deux serrures quand ADMIN_TOTP est posé pour cette personne : le code
       d'administration, puis les six chiffres de son téléphone — et chaque
       code à six chiffres ne sert qu'une fois. */
    const totpSecret = adminTotps(env).get(email);
    let counter = totpSecret ? await totpMatch(totpSecret, body.totp, Date.now()) : null;
    const lastCounter = totpSecret ? await totpLastUsed(env, email) : 0;
    let second = totpSecret ? counter !== null && counter > lastCounter : true;
    /* Téléphone perdu : un code de secours, à usage unique, remplace les six
       chiffres. Il n'ouvre la porte qu'une fois, puis disparaît. */
    let backup = false;
    if (totpSecret && !second) {
      backup = await useBackupCode(env, email, body.totp);
      if (backup) { second = true; counter = null; }
    }
    const ok = adminEmailOk(email, list) && !!expectedHash
      && same(await sha256(code), expectedHash) && second;
    if (!ok) {
      await tooMany(env, ipKey, 20, 15 * 60000);
      await tooMany(env, mailKey, 8, 15 * 60000);
      await adminLog(env, email || '—', 'login-fail', null, second ? 'code refusé' : 'code à 6 chiffres refusé');
      return json({ error: 'credentials' }, 401);
    }
    const expires = Date.now() + ADMIN_SESSION_MS;
    const token = await adminToken(env, email, expires);
    if (counter !== null) await totpRemember(env, email, counter);
    await adminLog(env, email, 'login', null, backup ? 'session ouverte · code de secours' : 'session ouverte');
    /* SameSite=Strict : le cookie d'administration ne part jamais avec une
       requête venue d'un autre site, même en simple navigation. */
    return json({ ok: true, email, expires }, 200, {
      'set-cookie': `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ADMIN_SESSION_MS / 1000}`,
    });
  }

  if (path === '/api/admin/logout' && request.method === 'POST') {
    return json({ ok: true }, 200, { 'set-cookie': `${ADMIN_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0` });
  }

  /* Rapports de la règle CSP en observation. Le navigateur les poste sans
     cookie : rien n'y est cru, seule la forme est lue (trois champs coupés
     court), et un même couple directive/ressource ne s'écrit qu'une fois par
     dix minutes. La réponse est vide : le rapport n'attend rien. */
  if (path === '/api/csp-report' && request.method === 'POST') {
    let data = null;
    try { data = await readBody(request); } catch { data = null; }
    const rep = cspReportOf(data);
    if (rep && cspReportFresh(rep.detail)) await adminLog(env, 'csp', 'csp-report', rep.doc || null, rep.detail);
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  }

  const user = await currentUser(request, env);
  /* L'administration accepte son propre cookie, ou un compte connecté dont
     l'e-mail figure dans la liste. */
  const admin = path.startsWith('/api/admin/') ? await adminSession(request, env) : null;
  /* L'administration n'ouvre ses portes qu'avec son propre cookie signé. Un
     compte de l'application, même avec l'e-mail administrateur, ne suffit
     pas : une session de boutique volée ne devient jamais une session
     d'administration, et le code reste exigé à chaque nouveau poste. */
  if (path.startsWith('/api/admin/') && !admin) return json({ error: 'auth' }, 401);
  if (!user && !admin) return json({ error: 'auth' }, 401);

  /* Codes de secours : le téléphone est perdu, la session est encore ouverte.
     On en crée huit, affichés une seule fois, jamais relus ensuite. */
  if (path === '/api/admin/totp/backup' && request.method === 'POST') {
    const email = String(admin.email || '').trim().toLowerCase();
    if (!adminTotps(env).get(email)) return json({ error: 'totp' }, 400);
    const codes = await issueBackupCodes(env, email);
    await adminLog(env, email, 'totp-backup', null, `${codes.length} codes de secours créés`);
    return json({ codes, left: codes.length });
  }

  /* Rotation du code commun depuis Santé : le nouveau code n'est affiché
     qu'une fois, puis seule son empreinte reste. Les sessions déjà ouvertes
     ne sont pas fermées : elles expirent d'elles-mêmes en huit heures. */
  if (path === '/api/admin/code' && request.method === 'POST') {
    const email = String(admin.email || '').trim().toLowerCase();
    const code = newAdminCode();
    await env.DB.prepare("INSERT INTO app_config (key, value) VALUES ('adminCodeHash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(await sha256(code)).run();
    await env.DB.prepare("INSERT INTO app_config (key, value) VALUES ('adminCodeRotatedAt', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(String(Date.now())).run();
    await adminLog(env, email, 'config', 'code administration', 'rotation depuis Santé');
    return json({ ok: true, code });
  }

  /* Retour au code des secrets : la surcharge en base disparaît. Utile quand
     le code tourné est perdu mais qu'une session est encore ouverte. */
  if (path === '/api/admin/code' && request.method === 'DELETE') {
    const email = String(admin.email || '').trim().toLowerCase();
    await env.DB.prepare("DELETE FROM app_config WHERE key IN ('adminCodeHash', 'adminCodeRotatedAt')").run();
    await adminLog(env, email, 'config', 'code administration', 'retour au code des secrets');
    return json({ ok: true });
  }

  /* ---------------- tableau de bord administrateur ---------------- */
  if (path === '/api/admin/stats' && request.method === 'GET') {
    const list = adminList(env);
    if (!list.length) return json({ error: 'notconfigured' }, 503);
    if (!admin && !isAdmin(user, list)) return json({ error: 'forbidden' }, 403);
    const now = Date.now();
    const day = 86400000;
    const one = async (sql, ...args) => {
      try {
        const r = await env.DB.prepare(sql).bind(...args).first();
        return Number(r && r.n) || 0;
      } catch { return 0; }
    };
    const counts = {
      owners: await one('SELECT COUNT(*) AS n FROM users WHERE owner_id IS NULL AND COALESCE(deleted, 0) = 0'),
      staff: await one('SELECT COUNT(*) AS n FROM users WHERE owner_id IS NOT NULL AND COALESCE(deleted, 0) = 0'),
      active7: await one('SELECT COUNT(*) AS n FROM state WHERE updated > ?', now - 7 * day),
      premium: await one('SELECT COUNT(*) AS n FROM users WHERE owner_id IS NULL AND COALESCE(deleted, 0) = 0 AND premium_until > ?', now),
      /* Premium qui se termine sous sept jours : à prévenir avant la coupure. */
      premiumSoon: await one('SELECT COUNT(*) AS n FROM users WHERE owner_id IS NULL AND COALESCE(deleted, 0) = 0 AND premium_until > ? AND premium_until < ?', now, now + 7 * day),
      newToday: await one('SELECT COUNT(*) AS n FROM users WHERE owner_id IS NULL AND COALESCE(deleted, 0) = 0 AND created > ?', now - day),
      new7: await one('SELECT COUNT(*) AS n FROM users WHERE owner_id IS NULL AND COALESCE(deleted, 0) = 0 AND created > ?', now - 7 * day),
      sales: await one("SELECT COALESCE(SUM(json_array_length(json_extract(json,'$.sales'))), 0) AS n FROM state"),
      docs: await one("SELECT COALESCE(SUM(json_array_length(json_extract(json,'$.docs'))), 0) AS n FROM state"),
    };
    /* Inscriptions des quatorze derniers jours : une barre par jour. */
    const signupRows = await env.DB.prepare('SELECT created FROM users WHERE owner_id IS NULL AND COALESCE(deleted, 0) = 0 AND created > ?').bind(now - 13 * day).all();
    const byDay = new Map();
    for (let i = 13; i >= 0; i -= 1) byDay.set(new Date(now - i * day).toISOString().slice(0, 10), 0);
    for (const r of signupRows.results || []) {
      const key = new Date(Number(r.created) || 0).toISOString().slice(0, 10);
      if (byDay.has(key)) byDay.set(key, byDay.get(key) + 1);
    }
    const signups = [...byDay.entries()].map(([d, n]) => ({ day: d, n }));
    const countryRows = await env.DB.prepare(
      "SELECT COALESCE(NULLIF(json_extract(s.json,'$.settings.country'), ''), '—') AS country, COUNT(*) AS n FROM state s GROUP BY country ORDER BY n DESC LIMIT 15",
    ).all().catch(() => ({ results: [] }));
    const channelRows = await env.DB.prepare('SELECT src, SUM(hits) AS n FROM installs GROUP BY src ORDER BY n DESC LIMIT 10').all();
    /* Comptes encore bloqués : l'écran doit pouvoir le dire et proposer le
       déblocage, sans fouiller la base. */
    const throttleRows = await env.DB.prepare('SELECT key FROM throttle WHERE reset > ? LIMIT 400').bind(now).all().catch(() => ({ results: [] }));
    const lockedKeys = (throttleRows.results || []).map((r) => String(r.key));
    /* Verrous progressifs : un compte fermé pour de bon doit apparaître dans
       l'onglet Boutiques, avec son bouton « Débloquer ». */
    const lockRows = await env.DB.prepare('SELECT who FROM login_locks WHERE until > ? LIMIT 400').bind(now).all().catch(() => ({ results: [] }));
    for (const r of lockRows.results || []) lockedKeys.push('lock:' + String(r.who || ''));
    const isLocked = (email, phone) => {
      const mail = String(email || '').trim().toLowerCase();
      const digits = digitsOf(phone || '');
      return lockedKeys.some((k) => (mail && k.includes(mail)) || (digits.length >= 8 && k.includes(digits)));
    };
    const reminderRow = await env.DB.prepare("SELECT value FROM app_config WHERE key = 'premiumRemindedOn'").first().catch(() => null);
    const shops = await env.DB.prepare(
      `SELECT u.id, u.email, u.phone, u.phone_verified, u.name, u.created, u.src, u.premium_until, u.totp_on,
        COALESCE(json_extract(s.json,'$.shop'), '') AS shop,
        COALESCE(json_extract(s.json,'$.settings.country'), '') AS country,
        s.updated, COALESCE(json_array_length(json_extract(s.json,'$.sales')), 0) AS sales,
        COALESCE(json_array_length(json_extract(s.json,'$.docs')), 0) AS docs
       FROM users u LEFT JOIN state s ON s.user_id = u.id
       WHERE u.owner_id IS NULL ORDER BY u.created DESC LIMIT 100`,
    ).all();
    /* Codes de secours restants pour la personne connectée : pour qu'elle en
       recrée avant de perdre son téléphone, pas après. */
    const backupLeft = admin ? await backupCodesLeft(env, admin.email) : 0;
    const backupOn = !!(admin && adminTotps(env).get(String(admin.email || '').trim().toLowerCase()));
    return json({
      counts: {
        ...counts,
        locked: (shops.results || []).filter((r) => isLocked(r.email, r.phone)).length,
        pendingPayments: await one("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending'"),
        stalePayments: await one("SELECT COUNT(*) AS n FROM payments WHERE status = 'pending' AND created < ?", now - 86400000),
      },
      signups,
      countries: (countryRows.results || []).map((r) => ({ country: String(r.country || '—'), n: Number(r.n) || 0 })),
      channels: (channelRows.results || []).map((r) => ({ src: String(r.src || 'direct'), n: Number(r.n) || 0 })),
      shops: (shops.results || []).map((r) => ({
        id: String(r.id), shop: String(r.shop || ''), email: r.email || null, phone: r.phone || null,
        name: r.name || null, country: String(r.country || ''), created: Number(r.created) || 0,
        updated: Number(r.updated) || 0, sales: Number(r.sales) || 0, docs: Number(r.docs) || 0,
        premiumUntil: Number(r.premium_until) || 0, src: String(r.src || ''),
        phoneVerified: !!Number(r.phone_verified),
        totp: !!Number(r.totp_on),
        locked: isLocked(r.email, r.phone),
      })),
      config: await readConfig(env),
      /* Dernier jour où les rappels J-7 ont tourné : visible pour savoir si
         l'envoi automatique est vivant. */
      reminderDay: reminderRow ? String(reminderRow.value || '') : '',
      /* L'envoi d'e-mails dépend d'un secret, pas d'un réglage : l'admin voit
         s'il est actif, jamais sa valeur. */
      mail: !!env.RESEND_API_KEY,
      /* SMS de récupération : le fournisseur se branche par secrets, comme
         l'e-mail. L'admin voit s'il est actif, jamais sa valeur. */
      sms: smsReady(env),
      /* Session en cours : l'écran affiche l'e-mail et l'heure de fin, pour
         qu'un poste laissé ouvert se voie avant de surprendre. */
      admin: admin ? { email: admin.email, expires: admin.expires } : null,
      /* Ce qui est branché, jamais la valeur des secrets. */
      totpBackup: { active: backupOn, left: backupLeft },
      hooks: {
        pay: !!env.PAY_HOOK_SECRET,
        card: !!env.STRIPE_SECRET_KEY,
        totp: adminTotps(env).size,
        mail: !!env.RESEND_API_KEY,
        sms: smsReady(env),
      },
    });
  }

  /* Essai de SMS depuis l'administration : le seul moyen de savoir que la
     clé Sent est bonne sans attendre qu'un commerçant perde son mot de passe. */
  if (path === '/api/admin/sms-test' && request.method === 'POST') {
    if (!admin) return json({ error: 'forbidden' }, 403);
    if (!smsReady(env)) return json({ error: 'sms' }, 503);
    if (await blocked(env, 'adms:' + admin.email, 5)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'adms:' + admin.email, 5, 60 * 60000);
    const body = await readBody(request);
    const to = String(body.to || '').trim();
    if (!validPhone(to)) return json({ error: 'phone' }, 400);
    const sent = await sendSms(env, to, "Assistant Commercial : essai de SMS depuis l'administration. Si ce message arrive, le fournisseur est bien branché.");
    await adminLog(env, admin.email, 'config', 'sms', sent ? 'essai réussi' : 'essai échoué');
    return json({ ok: sent }, sent ? 200 : 502);
  }

  /* Code de réinitialisation remis à la main : l'assistance le lit par
     téléphone ou l'envoie sur WhatsApp quand le commerçant n'a pas d'e-mail. */
  if (path === '/api/admin/reset-code' && request.method === 'POST') {
    const list = adminList(env);
    if (!list.length) return json({ error: 'notconfigured' }, 503);
    if (!admin && !isAdmin(user, list)) return json({ error: 'forbidden' }, 403);
    if (await blocked(env, 'adreset:' + (admin ? admin.email : user.id), 40)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'adreset:' + (admin ? admin.email : user.id), 40, 60 * 60000);
    const body = await readBody(request);
    const id = String(body.id || '');
    const target = await env.DB.prepare('SELECT id FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(id).first();
    if (!target) return json({ error: 'user' }, 404);
    const code = newResetCode();
    const expires = Date.now() + 30 * 60000;
    await env.DB.prepare('DELETE FROM reset_codes WHERE user_id = ?').bind(target.id).run();
    await env.DB.prepare('INSERT INTO reset_codes (code, user_id, created, expires, used) VALUES (?, ?, ?, ?, 0)')
      .bind(await sha256('reset:' + code), target.id, Date.now(), expires).run();
    await adminLog(env, admin.email, 'reset-code', target.id, 'code de passe créé');
    return json({ code, expires });
  }

  /* Téléphone perdu, codes de secours perdus : l'administration peut retirer
     la double authentification après avoir vérifié l'identité de la boutique.
     Le compte garde son mot de passe et ses sessions ; seule la serrure TOTP
     tombe, et l'opération reste dans les deux journaux. */
  if (path === '/api/admin/totp-reset' && request.method === 'POST') {
    const list = adminList(env);
    if (!list.length) return json({ error: 'notconfigured' }, 503);
    if (!admin && !isAdmin(user, list)) return json({ error: 'forbidden' }, 403);
    const actor = (admin && admin.email) || (user && user.email) || '—';
    if (await blocked(env, 'adtotp:' + actor, 20)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'adtotp:' + actor, 20, 60 * 60000);
    const body = await readBody(request);
    const target = await env.DB.prepare('SELECT id, email, phone, totp_on FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(String(body.id || '')).first();
    if (!target) return json({ error: 'user' }, 404);
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET totp_secret = NULL, totp_on = 0, totp_last = 0 WHERE id = ?').bind(target.id),
      env.DB.prepare('DELETE FROM app_config WHERE key = ?').bind(userBackupKey(target.id)),
    ]);
    await adminLog(env, actor, 'totp-reset', target.email || target.phone || target.id,
      Number(target.totp_on) ? 'double authentification retirée' : 'déjà inactive');
    await secLog(env, target.id, 'totp-reset', 'par l’administration');
    return json({ ok: true, was: !!Number(target.totp_on) });
  }

  /* Premium : le patron offre des mois à une boutique, ou les retire. */
  if (path === '/api/admin/premium' && request.method === 'POST') {
    const list = adminList(env);
    if (!list.length) return json({ error: 'notconfigured' }, 503);
    if (!admin && !isAdmin(user, list)) return json({ error: 'forbidden' }, 403);
    const body = await readBody(request);
    const id = String(body.id || '');
    const months = Math.max(0, Math.min(24, Math.round(Number(body.months) || 0)));
    const row = await env.DB.prepare('SELECT premium_until FROM users WHERE id = ? AND owner_id IS NULL AND COALESCE(deleted, 0) = 0').bind(id).first();
    if (!row) return json({ error: 'notfound' }, 404);
    const current = Number(row.premium_until) || 0;
    const until = months ? Math.max(Date.now(), current) + months * 30 * 86400000 : 0;
    await env.DB.prepare('UPDATE users SET premium_until = ?, premium_reminded = 0 WHERE id = ?').bind(until, id).run();
    await adminLog(env, admin.email, 'premium', id, months ? `+${months} mois` : 'Premium retiré');
    return json({ premiumUntil: until });
  }

  /* Codes d'activation : l'admin en crée un après paiement, le commerçant le
     saisit dans l'application et son mois s'ouvre immédiatement. */
  if (path === '/api/admin/codes' && request.method === 'GET') {
    const list = adminList(env);
    if (!list.length) return json({ error: 'notconfigured' }, 503);
    if (!admin && !isAdmin(user, list)) return json({ error: 'forbidden' }, 403);
    const rows = await env.DB.prepare(
      `SELECT c.code, c.months, c.created, c.expires, c.for_user, u.email, u.phone
       FROM premium_codes c LEFT JOIN users u ON u.id = c.for_user
       WHERE c.used = 0 ORDER BY c.created DESC LIMIT 60`,
    ).all();
    const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM premium_codes WHERE used = 1').first();
    /* Qui a activé quoi : le code, les mois, la boutique et le compte. Utile
       pour retrouver un paiement, jamais pour autre chose. */
    const history = await env.DB.prepare(
      `SELECT c.code, c.months, c.used_at, u.email, u.phone, u.name,
        COALESCE(json_extract(s.json,'$.shop'), '') AS shop
       FROM premium_codes c JOIN users u ON u.id = c.used_by
       LEFT JOIN state s ON s.user_id = u.id
       WHERE c.used = 1 ORDER BY c.used_at DESC LIMIT 30`,
    ).all().catch(() => ({ results: [] }));
    return json({
      codes: (rows.results || []).map((r) => ({
        code: String(r.code), months: Number(r.months) || 1,
        created: Number(r.created) || 0, expires: Number(r.expires) || 0,
        forUser: r.for_user ? String(r.for_user) : null,
        for: r.email || r.phone || '',
      })),
      used: Number(used && used.n) || 0,
      history: (history.results || []).map((r) => ({
        code: String(r.code), months: Number(r.months) || 1, usedAt: Number(r.used_at) || 0,
        email: r.email || null, phone: r.phone || null, name: r.name || null, shop: String(r.shop || ''),
      })),
    });
  }

  if (path === '/api/admin/codes' && request.method === 'POST') {
    const list = adminList(env);
    if (!list.length) return json({ error: 'notconfigured' }, 503);
    if (!admin && !isAdmin(user, list)) return json({ error: 'forbidden' }, 403);
    const body = await readBody(request);
    const months = Math.max(1, Math.min(12, Math.round(Number(body.months) || 1)));
    const days = Math.max(1, Math.min(365, Math.round(Number(body.days) || 30)));
    /* Code nominatif : réservé à une boutique, donc un seul à la fois. */
    const forUser = String(body.userId || '').trim();
    let target = null;
    if (forUser) {
      target = await env.DB.prepare('SELECT id, email, phone FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(forUser).first();
      if (!target) return json({ error: 'user' }, 404);
    }
    /* Par lot : une promotion, un revendeur ou une école demandent plusieurs
       codes d'un coup. Cinquante au maximum, pour ne pas noyer la liste. */
    const count = target ? 1 : Math.max(1, Math.min(50, Math.round(Number(body.count) || 1)));
    const expires = Date.now() + days * 86400000;
    const codes = [];
    for (let i = 0; i < count; i += 1) {
      const made = await createPremiumCode(env, months, expires, target ? target.id : null);
      if (!made) return json({ error: 'server', codes }, 500);
      codes.push(made);
    }
    await adminLog(env, admin.email, 'codes', target ? (target.email || target.phone || target.id) : null,
      `${codes.length} code(s) · ${months} mois${target ? ' · nominatif' : ''}`);
    /* « code » reste renvoyé pour l'ancien écran ; « codes » porte le lot. */
    return json({ codes, code: codes[0], months, expires });
  }

  /* Publicité commune : activée pour l'application, avec l'identifiant AdSense
     et les deux emplacements. Une valeur vide désactive tout. */
  if (path === '/api/admin/config' && request.method === 'POST') {
    const list = adminList(env);
    if (!list.length) return json({ error: 'notconfigured' }, 503);
    if (!admin && !isAdmin(user, list)) return json({ error: 'forbidden' }, 403);
    const body = await readBody(request);
    const client = String(body.adsClient || '').trim();
    const top = String(body.adsTop || '').trim();
    const bottom = String(body.adsBottom || '').trim();
    /* Monetag (encart dans la page) : le tag exact du tableau de bord, une
       balise <script> à source https, sans code en ligne. Le service worker de
       l'application reste le sien : le format push « sw.js » n'est pas accepté. */
    const monetagTag = String(body.adsMonetagTag || '').trim();
    if (monetagTag) {
      if (monetagTag.length > 2000 || !/^<script\b[^>]*\bsrc\s*=\s*["']https:\/\/[^"']+["'][^>]*>\s*<\/script>$/i.test(monetagTag)) {
        return json({ error: 'monetag' }, 400);
      }
    }
    /* Le numéro du support part tel quel vers wa.me : uniquement des chiffres,
       indicatif compris, sinon le bouton enverrait vers un lien cassé. */
    const supportWa = digitsOf(body.supportWa).slice(0, 15);
    if (String(body.supportWa || '').trim() && !validSupportWa(body.supportWa)) return json({ error: 'support' }, 400);
    /* Adresse de repli : sert seulement à ouvrir un e-mail prérempli. */
    const supportMail = String(body.supportMail || '').trim().toLowerCase();
    if (supportMail && !validEmail(supportMail)) return json({ error: 'support' }, 400);
    if (client && !ADMIN_REF.test(client)) return json({ error: 'client' }, 400);
    if (top && !ADMIN_SLOT.test(top)) return json({ error: 'slot' }, 400);
    if (bottom && !ADMIN_SLOT.test(bottom)) return json({ error: 'slot' }, 400);
    /* Un seul lien officiel : https, sans espace. Sert aux e-mails, aux liens
       de facture et aux partages, même si l'application répond ailleurs. */
    const officialUrl = String(body.officialUrl || '').trim().replace(/\/+$/, '');
    if (officialUrl && !OFFICIAL_URL_RE.test(officialUrl)) return json({ error: 'url' }, 400);
    /* Encaissement du Premium : mêmes règles que le support, des chiffres et
       un prix en francs entiers. */
    if (String(body.payWave || '').trim() && !validSupportWa(body.payWave)) return json({ error: 'pay' }, 400);
    if (String(body.payOm || '').trim() && !validSupportWa(body.payOm)) return json({ error: 'pay' }, 400);
    const priceMonth = Math.max(0, Math.min(1000000, Math.round(Number(body.priceMonth) || 0)));
    /* Seuil du second accord : un montant en francs, jamais négatif. */
    const paySeuil = Math.max(0, Math.min(10000000, Math.round(Number(body.paySeuil) || 0)));
    const cfg = {
      ads: !!body.ads && (!!client || !!monetagTag), adsClient: client, adsTop: top, adsBottom: bottom,
      adsMonetagTag: monetagTag, supportWa, supportMail, officialUrl,
      payWave: digitsOf(body.payWave).slice(0, 15), payOm: digitsOf(body.payOm).slice(0, 15), priceMonth, paySeuil,
    };
    await saveConfig(env, cfg);
    await adminLog(env, admin.email, 'config', 'réglages', `prix ${priceMonth} FCFA · wave ${cfg.payWave || '—'} · om ${cfg.payOm || '—'}${paySeuil ? ' · 2 accords dès ' + paySeuil + ' FCFA' : ''}`);
    return json({ ok: true, config: cfg });
  }

  /* Journal d'administration : qui a offert un mois, changé un réglage,
     débloqué un compte. Lecture seule, la plus récente en tête. */
  if (path === '/api/admin/log' && request.method === 'GET') {
    const rows = await env.DB.prepare('SELECT at, actor, action, target, detail FROM admin_log ORDER BY id DESC LIMIT 100').all();
    return json({
      entries: (rows.results || []).map((r) => ({
        at: Number(r.at) || 0, actor: String(r.actor || ''), action: String(r.action || ''),
        target: r.target ? String(r.target) : '', detail: r.detail ? String(r.detail) : '',
      })),
    });
  }

  /* Débloquer un compte sans attendre la fin du verrou : on efface les
     compteurs d'essais qui portent son e-mail ou son numéro. */
  if (path === '/api/admin/unlock' && request.method === 'POST') {
    const body = await readBody(request);
    let email = '';
    let phone = '';
    let whoDirect = '';
    if (body.who) {
      /* Déblocage depuis l'onglet Santé : l'identifiant est connu directement
         (e-mail ou numéro), sans compte à retrouver. */
      const w = String(body.who || '').trim();
      if (w.includes('@')) { email = w; whoDirect = w.toLowerCase(); }
      else { phone = w; whoDirect = digitsOf(w); }
    } else {
      const target = await env.DB.prepare('SELECT id, email, phone FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(String(body.id || '')).first();
      if (!target) return json({ error: 'user' }, 404);
      email = String(target.email || '');
      phone = String(target.phone || '');
    }
    const patterns = unlockPatterns(email, phone);
    let freed = 0;
    if (patterns.length) {
      const res = await env.DB.prepare(`DELETE FROM throttle WHERE ${patterns.map(() => 'key LIKE ?').join(' OR ')}`).bind(...patterns).run();
      freed = Number((res.meta && res.meta.changes) || 0);
    }
    /* Le verrou progressif porte sur l'identifiant exact : on efface aussi
       cette ligne, sinon « Débloquer » laisserait le compte fermé. */
    const lockKeys = whoDirect ? [whoDirect] : [String(email || '').trim().toLowerCase(), digitsOf(phone || '')].filter(Boolean);
    let locks = 0;
    if (lockKeys.length) {
      const lr = await env.DB.prepare(`DELETE FROM login_locks WHERE ${lockKeys.map(() => 'who = ?').join(' OR ')}`).bind(...lockKeys).run();
      locks = Number((lr.meta && lr.meta.changes) || 0);
    }
    const who = whoDirect || (String(email || '').trim().toLowerCase() || digitsOf(phone || ''));
    await adminLog(env, admin.email, 'unlock', who, `${freed} compteur(s) effacé(s)${locks ? ' · ' + locks + ' verrou(s)' : ''}`);
    dropHealthCache();
    return json({ ok: true, freed, locks });
  }

  /* Paiements : les demandes Wave / Orange Money en attente, et les dernières
     lignes réglées. La validation est le seul geste qui ouvre un mois. */
  if (path === '/api/admin/payments' && request.method === 'GET') {
    /* Les demandes sans transfert n'encombrent plus la liste, celles qui vont
       expirer sont signalées et les accords oubliés relancés. */
    await sweepPayments(env);
    const rows = await env.DB.prepare(
      `SELECT p.id, p.ref, p.months, p.amount, p.method, p.status, p.created, p.paid_at, p.actor, p.note, p.notified,
        u.email, u.phone, COALESCE(json_extract(s.json,'$.shop'), '') AS shop
       FROM payments p LEFT JOIN users u ON u.id = p.user_id LEFT JOIN state s ON s.user_id = p.user_id
       ORDER BY p.created DESC LIMIT 40`,
    ).all().catch(() => ({ results: [] }));
    /* Premier accord déjà donné, en attente d'un second regard. */
    const apprRows = await env.DB.prepare("SELECT key, value FROM app_config WHERE key LIKE 'payok:%'").all().catch(() => ({ results: [] }));
    const approved = new Map();
    for (const r of apprRows.results || []) {
      try {
        const v = JSON.parse(String(r.value));
        if (v && v.by) approved.set(String(r.key).slice(6), { by: String(v.by), at: Number(v.at) || 0 });
      } catch { /* ligne illisible : ignorée */ }
    }
    return json({
      payments: (rows.results || []).map((r) => ({
        id: String(r.id), ref: String(r.ref || ''), months: Number(r.months) || 1, amount: Number(r.amount) || 0,
        method: String(r.method || ''), status: String(r.status || ''), created: Number(r.created) || 0,
        paidAt: Number(r.paid_at) || 0, actor: r.actor || null, note: r.note || null, notified: Number(r.notified) || 0,
        email: r.email || null, phone: r.phone || null, shop: String(r.shop || ''),
        approvedBy: (approved.get(String(r.id)) || {}).by || null,
        approvedAt: (approved.get(String(r.id)) || {}).at || 0,
      })),
    });
  }

  if (path === '/api/admin/payment' && request.method === 'POST') {
    const body = await readBody(request);
    const id = String(body.id || '');
    const pay = await env.DB.prepare('SELECT * FROM payments WHERE id = ?').bind(id).first();
    if (!pay) return json({ error: 'notfound' }, 404);
    /* Expirée : la boutique doit en créer une nouvelle, rien ne se rouvre. */
    if (pay.status === 'expired') return json({ error: 'expired' }, 409);
    /* Déjà réglée ou refusée : le dire clairement, sans rien rouvrir. */
    if (pay.status !== 'pending') return json({ error: 'done' }, 409);
    const target = await env.DB.prepare('SELECT id, email, phone, premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(pay.user_id).first();
    if (!target) return json({ error: 'user' }, 404);
    const note = String(body.note || '').slice(0, 120) || null;
    const label = target.email || target.phone || target.id;
    if (body.ok) {
      /* Garde : l'admin recopie la référence affichée. Sans elle, un clic
         rapide sur la mauvaise ligne ouvrirait le mois d'une autre boutique.
         Une demande de plus de trente jours n'ouvre qu'après confirmation. */
      const ref = String(body.ref || '').trim().toUpperCase();
      if (ref !== String(pay.ref).toUpperCase()) return json({ error: 'ref' }, 409);
      if (!(Number(pay.amount) > 0)) return json({ error: 'amount' }, 409);
      if (!body.force && Date.now() - (Number(pay.created) || 0) > 30 * 86400000) return json({ error: 'old' }, 409);
      /* Deux regards au-delà d'un seuil : le premier administrateur enregistre
         son accord, un autre doit confirmer. Un même compte ne signe jamais
         les deux fois. */
      const cfg = await readConfig(env);
      const seuil = Math.max(0, Math.round(Number(cfg.paySeuil) || 0));
      const apprKey = 'payok:' + id;
      let firstBy = '';
      if (seuil && Number(pay.amount) >= seuil) {
        const row = await env.DB.prepare('SELECT value FROM app_config WHERE key = ?').bind(apprKey).first().catch(() => null);
        try { firstBy = row ? String((JSON.parse(String(row.value)) || {}).by || '') : ''; } catch { firstBy = ''; }
        if (!firstBy) {
          await env.DB.prepare('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .bind(apprKey, JSON.stringify({ by: admin.email, at: Date.now() })).run();
          await adminLog(env, admin.email, 'payment-first', label, `${pay.amount} FCFA · ${pay.ref} · attend un second accord`);
          return json({ ok: false, need: 'second', first: admin.email, seuil });
        }
        if (firstBy === admin.email) return json({ error: 'self' }, 409);
      }
      const months = Math.max(1, Number(pay.months) || 1);
      /* Le statut est changé en premier et sous condition : deux clics
         simultanés n'ouvrent qu'un mois. */
      const claim = await env.DB.prepare("UPDATE payments SET status = 'paid', paid_at = ?, actor = ?, note = ? WHERE id = ? AND status = 'pending'")
        .bind(Date.now(), admin.email, note, id).run();
      if (!claim.meta || !claim.meta.changes) return json({ error: 'done' }, 409);
      if (firstBy) await env.DB.prepare('DELETE FROM app_config WHERE key = ?').bind(apprKey).run().catch(() => {});
      await env.DB.prepare('UPDATE users SET premium_until = MAX(?, COALESCE(premium_until, 0)) + ?, premium_reminded = 0 WHERE id = ?')
        .bind(Date.now(), months * PREMIUM_MONTH_MS, target.id).run();
      const fresh = await env.DB.prepare('SELECT premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(target.id).first();
      const until = Number(fresh && fresh.premium_until) || 0;
      const who = await env.DB.prepare("SELECT COALESCE(json_extract(s.json,'$.shop'), '') AS shop FROM state s WHERE s.user_id = ?").bind(target.id).first();
      const mailed = await sendReceiptMail(env, target.email, { shop: String((who && who.shop) || ''), months, amount: Number(pay.amount) || 0, ref: pay.ref, until });
      await adminLog(env, admin.email, 'payment', label, `${months} mois · ${pay.amount} FCFA · ${pay.ref}${firstBy ? ' · 2 regards (' + firstBy + ')' : ''}${mailed ? ' · reçu envoyé' : ''}`);
      return json({ ok: true, premiumUntil: until, mail: mailed });
    }
    await env.DB.prepare("UPDATE payments SET status = 'rejected', actor = ?, note = ? WHERE id = ?").bind(admin.email, note, id).run();
    await env.DB.prepare('DELETE FROM app_config WHERE key = ?').bind('payok:' + id).run().catch(() => {});
    await adminLog(env, admin.email, 'payment-reject', label, `${pay.ref}${note ? ' · ' + note : ''}`);
    return json({ ok: true });
  }

  /* Remboursement : le mois retiré, la ligne gardée en « refunded ». On ne
     supprime jamais un paiement — une comptabilité se relit. */
  if (path === '/api/admin/refund' && request.method === 'POST') {
    const body = await readBody(request);
    const id = String(body.id || '');
    const pay = await env.DB.prepare('SELECT * FROM payments WHERE id = ?').bind(id).first();
    if (!pay) return json({ error: 'notfound' }, 404);
    if (pay.status === 'refunded') return json({ error: 'done' }, 409);
    if (pay.status !== 'paid') return json({ error: 'unpaid' }, 409);
    const claim = await env.DB.prepare("UPDATE payments SET status = 'refunded', note = ? WHERE id = ? AND status = 'paid'")
      .bind(String(body.note || '').slice(0, 120) || 'remboursé', id).run();
    if (!claim.meta || !claim.meta.changes) return json({ error: 'done' }, 409);
    const months = Math.max(1, Number(pay.months) || 1);
    await env.DB.prepare('UPDATE users SET premium_until = MAX(?, COALESCE(premium_until, 0) - ?) WHERE id = ?')
      .bind(Date.now(), months * PREMIUM_MONTH_MS, pay.user_id).run();
    const fresh = await env.DB.prepare('SELECT premium_until, email, phone FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(pay.user_id).first();
    const until = Number(fresh && fresh.premium_until) || 0;
    await adminLog(env, admin.email, 'refund', (fresh && (fresh.email || fresh.phone)) || pay.user_id, `${months} mois retirés · ${pay.ref}`);
    return json({ ok: true, premiumUntil: until });
  }

  /* Relance à la main d'une demande en attente : e-mail si possible, et le
     lien WhatsApp pour que le support double le message. */
  if (path === '/api/admin/payment-remind' && request.method === 'POST') {
    const body = await readBody(request);
    const pay = await env.DB.prepare("SELECT * FROM payments WHERE id = ? AND status = 'pending'").bind(String(body.id || '')).first();
    if (!pay) return json({ error: 'notfound' }, 404);
    const u = await env.DB.prepare('SELECT email, phone FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(pay.user_id).first();
    const text = `Bonjour,\n\nVotre demande Premium ${pay.ref} (${pay.months} mois, ${pay.amount} FCFA) est toujours en attente.\n\nSi vous avez déjà transféré, envoyez-nous la preuve sur WhatsApp. Sinon, vous pouvez annuler et recommencer depuis l'application.`;
    const mailed = await sendTextMail(env, u && u.email, 'Assistant Commercial : paiement en attente', text);
    await env.DB.prepare('UPDATE payments SET notified = 1 WHERE id = ?').bind(pay.id).run();
    await adminLog(env, admin.email, 'payment-remind', (u && (u.email || u.phone)) || pay.user_id, `${pay.ref}${mailed ? ' · e-mail envoyé' : ' · e-mail indisponible'}`);
    return json({ ok: true, mail: mailed, message: text, phone: digitsOf(u && u.phone) });
  }

  /* Export comptable : deux fichiers, paiements et journal. Le BOM et les
     guillemets sont posés dans csvOf pour qu'Excel ne casse rien. */
  if (path === '/api/admin/export' && request.method === 'GET') {
    const type = url.searchParams.get('type');
    /* Sauvegarde complète : un instantané JSON des tables qui comptent, pour
       pouvoir revenir en arrière à la main si la base se perd ou se modifie
       par erreur. Rien n'est écrit ici et aucune restauration n'est
       automatique : le fichier se garde sur l'ordinateur, hors de
       l'application. Chaque table est plafonnée ; les comptes réels restent
       affichés à côté des lignes exportées. */
    if (type === 'backup') {
      const now = Date.now();
      const cap = 20000;
      const tables = ['users', 'state', 'public_docs', 'payments', 'app_config', 'ip_bans', 'login_locks', 'admin_log', 'installs', 'visits'];
      const dump = {};
      const counts = {};
      for (const table of tables) {
        try {
          const rows = await env.DB.prepare(`SELECT * FROM ${table} LIMIT ${cap}`).all();
          const data = Array.isArray(rows.results) ? rows.results : [];
          const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first();
          dump[table] = data;
          counts[table] = Number(total && total.n) || data.length;
        } catch {
          dump[table] = [];
          counts[table] = 0;
        }
      }
      await adminLog(env, admin.email, 'export', 'sauvegarde', `${tables.length} table(s) · JSON`);
      /* Le fichier ne peut pas prouver qu'une sauvegarde existe : la date est
         donc gardée en base, pour que Santé rappelle d'en faire une. */
      await env.DB.prepare("INSERT OR REPLACE INTO app_config (key, value) VALUES ('backupAt', ?)")
        .bind(String(now)).run().catch(() => {});
      dropHealthCache();
      /* Un nom daté : deux sauvegardes ne s'écrasent pas dans le dossier. */
      const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
      return json({ at: new Date(now).toISOString(), counts, tables: dump }, 200, {
        'content-disposition': `attachment; filename="sauvegarde-${stamp}.json"`,
        'x-robots-tag': 'noindex',
      });
    }
    const kind = type === 'log' ? 'log' : 'payments';
    /* Un export sort des données personnelles du serveur : il laisse une
       trace, écrite avant la lecture pour figurer dans le fichier du journal. */
    await adminLog(env, admin.email, 'export', kind === 'log' ? 'journal' : 'paiements', 'CSV téléchargé');
    let rows;
    let name;
    if (kind === 'log') {
      const r = await env.DB.prepare('SELECT at, actor, action, target, detail FROM admin_log ORDER BY id DESC LIMIT 5000').all();
      rows = [['date', 'acteur', 'action', 'cible', 'detail']];
      for (const x of r.results || []) rows.push([new Date(Number(x.at) || 0).toISOString(), x.actor, x.action, x.target || '', x.detail || '']);
      name = 'journal-admin.csv';
    } else {
      const r = await env.DB.prepare(
        `SELECT p.ref, p.created, p.paid_at, p.status, p.method, p.months, p.amount, p.actor, p.note, u.email, u.phone
         FROM payments p LEFT JOIN users u ON u.id = p.user_id ORDER BY p.created DESC LIMIT 5000`,
      ).all();
      rows = [['reference', 'cree_le', 'paye_le', 'statut', 'moyen', 'mois', 'montant_fcfa', 'acteur', 'note', 'email', 'telephone']];
      for (const x of r.results || []) {
        rows.push([
          x.ref, x.created ? new Date(Number(x.created)).toISOString() : '', x.paid_at ? new Date(Number(x.paid_at)).toISOString() : '',
          x.status, x.method, x.months, x.amount, x.actor || '', x.note || '', x.email || '', x.phone || '',
        ]);
      }
      name = 'paiements.csv';
    }
    return new Response(csvOf(rows), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${name}"`,
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex',
      },
    });
  }

  /* Restauration : on renvoie ici le fichier produit par ?type=backup. Seules
     les données métier reviennent (comptes, état des boutiques, documents
     publics, paiements) ; sessions, bans, verrous, réglages et journaux
     restent ceux du serveur — un fichier ne doit pas pouvoir réinstaller un
     mot de passe d'administration ni une session. Les lignes du fichier
     remplacent celles de même identifiant ; celles créées depuis restent. */
  if (path === '/api/admin/restore' && request.method === 'POST') {
    const body = await readBody(request);
    if (String(body.confirm || '').trim().toUpperCase() !== 'RESTAURER') return json({ error: 'confirm' }, 400);
    const tablesIn = body.tables && typeof body.tables === 'object' ? body.tables : {};
    const cell = (v) => {
      if (v === null || v === undefined) return null;
      if (typeof v === 'boolean') return v ? 1 : 0;
      return typeof v === 'object' ? JSON.stringify(v) : v;
    };
    const allowed = ['users', 'state', 'public_docs', 'payments'];
    const restored = {};
    const errors = [];
    for (const table of allowed) {
      const rows = (Array.isArray(tablesIn[table]) ? tablesIn[table] : []).slice(0, 20000);
      restored[table] = 0;
      /* Par quarante : un lot trop gros est refusé par la base, et un lot
         perdu ne doit pas emporter tout le fichier. */
      for (let i = 0; i < rows.length; i += 40) {
        let chunk = rows.slice(i, i + 40);
        /* Un e-mail ne peut appartenir qu'à un compte. Si un autre compte l'a
           pris depuis la sauvegarde, REPLACE effacerait celui-là sans rien
           dire : la ligne est ignorée, le fichier ne supprime jamais un
           compte. */
        if (table === 'users' && chunk.length) {
          const mails = chunk.map((r) => (r && typeof r === 'object' ? String(r.email || '').trim().toLowerCase() : '')).filter(Boolean);
          if (mails.length) {
            const taken = {};
            try {
              const q = await env.DB.prepare(`SELECT id, email FROM users WHERE email IN (${mails.map(() => '?').join(',')}) AND COALESCE(deleted, 0) = 0`).bind(...mails).all();
              for (const x of q.results || []) taken[String(x.email || '').trim().toLowerCase()] = String(x.id || '');
            } catch { /* lecture refusée : on reprend le fichier tel quel */ }
            chunk = chunk.filter((r) => {
              const mail = String(r.email || '').trim().toLowerCase();
              const owner = mail ? taken[mail] : '';
              if (owner && owner !== String(r.id || '')) {
                errors.push(`users: e-mail ${mail} déjà pris, ligne ignorée`);
                return false;
              }
              return true;
            });
          }
          /* Un compte supprimé (corbeille) ne doit pas être ressuscité par un
             fichier : la ligne est ignorée, la restauration passe par
             « Rétablir » pour laisser une trace dans le journal. */
          try {
            const ids = chunk.map((r) => String(r && r.id || '').trim()).filter(Boolean);
            if (ids.length) {
              const del = await env.DB.prepare(`SELECT id, email FROM users WHERE id IN (${ids.map(() => '?').join(',')}) AND COALESCE(deleted, 0) = 1`).bind(...ids).all();
              const deletedIds = new Set((del.results || []).map((x) => String(x.id || '')));
              const deletedMails = new Set((del.results || []).map((x) => String(x.email || '').trim().toLowerCase()).filter(Boolean));
              chunk = chunk.filter((r) => {
                const rid = String(r && r.id || '').trim();
                const rmail = String(r && r.email || '').trim().toLowerCase();
                if (deletedIds.has(rid) || (rmail && deletedMails.has(rmail))) {
                  errors.push(`users: compte ${rid || rmail} supprimé, ligne ignorée (utiliser « Rétablir »)`);
                  return false;
                }
                return true;
              });
            }
          } catch { /* en cas de doute, on laisse passer */ }
        }
        const stmts = [];
        for (const row of chunk) {
          if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
          /* Les noms de colonnes viennent du fichier : un identifiant simple
             seulement, jamais de SQL recopié tel quel. */
          const cols = Object.keys(row).filter((c) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(c) && !(table === 'users' && (c === 'deleted' || c === 'deleted_at')));
          if (!cols.length) continue;
          stmts.push(env.DB.prepare(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
            .bind(...cols.map((c) => cell(row[c]))));
        }
        if (!stmts.length) continue;
        try {
          await env.DB.batch(stmts);
          restored[table] += stmts.length;
        } catch (e) {
          /* Une ligne incompatible (colonne absente de cette base) ne jette pas
             le reste : on s'arrête sur ce lot et on le dit. */
          errors.push(`${table}: ${String((e && e.message) || e).slice(0, 120)}`);
          break;
        }
      }
    }
    await adminLog(env, admin.email, 'restore', 'sauvegarde', Object.entries(restored).map(([t, n]) => `${t} ${n}`).join(' · ') || 'aucune ligne');
    dropHealthCache();
    return json({ ok: true, restored, errors });
  }

  /* Pré-contrôle des collisions d'e-mail pour la restauration : liste les
     adresses déjà présentes, pour que la page Santé puisse les signaler
     avant l'envoi plutôt qu'après. Lecture seule, session admin requise. */
  if (path === '/api/admin/users/emails' && request.method === 'GET') {
    const admin = await adminSession(request, env);
    if (!admin) return json({ error: 'unauthorized' }, 401);
    try {
      const r = await env.DB.prepare('SELECT email FROM users WHERE COALESCE(deleted, 0) = 0').all();
      const emails = (r.results || []).map((x) => String(x.email || '').trim().toLowerCase()).filter(Boolean);
      return json({ emails });
    } catch {
      return json({ emails: [] });
    }
  }

  /* Liste des comptes (boutiques) pour l'administration : id, libellé et nom
     de boutique. Sert à la suppression depuis Santé. */
  if (path === '/api/admin/users' && request.method === 'GET') {
    const admin = await adminSession(request, env);
    if (!admin) return json({ error: 'unauthorized' }, 401);
    const showDeleted = url.searchParams.get('deleted') === '1';
    try {
      const r = await env.DB.prepare('SELECT u.id, u.email, u.phone, u.deleted, u.deleted_at, s.json FROM users u LEFT JOIN state s ON s.user_id = u.id').all();
      const list = (r.results || [])
        .filter((x) => showDeleted ? Number(x.deleted || 0) === 1 : Number(x.deleted || 0) === 0)
        .map((x) => {
        let shop = '';
        try { const s = JSON.parse(String(x.json || '{}')); if (s && s.shop) shop = String(s.shop); } catch {}
        const who = String(x.email || x.phone || x.id || '');
        const deletedAt = x.deleted_at ? Number(x.deleted_at) : null;
        /* Jours entiers restants avant l'effacement automatique : comptés ici,
           pour que l'administration affiche « effacée dans 30 jours » sans
           dépendre de l'heure du téléphone. Nul pour une boutique active. */
        const purgeIn = deletedAt && Number(x.deleted || 0) === 1
          ? Math.max(0, Math.ceil((deletedAt + DELETED_KEEP_DAYS * 86400000 - Date.now()) / 86400000))
          : null;
        return { id: String(x.id || ''), who, shop, label: shop && shop !== who ? `${shop} · ${who}` : who, deleted: Number(x.deleted || 0) === 1, deletedAt, purgeIn };
      });
      return json({ users: list });
    } catch {
      return json({ users: [] });
    }
  }

  /* Suppression d'une boutique depuis l'administration : le compte et tout ce
     qui lui appartient (état, documents, paiements, sessions, codes, journal)
     sont effacés. Les réglages du serveur et les autres comptes restent. */
  if (path === '/api/admin/delete-shop' && request.method === 'POST') {
    const admin = await adminSession(request, env);
    if (!admin) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    if (String(body.confirm || '').trim().toUpperCase() !== 'SUPPRIMER') return json({ error: 'confirm' }, 400);
    const id = String(body.id || '').trim();
    if (!id) return json({ error: 'id' }, 400);
    /* Vérifie que le compte existe et n'est pas déjà supprimé. */
    const target = await env.DB.prepare('SELECT id FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(id).first().catch(() => null);
    if (!target) return json({ error: 'notfound' }, 404);
    /* Suppression douce : on marque le compte, on ferme ses sessions, mais on
       garde ses données pour pouvoir le rétablir. Tout se fait dans un seul
       lot transactionnel ; le nombre de sessions fermées vient du lot lui-même,
       sans lecture préalable (pas de course). */
    let sessionCount = 0;
    try {
      const now = Date.now();
      /* Lot transactionnel complet : marquage + fermeture des sessions + entrée
         d'audit. Si l'une des instructions échoue, le lot entier est annulé
         (rollback automatique de D1). */
      const batch = await env.DB.batch([
        env.DB.prepare('UPDATE users SET deleted = 1, deleted_at = ? WHERE id = ? AND (SELECT COUNT(*) FROM users WHERE COALESCE(deleted, 0) = 0) > 1').bind(now, id),
        env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND COALESCE(deleted, 0) = 1)').bind(id, id),
        env.DB.prepare('INSERT INTO admin_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)').bind(now, String(admin.email || '—'), 'delete-shop', String(id).slice(0, 120), 'suppression douce · données conservées'),
      ]);
      if (!Array.isArray(batch) || batch.length !== 3) return json({ error: 'db' }, 500);
      const upd = batch[0];
      if (!upd || !upd.meta || !upd.meta.changes) return json({ error: 'last' }, 400);
      sessionCount = Number(batch[1]?.meta?.changes) || 0;
    } catch { return json({ error: 'db' }, 500); }
    const deleted = { users: 1, sessions: sessionCount };
    dropHealthCache();
    return json({ ok: true, deleted });
  }

  /* Rétablir une boutique supprimée : on la remet active et on rouvre la
     possibilité de se connecter. Les données n'avaient pas été effacées. */
  if (path === '/api/admin/restore-shop' && request.method === 'POST') {
    const admin = await adminSession(request, env);
    if (!admin) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    if (String(body.confirm || '').trim().toUpperCase() !== 'RESTAURER') return json({ error: 'confirm' }, 400);
    const id = String(body.id || '').trim();
    if (!id) return json({ error: 'id' }, 400);
    const target = await env.DB.prepare('SELECT id FROM users WHERE id = ? AND COALESCE(deleted, 0) = 1').bind(id).first().catch(() => null);
    if (!target) return json({ error: 'notfound' }, 404);
    try {
      await env.DB.prepare('UPDATE users SET deleted = 0, deleted_at = NULL WHERE id = ?').bind(id).run();
    } catch { return json({ error: 'db' }, 500); }
    await adminLog(env, admin.email, 'restore-shop', id, 'boutique rétablie');
    dropHealthCache();
    return json({ ok: true });
  }

  /* Purge : au-delà de treize mois, les paiements réglés et le journal
     s'effacent. Une demande encore en attente n'est jamais supprimée. */
  if (path === '/api/admin/purge' && request.method === 'POST') {
    const cutoff = Date.now() - 400 * 86400000;
    const a = await env.DB.prepare("DELETE FROM payments WHERE created < ? AND status <> 'pending'").bind(cutoff).run();
    const b = await env.DB.prepare('DELETE FROM admin_log WHERE at < ?').bind(cutoff).run();
    await env.DB.prepare("DELETE FROM app_config WHERE key LIKE 'payok:%' AND substr(key, 7) NOT IN (SELECT id FROM payments WHERE status = 'pending')").run().catch(() => {});
    const pays = Number((a.meta && a.meta.changes) || 0);
    const lines = Number((b.meta && b.meta.changes) || 0);
    await adminLog(env, admin.email, 'purge', null, `${pays} paiement(s) · ${lines} ligne(s) de journal`);
    return json({ ok: true, payments: pays, log: lines });
  }

  /* Purge manuelle des verrous et compteurs périmés : l'entretien quotidien
     s'en charge déjà, mais après une vague d'essais on veut l'écran Santé
     propre tout de suite, sans attendre la prochaine requête. */
  if (path === '/api/admin/purge-locks' && request.method === 'POST') {
    const now = Date.now();
    const clean = async (sql, ...args) => {
      try {
        const r = await env.DB.prepare(sql).bind(...args).run();
        return Number((r.meta && r.meta.changes) || 0);
      } catch { return 0; }
    };
    const locks = await clean('DELETE FROM login_locks WHERE until < ? OR last < ?', now, now - 7 * 86400000);
    const bans = await clean('DELETE FROM ip_bans WHERE until < ?', now);
    const challenges = await clean('DELETE FROM login_challenges WHERE expires < ?', now);
    const throttle = await clean('DELETE FROM throttle WHERE reset < ?', now);
    const total = locks + bans + challenges + throttle;
    await adminLog(env, admin.email, 'purge-locks', null, `${total} ligne(s) · ${locks} verrou(s)`);
    dropHealthCache();
    return json({ ok: true, locks, bans, challenges, throttle, total });
  }

  /* Purge définitive des boutiques supprimées : les comptes marqués supprimés
     depuis `days` jours et tout ce qui leur appartient sont effacés pour de
     bon. « 0 jour » purge tout de suite ; l'entretien quotidien fait de même
     après trente jours, sans geste de l'administration. */
  if (path === '/api/admin/purge-deleted' && request.method === 'POST') {
    const admin = await adminSession(request, env);
    if (!admin) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    if (String(body.confirm || '').trim().toUpperCase() !== 'PURGER') return json({ error: 'confirm' }, 400);
    /* Un délai absent ou vide vaut trente jours : une purge ne part jamais
       par accident sur une demande incomplète. */
    const raw = String(body.days ?? '').trim();
    const asked = raw === '' ? DELETED_KEEP_DAYS : Number(raw);
    const days = Math.max(0, Math.min(365, Number.isFinite(asked) ? Math.round(asked) : DELETED_KEEP_DAYS));
    /* « 0 jour » veut dire tout de suite ; une minute de marge évite qu'une
       boutique supprimée à la même milliseconde échappe à la purge. */
    const cutoff = days ? Date.now() - days * 86400000 : Date.now() + 60000;
    const result = await purgeDeletedShops(env, cutoff);
    if (!result) return json({ error: 'db' }, 500);
    await adminLog(env, admin.email, 'purge-deleted', null, `${result.purged} boutique(s) purgée(s) (>${days} j)`);
    /* Un lot refusé laisse une ligne au journal, et l'administration le voit
       dans la réponse : une purge à moitié faite ne passe pas pour finie. */
    if (result.failed.length) await adminLog(env, admin.email, 'purge-failed', null, `${result.failed.length} non purgée(s) : ${logNames(result.failed)}`);
    dropHealthCache();
    return json({ ok: true, purged: result.purged, failed: result.failed, days });
  }

  /* Réessai de la purge : relance tout de suite l'entretien des boutiques
     supprimées depuis plus de trente jours, sans attendre le lendemain. Aucune
     liste d'identifiants n'est gardée : le seuil fait le tri, donc une
     suppression récente reste rétablissable. Un lot refusé est nommé, comme
     pendant l'entretien. */
  if (path === '/api/admin/purge-retry' && request.method === 'POST') {
    const admin = await adminSession(request, env);
    if (!admin) return json({ error: 'unauthorized' }, 401);
    const body = await readBody(request);
    if (String(body.confirm || '').trim().toUpperCase() !== 'PURGER') return json({ error: 'confirm' }, 400);
    const cutoff = Date.now() - DELETED_KEEP_DAYS * 86400000;
    const result = await purgeDeletedShops(env, cutoff);
    if (!result) return json({ error: 'db' }, 500);
    const due = result.purged + result.failed.length;
    await adminLog(env, admin.email, 'purge-retry', null, `${result.purged} boutique(s) effacée(s) · ${result.failed.length} échec(s)`);
    if (result.failed.length) await adminLog(env, admin.email, 'purge-failed', null, `${result.failed.length} non purgée(s) : ${logNames(result.failed)}`);
    dropHealthCache();
    return json({ ok: true, purged: result.purged, failed: result.failed, due });
  }

  /* État de santé de la base : ce que le tableau de bord ne montre pas —
     sessions ouvertes, identifiants bloqués, dernière purge, place prise.
     Lecture seule. Les identifiants bloqués s'affichent en clair pour que
     l'administrateur sache qui débloquer ; c'est une page interne. */
  if (path === '/api/admin/health' && request.method === 'GET') {
    const now = Date.now();
    /* « Actualiser » ajoute ?fresh=1 : après un geste, on veut la valeur juste,
       pas celle d'il y a neuf secondes. */
    const force = url.searchParams.has('fresh');
    if (!force && healthCache.body && now - healthCache.at < HEALTH_CACHE_MS) return json(healthCache.body);
    /* Tout le tableau part en un seul voyage vers la base : vingt-huit
       requêtes séparées faisaient vingt-huit allers-retours à chaque
       affichage de la page Santé, pour les mêmes compteurs. Les trois
       lectures de security_log et les deux de visits se fondent en une
       chacune : deux cents lignes lues en moins par affichage. */
    const tables = ['users', 'sessions', 'state', 'state_history', 'security_log', 'admin_log', 'payments', 'throttle', 'login_locks', 'public_docs', 'installs', 'visits'];
    const since30 = new Date(now - 29 * 86400000).toISOString().slice(0, 10);
    const stmts = [];
    const idx = {};
    const add = (name, sql, ...args) => {
      idx[name] = stmts.length;
      const st = env.DB.prepare(sql);
      stmts.push(args.length ? st.bind(...args) : st);
    };
    for (const table of tables) add('count:' + table, table === 'users' ? `SELECT COUNT(*) AS n FROM users WHERE COALESCE(deleted, 0) = 0` : `SELECT COUNT(*) AS n FROM ${table}`);
    add('stateBytes', 'SELECT COALESCE(SUM(length(json)), 0) AS n FROM state');
    add('historyBytes', 'SELECT COALESCE(SUM(length(json)), 0) AS n FROM state_history');
    add('sessions', 'SELECT COUNT(*) AS n, COALESCE(MIN(created), 0) AS oldest FROM sessions WHERE expires > ?', now);
    add('log', "SELECT date(at / 1000, 'unixepoch') AS day, action, COUNT(*) AS n FROM security_log WHERE at > ? AND action IN ('login','login-fail','totp-fail') GROUP BY day, action", now - 29 * 86400000);
    add('visitDays', 'SELECT day, SUM(hits) AS n FROM visits WHERE day >= ? GROUP BY day ORDER BY day', since30);
    add('visitTop', 'SELECT path, SUM(hits) AS n FROM visits WHERE day >= ? GROUP BY path ORDER BY n DESC LIMIT 5', since30);
    add('config', "SELECT key, value FROM app_config WHERE key IN ('purgeAt', 'adminCodeRotatedAt', 'backupAt')");
    add('biggest', "SELECT length(json) AS n, COALESCE(json_extract(json,'$.shop'), '') AS shop FROM state ORDER BY n DESC LIMIT 1");
    add('locks', 'SELECT who, fails, until FROM login_locks WHERE until > ? ORDER BY until DESC LIMIT 10', now);
    add('bans', 'SELECT ip, until, note, actor FROM ip_bans WHERE until > ? ORDER BY until DESC LIMIT 50', now);
    add('blocked', 'SELECT key, reset FROM throttle WHERE reset > ? ORDER BY reset DESC LIMIT 50', now);
    /* Dépassements et rapports CSP gardés au journal : ils survivent à la fin
       de la fenêtre de refus, là où la ligne de throttle disparaît. */
    add('limitAlerts', "SELECT at, target, detail FROM admin_log WHERE action = 'api-limit' AND at > ? ORDER BY at DESC LIMIT 10", now - 7 * 86400000);
    add('cspReports', "SELECT at, target, detail FROM admin_log WHERE action = 'csp-report' AND at > ? ORDER BY at DESC LIMIT 10", now - 7 * 86400000);
    let out = [];
    try { out = await env.DB.batch(stmts); } catch { out = []; }
    /* Une base qui refuse le lot ne vide pas l'écran : les compteurs restent à
       zéro, le reste du tableau s'affiche quand même. */
    const read = (name) => {
      const r = out[idx[name]];
      return r && Array.isArray(r.results) ? r.results : [];
    };
    const row = (name) => read(name)[0] || {};
    const counts = {};
    for (const table of tables) counts[table] = Number(row('count:' + table).n) || 0;
    const cfgRows = read('config');
    const cfgValue = (key) => {
      const found = cfgRows.find((x) => String(x.key) === String(key));
      return found ? String(found.value || '') : '';
    };
    /* Trente derniers jours : connexions réussies par jour, échecs de mot de
       passe et de code 2FA, et la plus grosse boutique. Le journal de sécurité
       garde cent lignes par compte : c'est un échantillon récent, honnête
       pour une courbe, pas un compteur comptable. */
    const DAY = 86400000;
    const byLoginDay = new Map();
    for (let i = 29; i >= 0; i -= 1) byLoginDay.set(new Date(now - i * DAY).toISOString().slice(0, 10), 0);
    let ok30 = 0;
    let fail30 = 0;
    for (const r of read('log')) {
      const n = Number(r.n) || 0;
      if (r.action === 'login') {
        ok30 += n;
        const key = String(r.day || '');
        if (byLoginDay.has(key)) byLoginDay.set(key, byLoginDay.get(key) + n);
      } else {
        fail30 += n;
      }
    }
    const bigRow = row('biggest');
    const lockRows = { results: read('locks') };
    const banRows = { results: read('bans') };
    const blockRows = read('blocked');
    /* Audience : compteurs agrégés des pages publiques, sans visiteur
       identifiable. Trente jours pour la tendance, et le détail du jour. */
    const today = new Date(now).toISOString().slice(0, 10);
    const visitDays = { results: read('visitDays') };
    const visitTop = { results: read('visitTop') };
    const visitsToday = (read('visitDays').find((r) => String(r.day) === today) || {}).n;
    const visits30 = read('visitDays').reduce((a, r) => a + (Number(r.n) || 0), 0);
    const body = {
      counts: {
        ...counts,
        sessionsActive: Number(row('sessions').n) || 0,
        stateBytes: Number(row('stateBytes').n) || 0,
        historyBytes: Number(row('historyBytes').n) || 0,
        oldestSession: Number(row('sessions').oldest) || 0,
      },
      locks: (lockRows.results || []).map((r) => ({ who: String(r.who || ''), fails: Number(r.fails) || 0, until: Number(r.until) || 0 })),
      bans: (banRows.results || []).map((r) => ({ ip: String(r.ip || ''), until: Number(r.until) || 0, note: r.note ? String(r.note) : '', actor: r.actor ? String(r.actor) : '' })),
      /* Adresses ralenties par le plafond d'API ou par un compteur d'essais :
         l'écran doit les nommer, avec de quoi bloquer franchement. Seule une
         adresse complète porte le bouton ; une clé de compte ne le propose pas. */
      blocked: blockRows.map((r) => {
        const key = String(r.key || '');
        const cut = key.indexOf(':');
        const scope = cut > 0 ? key.slice(0, cut) : key;
        const rest = cut > 0 ? key.slice(cut + 1) : '';
        return { scope, ip: IP_RE.test(rest) ? rest : '', until: Number(r.reset) || 0 };
      }),
      /* Trente jours : une barre par jour, le taux d'échec et la plus grosse
         boutique. */
      logins: [...byLoginDay.entries()].map(([day, n]) => ({ day, n })),
      loginStats: { ok: ok30, fail: fail30, rate: loginFailRate(ok30, fail30) },
      biggest: { shop: String((bigRow && bigRow.shop) || ''), bytes: Number(bigRow && bigRow.n) || 0 },
      purgeAt: Number(cfgValue('purgeAt')) || 0,
      backupAt: Number(cfgValue('backupAt')) || 0,
      codeRotatedAt: Number(cfgValue('adminCodeRotatedAt')) || 0,
      mail: !!env.RESEND_API_KEY,
      mailFrom: env.MAIL_FROM ? String(env.MAIL_FROM) : '',
      sms: smsReady(env),
      sessionMaxDays: SESSION_MAX_DAYS,
      visits: {
        today: visitsToday,
        total: visits30,
        days: (visitDays.results || []).map((r) => ({ day: String(r.day || ''), n: Number(r.n) || 0 })),
        top: (visitTop.results || []).map((r) => ({ path: String(r.path || ''), n: Number(r.n) || 0 })),
      },
      limitAlerts: read('limitAlerts').map((r) => ({ at: Number(r.at) || 0, who: String(r.target || ''), detail: String(r.detail || '') })),
      cspReports: read('cspReports').map((r) => ({ at: Number(r.at) || 0, doc: String(r.target || ''), detail: String(r.detail || '') })),
    };
    healthCache = { at: Date.now(), body };
    return json(body);
  }

  /* Liste noire d'adresses réseau : lecture, ajout et levée. Chaque blocage
     porte une durée ; rien n'est éternel et rien ne touche aux sessions déjà
     ouvertes. */
  if (path === '/api/admin/ip-bans' && request.method === 'GET') {
    const rows = await env.DB.prepare('SELECT ip, until, note, actor FROM ip_bans WHERE until > ? ORDER BY until DESC LIMIT 50').bind(Date.now()).all().catch(() => ({ results: [] }));
    return json({
      bans: (rows.results || []).map((r) => ({
        ip: String(r.ip || ''), until: Number(r.until) || 0,
        note: r.note ? String(r.note) : '', actor: r.actor ? String(r.actor) : '',
      })),
    });
  }

  if (path === '/api/admin/ip-bans' && request.method === 'POST') {
    const body = await readBody(request);
    const ip = String(body.ip || '').trim();
    if (!IP_RE.test(ip)) return json({ error: 'ip' }, 400);
    const hours = Math.min(720, Math.max(1, Math.round(Number(body.hours) || 24)));
    const note = String(body.note || '').trim().slice(0, 120);
    const until = Date.now() + hours * 3600000;
    await env.DB.prepare(
      'INSERT INTO ip_bans (ip, until, note, actor, created) VALUES (?, ?, ?, ?, ?) ON CONFLICT(ip) DO UPDATE SET until = excluded.until, note = excluded.note, actor = excluded.actor',
    ).bind(ip, until, note || null, admin.email, Date.now()).run();
    await adminLog(env, admin.email, 'ban', ip, `connexions refusées ${hours} h${note ? ' · ' + note : ''}`);
    dropHealthCache();
    return json({ ok: true, ip, until });
  }

  if (path === '/api/admin/ip-bans' && request.method === 'DELETE') {
    const body = await readBody(request);
    const ip = String(body.ip || '').trim();
    if (!IP_RE.test(ip)) return json({ error: 'ip' }, 400);
    const r = await env.DB.prepare('DELETE FROM ip_bans WHERE ip = ?').bind(ip).run();
    await adminLog(env, admin.email, 'unban', ip, 'blocage levé');
    dropHealthCache();
    return json({ ok: true, removed: (r.meta && r.meta.changes) || 0 });
  }

  /* Essai d'e-mail : le seul moyen de vérifier RESEND_API_KEY et MAIL_FROM
     sans attendre qu'un commerçant perde son mot de passe. */
  if (path === '/api/admin/mail-test' && request.method === 'POST') {
    if (!admin) return json({ error: 'forbidden' }, 403);
    if (!env.RESEND_API_KEY) return json({ error: 'mail' }, 503);
    if (await blocked(env, 'admm:' + admin.email, 5)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'admm:' + admin.email, 5, 60 * 60000);
    const body = await readBody(request);
    const to = String(body.to || '').trim().toLowerCase();
    if (!validEmail(to)) return json({ error: 'email' }, 400);
    const sent = await sendTextMail(env, to, 'Assistant Commercial : essai d’envoi',
      "Ce message confirme que l'envoi d'e-mails est branché. Les codes de réinitialisation, les rappels Premium et les reçus de paiement partiront par ce canal.");
    await adminLog(env, admin.email, 'config', 'e-mail', sent ? 'essai réussi' : 'essai échoué');
    return json({ ok: sent }, sent ? 200 : 502);
  }

  /* D'où viennent les installations : agregat par canal, sans aucune donnée
     personnelle. Sert à juger un flyer ou une radio, pas à suivre les gens. */
  if (path === '/api/installs' && request.method === 'GET') {
    const rows = await env.DB.prepare('SELECT src, SUM(hits) AS n FROM installs GROUP BY src ORDER BY n DESC LIMIT 20').all();
    return json({ sources: (rows.results || []).map((r) => ({ src: String(r.src), n: Number(r.n) || 0 })) });
  }

  /* Parrainage : un code court par boutique, créé ici la première fois, et le
     nombre de commerçants installés par son lien. Aucun nom, aucun compte
     n'est renvoyé : le parrain voit seulement combien sont venus. */
  if (path === '/api/referral' && request.method === 'GET') {
    const owner = dataOwner(user);
    const row = await env.DB.prepare('SELECT ref_code FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(owner).first();
    let code = row ? String(row.ref_code || '') : '';
    for (let i = 0; i < 6 && !code; i += 1) {
      const tryCode = newRefCode();
      const taken = await env.DB.prepare('SELECT id FROM users WHERE ref_code = ? AND COALESCE(deleted, 0) = 0').bind(tryCode).first();
      if (taken) continue;
      await env.DB.prepare('UPDATE users SET ref_code = ? WHERE id = ?').bind(tryCode, owner).run();
      code = tryCode;
    }
    if (!code) return json({ error: 'server' }, 500);
    const n = await env.DB.prepare('SELECT COALESCE(SUM(hits), 0) AS n FROM installs WHERE src = ?').bind(refSrc(code)).first();
    return json({ code, count: Number(n && n.n) || 0 });
  }

  /* Activation Premium par code : réservée au patron (un vendeur ne modifie
     pas l'abonnement de la boutique), un code ne sert qu'une fois, et deux
     essais simultanés ne peuvent pas ouvrir deux fois le même mois. */
  if (path === '/api/premium/redeem' && request.method === 'POST') {
    if (user.ownerId) return json({ error: 'owner' }, 403);
    if (await blocked(env, 'redeem:' + user.id, 10)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'redeem:' + user.id, 10, 15 * 60000);
    const body = await readBody(request);
    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) return json({ error: 'code' }, 404);
    const found = await env.DB.prepare('SELECT months, expires, for_user FROM premium_codes WHERE code = ? AND used = 0').bind(code).first();
    if (!found) return json({ error: 'code' }, 404);
    if (codeExpired(found.expires)) return json({ error: 'expired' }, 410);
    /* Code nominatif : il ne sert qu'à la boutique pour laquelle il a été créé,
       même si quelqu'un d'autre l'a lu par-dessus une épaule. */
    if (found.for_user && found.for_user !== user.id) return json({ error: 'other' }, 403);
    const months = Math.max(1, Math.min(12, Number(found.months) || 1));
    const take = await env.DB.prepare('UPDATE premium_codes SET used = 1, used_by = ?, used_at = ? WHERE code = ? AND used = 0')
      .bind(user.id, Date.now(), code).run();
    if (!take.meta || !take.meta.changes) return json({ error: 'code' }, 404);
    /* MAX(...) en SQL : deux codes saisis en même temps s'additionnent au lieu
       de s'écraser. */
    await env.DB.prepare('UPDATE users SET premium_until = MAX(?, COALESCE(premium_until, 0)) + ?, premium_reminded = 0 WHERE id = ?')
      .bind(Date.now(), months * PREMIUM_MONTH_MS, user.id).run();
    const fresh = await env.DB.prepare('SELECT premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    const until = Number(fresh && fresh.premium_until) || 0;
    await adminLog(env, 'code', 'redeem', user.email || user.phone || user.id, `${months} mois · ${code}`);
    return json({ ok: true, months, premiumUntil: until, user: publicUser({ ...user, premiumUntil: until }) });
  }

  /* Paiement Wave / Orange Money : le serveur donne une référence que le
     commerçant écrit dans son transfert. L'admin valide, le mois s'ouvre.
     Aucun montant n'est cru sur parole : c'est le numéro du support qui
     encaisse, et la validation se fait à la main. */
  if (path === '/api/premium/request' && request.method === 'POST') {
    if (user.ownerId) return json({ error: 'owner' }, 403);
    const cfg = await readConfig(env);
    if (!cfg.priceMonth) return json({ error: 'price' }, 400);
    const body = await readBody(request);
    const months = Math.max(1, Math.min(12, Math.round(Number(body.months) || 1)));
    const method = body.method === 'om' ? 'om' : body.method === 'wave' ? 'wave' : '';
    if (!method) return json({ error: 'method' }, 400);
    if (method === 'wave' && !cfg.payWave) return json({ error: 'method' }, 400);
    if (method === 'om' && !cfg.payOm) return json({ error: 'method' }, 400);
    if (await blocked(env, 'pay:' + user.id, 10)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'pay:' + user.id, 10, 60 * 60000);
    /* Une seule demande en attente par formule et par moyen : un double clic
       ne crée pas deux lignes à valider. */
    const existing = await env.DB.prepare(
      "SELECT id, ref, amount, months FROM payments WHERE user_id = ? AND status = 'pending' AND method = ? AND months = ? AND created > ? ORDER BY created DESC LIMIT 1",
    ).bind(user.id, method, months, Date.now() - 86400000).first();
    if (existing) {
      return json({
        id: String(existing.id), ref: String(existing.ref), amount: Number(existing.amount) || 0, months,
        method, number: method === 'wave' ? cfg.payWave : cfg.payOm, supportWa: cfg.supportWa,
      });
    }
    const id = crypto.randomUUID();
    const ref = 'AC-' + newRefCode();
    const amount = cfg.priceMonth * months;
    await env.DB.prepare('INSERT INTO payments (id, ref, user_id, months, amount, method, status, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, ref, user.id, months, amount, method, 'pending', Date.now()).run();
    await adminLog(env, 'boutique', 'pay-request', user.email || user.phone || user.id, `${months} mois · ${method} · ${ref}`);
    return json({ id, ref, amount, months, method, number: method === 'wave' ? cfg.payWave : cfg.payOm, supportWa: cfg.supportWa });
  }

  /* Demande en attente côté commerçant : il voit sa référence et peut
     l'annuler s'il s'est trompé de moyen ou de durée. */
  if (path === '/api/premium/request' && request.method === 'GET') {
    /* Une demande trop vieille disparaît, une qui va expirer est signalée. */
    await sweepPayments(env);
    const row = await env.DB.prepare(
      "SELECT id, ref, months, amount, method, created FROM payments WHERE user_id = ? AND status = 'pending' ORDER BY created DESC LIMIT 1",
    ).bind(user.id).first();
    const cfg = await readConfig(env);
    if (!row) return json({ pending: null, supportWa: cfg.supportWa });
    return json({
      pending: {
        id: String(row.id), ref: String(row.ref), months: Number(row.months) || 1,
        amount: Number(row.amount) || 0, method: String(row.method || ''),
        created: Number(row.created) || 0,
        number: row.method === 'wave' ? cfg.payWave : cfg.payOm,
      },
      supportWa: cfg.supportWa,
    });
  }

  if (path === '/api/premium/request/cancel' && request.method === 'POST') {
    const body = await readBody(request);
    const id = String(body.id || '');
    const row = await env.DB.prepare("SELECT id, ref FROM payments WHERE id = ? AND user_id = ? AND status = 'pending'")
      .bind(id, user.id).first();
    if (!row) return json({ error: 'notfound' }, 404);
    const done = await env.DB.prepare("UPDATE payments SET status = 'cancelled', note = 'annulée par la boutique' WHERE id = ? AND status = 'pending'").bind(row.id).run();
    if (!done.meta || !done.meta.changes) return json({ error: 'notfound' }, 404);
    await adminLog(env, 'boutique', 'request-cancel', user.email || user.phone || user.id, String(row.ref));
    return json({ ok: true });
  }

  /* Carte bancaire : Stripe ouvre sa page de paiement, le webhook confirme.
     Sans clé, l'écran propose les autres moyens plutôt qu'un bouton mort. */
  if (path === '/api/stripe/checkout' && request.method === 'POST') {
    if (user.ownerId) return json({ error: 'owner' }, 403);
    if (!env.STRIPE_SECRET_KEY) return json({ error: 'card' }, 503);
    if (await blocked(env, 'checkout:' + user.id, 10)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'checkout:' + user.id, 10, 60 * 60000);
    const cfg = await readConfig(env);
    if (!cfg.priceMonth) return json({ error: 'price' }, 400);
    const body = await readBody(request);
    const months = Math.max(1, Math.min(12, Math.round(Number(body.months) || 1)));
    const session = await stripeCheckout(env, await officialBase(env, url), months, cfg.priceMonth * months, user.id);
    if (!session) return json({ error: 'card' }, 502);
    return json({ url: session.url });
  }

  /* Le QR d'un document ouvre la facture chez le client. Le serveur garde une
     copie figée de ce qui a été imprimé, identifiée par un jeton stable par
     numéro : un lien déjà envoyé montre toujours la même facture. */
  if (path === '/api/doc/publish' && request.method === 'POST') {
    const body = await readBody(request);
    const number = String(body.number || '').trim();
    if (!DOC_NUMBER.test(number)) return json({ error: 'number' }, 400);
    if (!body.snapshot || typeof body.snapshot !== 'object') return json({ error: 'snapshot' }, 400);
    const snap = JSON.stringify(body.snapshot);
    if (snap.length > 20000) return json({ error: 'snapshot' }, 400);
    if (await blocked(env, 'publish:' + user.id, 120)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'publish:' + user.id, 120, 60 * 60000);
    const token = (await sha256(dataOwner(user) + ':' + number)).slice(0, 24);
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO public_docs (token, user_id, number, json, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, number = excluded.number, json = excluded.json, updated = excluded.updated',
      ).bind(token, dataOwner(user), number, snap, Date.now()),
      /* Un lien de facture ne sert qu'au client du moment : on jette les copies
         que plus personne n'ouvre, sinon la base grossit sans fin. */
      env.DB.prepare('DELETE FROM public_docs WHERE updated < ?').bind(Date.now() - 400 * 86400000),
    ]);
    return json({ token, url: `${await officialBase(env, url)}/f/${token}` });
  }

  if (path === '/api/password' && request.method === 'POST') {
    /* Dix essais par heure : sans plafond, un mot de passe actuel volé se
       devine par force brute, et chaque essai coûte cher au serveur. */
    if (await blocked(env, 'password:' + user.id, 10)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    const current = String(body.current || '');
    const password = String(body.password || '');
    if (!validPass(password)) return json({ error: 'password' }, 400);
    await tooMany(env, 'password:' + user.id, 10, 60 * 60000);
    const row = await env.DB.prepare('SELECT pass, salt FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    if (!row) return json({ error: 'auth' }, 401);
    if (!same(await pbkdf2(current, row.salt), row.pass)) return json({ error: 'current' }, 401);
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const pass = await pbkdf2(password, salt);
    const token = cookieOf(request, 'ac_session');
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET pass = ?, salt = ? WHERE id = ?').bind(pass, salt, user.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').bind(user.id, token ? await sha256(token) : ''),
    ]);
    await secLog(env, user.id, 'password', 'autres sessions fermées');
    return json({ ok: true });
  }

  /* ---------------- double authentification du commerçant ---------------- */
  /* Trois étapes : préparer un secret (mot de passe redemandé), le confirmer
     avec un premier code à six chiffres, puis le retirer. Chaque action est
     plafonnée : un mot de passe volé ne doit pas pouvoir balayer les codes. */
  if (path === '/api/totp/start' && request.method === 'POST') {
    if (user.totp) return json({ error: 'on' }, 409);
    if (await blocked(env, 'totp:' + user.id, 10)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    await tooMany(env, 'totp:' + user.id, 10, 60 * 60000);
    const row = await env.DB.prepare('SELECT pass, salt FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    if (!row || !same(await pbkdf2(String(body.current || ''), row.salt), row.pass)) {
      return json({ error: 'current' }, 401);
    }
    const secret = newTotpSecret();
    await env.DB.prepare('UPDATE users SET totp_secret = ?, totp_on = 0, totp_last = 0 WHERE id = ?')
      .bind(secret, user.id).run();
    return json({ secret, otpauth: totpUri(user.email || user.phone || '', secret) });
  }

  if (path === '/api/totp/enable' && request.method === 'POST') {
    if (user.totp) return json({ error: 'on' }, 409);
    if (await blocked(env, 'totp:' + user.id, 10)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    const row = await env.DB.prepare('SELECT totp_secret, totp_last FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    if (!row || !row.totp_secret) return json({ error: 'start' }, 400);
    const counter = await totpMatch(row.totp_secret, body.code, Date.now());
    if (counter === null || counter <= Number(row.totp_last || 0)) {
      await tooMany(env, 'totp:' + user.id, 10, 60 * 60000);
      return json({ error: 'code' }, 400);
    }
    await env.DB.prepare('UPDATE users SET totp_on = 1, totp_last = ? WHERE id = ?').bind(counter, user.id).run();
    /* Huit codes de secours, montrés une seule fois : le téléphone perdu ne
       ferme pas la boutique pour de bon. */
    const codes = await issueUserBackupCodes(env, user.id);
    await secLog(env, user.id, 'totp-on', '8 codes de secours');
    return json({ ok: true, codes });
  }

  if (path === '/api/totp/disable' && request.method === 'POST') {
    if (await blocked(env, 'totp:' + user.id, 10)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    await tooMany(env, 'totp:' + user.id, 10, 60 * 60000);
    const row = await env.DB.prepare('SELECT pass, salt, totp_secret, totp_on, totp_last FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    if (!row || !same(await pbkdf2(String(body.current || ''), row.salt), row.pass)) {
      return json({ error: 'current' }, 401);
    }
    /* Une session laissée ouverte ne suffit pas : il faut aussi le code du
       téléphone, sinon un appareil emprunté retirerait la serrure. */
    if (Number(row.totp_on)) {
      let second = false;
      const counter = await totpMatch(row.totp_secret, body.code, Date.now());
      if (counter !== null && counter > Number(row.totp_last || 0)) second = true;
      if (!second) second = await useUserBackupCode(env, user.id, body.code);
      if (!second) return json({ error: 'code' }, 401);
    }
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET totp_secret = NULL, totp_on = 0, totp_last = 0 WHERE id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM app_config WHERE key = ?').bind(userBackupKey(user.id)),
    ]);
    await secLog(env, user.id, 'totp-off', 'par le commerçant');
    return json({ ok: true });
  }

  if (path === '/api/email' && request.method === 'POST') {
    if (await blocked(env, 'email:' + user.id, 10)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    const email = String(body.email || '').trim().toLowerCase();
    if (!validEmail(email)) return json({ error: 'email' }, 400);
    /* Attacher une adresse, c'est ouvrir la récupération du compte : on
       redemande le mot de passe. Sans cela, une session volée (téléphone
       emprunté, poste laissé ouvert) devenait un compte définitivement volé,
       par un simple « mot de passe oublié » sur la nouvelle adresse. */
    const row = await env.DB.prepare('SELECT pass, salt FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    if (!row || !same(await pbkdf2(String(body.current || ''), row.salt), row.pass)) {
      await tooMany(env, 'email:' + user.id, 10, 60 * 60000);
      return json({ error: 'current' }, 401);
    }
    const taken = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND COALESCE(deleted, 0) = 0').bind(email).first();
    if (taken && taken.id !== user.id) return json({ error: 'exists' }, 409);
    await tooMany(env, 'email:' + user.id, 10, 60 * 60000);
    await env.DB.prepare('UPDATE users SET email = ? WHERE id = ?').bind(email, user.id).run();
    await secLog(env, user.id, 'email', 'adresse ajoutée');
    return json({ ok: true, user: publicUser({ ...user, email }) });
  }

  /* Nom affiché dans le journal : choisi par chaque compte, jamais deviné. */
  if (path === '/api/name' && request.method === 'POST') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: 'auth' }, 401);
    const body = await readBody(request);
    const name = String(body.name || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (name.length < 2) return json({ error: 'name' }, 400);
    await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, user.id).run();
    return json({ ok: true, user: publicUser({ ...user, name }) });
  }

  /* Journal de sécurité : le sien, et pour un patron celui de son équipe. Une
     ligne dit l'action, un court repère et quand ; jamais un secret. */
  if (path === '/api/security' && request.method === 'GET') {
    if (!user) return json({ error: 'auth' }, 401);
    const ids = [user.id];
    if (!user.ownerId) {
      const team = await env.DB.prepare('SELECT id FROM users WHERE owner_id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).all();
      for (const r of team.results || []) ids.push(String(r.id));
    }
    const marks = ids.map(() => '?').join(',');
    const rows = await env.DB.prepare(
      `SELECT s.user_id, s.at, s.action, s.detail, u.email, u.phone, u.name
       FROM security_log s JOIN users u ON u.id = s.user_id
       WHERE s.user_id IN (${marks}) ORDER BY s.id DESC LIMIT 80`,
    ).bind(...ids).all();
    return json({
      entries: (rows.results || []).map((r) => ({
        at: Number(r.at) || 0, action: String(r.action || ''), detail: r.detail ? String(r.detail) : '',
        self: String(r.user_id) === String(user.id),
        who: r.name || r.email || r.phone || String(r.user_id),
      })),
    });
  }

  /* Compte protégé : fenêtre glissante de sept jours au lieu de trente. Le
     choix prend effet tout de suite sur les prochaines ouvertures, et la
     session courante se raccourcit à sa prochaine utilisation. */
  if (path === '/api/account/guarded' && request.method === 'POST') {
    if (!user) return json({ error: 'auth' }, 401);
    const body = await readBody(request);
    const on = body.on === true || body.on === 'true' || Number(body.on) === 1;
    await env.DB.prepare('UPDATE users SET guarded = ? WHERE id = ?').bind(on ? 1 : 0, user.id).run();
    await secLog(env, user.id, on ? 'guarded-on' : 'guarded-off', 'durée de session');
    return json({ ok: true, guarded: on, sessionDays: sessionDays(on) });
  }

  /* Sortie du mode kiosque : le mot de passe de la session est redemandé,
     avec un plafond d'essais. Un vendeur ne quitte pas l'écran simplifié seul. */
  if (path === '/api/account/verify' && request.method === 'POST') {
    if (!user) return json({ error: 'auth' }, 401);
    if (await blocked(env, 'kiosk:' + user.id, 8)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    const row = await env.DB.prepare('SELECT pass, salt FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    const ok = !!row && same(await pbkdf2(String(body.password || ''), row.salt), row.pass);
    if (!ok) {
      await tooMany(env, 'kiosk:' + user.id, 8, 15 * 60000);
      await secLog(env, user.id, 'kiosk-exit-fail', 'mot de passe refusé');
      return json({ error: 'current' }, 401);
    }
    await secLog(env, user.id, 'kiosk-exit', 'sortie du mode kiosque');
    return json({ ok: true });
  }

  /* Export complet côté serveur : le compte, l'équipe, toutes les tables de
     la boutique et les derniers événements de sécurité, dans un seul JSON.
     Réservé au patron : un vendeur n'a pas à sortir les prix d'achat. */
  if (path === '/api/export/all' && request.method === 'GET') {
    if (!user) return json({ error: 'auth' }, 401);
    if (user.ownerId) return json({ error: 'owner' }, 403);
    const owner = user.id;
    const st = await env.DB.prepare('SELECT json, rev, updated FROM state WHERE user_id = ?').bind(owner).first();
    const acc = await env.DB.prepare('SELECT id, email, phone, name, created, premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(owner).first();
    const team = await env.DB.prepare('SELECT id, email, phone, name, role, perms, created FROM users WHERE owner_id = ? AND COALESCE(deleted, 0) = 0 ORDER BY created').bind(owner).all();
    const logs = await env.DB.prepare('SELECT at, action, detail FROM security_log WHERE user_id = ? ORDER BY id DESC LIMIT 200').bind(owner).all();
    let state = null;
    try { state = st ? JSON.parse(st.json) : null; } catch { state = null; }
    return json({
      exportedAt: Date.now(),
      version: 1,
      account: acc ? { id: acc.id, email: acc.email || null, phone: acc.phone || null, name: acc.name || null, created: Number(acc.created) || 0, premiumUntil: Number(acc.premium_until) || 0 } : null,
      team: (team.results || []).map((r) => ({ id: r.id, email: r.email || null, phone: r.phone || null, name: r.name || null, role: r.role || 'staff', perms: parsePerms(r.perms), created: Number(r.created) || 0 })),
      state,
      rev: st ? Number(st.rev) || 0 : 0,
      updated: st ? Number(st.updated) || 0 : 0,
      securityLog: logs.results || [],
    });
  }

  /* Relance d'une facture par SMS ou e-mail, quand un envoi est branché. Le
     texte est construit ici à partir de la facture enregistrée : le navigateur
     ne choisit ni le numéro, ni l'adresse, ni le montant. Vingt par heure. */
  if (path === '/api/remind/sms' && request.method === 'POST') {
    if (!user) return json({ error: 'auth' }, 401);
    if (!smsReady(env) && !env.RESEND_API_KEY) return json({ error: 'sms' }, 503);
    if (await blocked(env, 'remind:' + user.id, 20)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    const row = await env.DB.prepare('SELECT json FROM state WHERE user_id = ?').bind(dataOwner(user)).first();
    let st = {};
    try { st = JSON.parse((row && row.json) || '{}'); } catch { st = {}; }
    const doc = (Array.isArray(st.docs) ? st.docs : []).find((d) => d && String(d.id) === String(body.docId || ''));
    if (!doc) return json({ error: 'notfound' }, 404);
    const party = (Array.isArray(st.parties) ? st.parties : []).find((p) => p && p.name === doc.party) || {};
    const phone = String(doc.clientPhone || party.phone || '');
    const email = validEmail(String(doc.clientEmail || party.email || '').trim()) ? String(doc.clientEmail || party.email).trim() : '';
    const total = Math.round(Number(doc.total) || 0);
    const amount = total + Math.round((total * Math.max(0, Number(doc.vat) || 0)) / 100);
    const cur = String((st.settings && st.settings.currency) || 'FCFA');
    const when = String(doc.date || '').split('-').reverse().join('/');
    const text = `Bonjour ${String(doc.party || '').slice(0, 40)}, la facture ${String(doc.number || '').slice(0, 24)} du ${when} d'un montant de ${amount} ${cur} reste a regler. Merci. ${String(st.shop || '').slice(0, 60)}`.replace(/\s+/g, ' ').trim();
    if (digitsOf(phone).length < 8 && !email) return json({ error: 'phone' }, 400);
    await tooMany(env, 'remind:' + user.id, 20, 60 * 60000);
    let sent = false;
    let channel = '';
    if (smsReady(env) && digitsOf(phone).length >= 8) {
      sent = await sendSms(env, phone, text);
      channel = sent ? 'sms' : '';
      if (!sent) await noteSmsFail(env, phone, 'relance facture');
    }
    /* Le SMS indisponible ou en échec ne condamne pas la relance : l'e-mail
       prend le relais quand la facture porte une adresse. */
    if (!sent && email && env.RESEND_API_KEY) {
      sent = await sendTextMail(env, email, 'Assistant Commercial : facture à régler', text);
      channel = sent ? 'email' : '';
    }
    await secLog(env, user.id, sent ? 'remind-' + channel : 'remind-fail', String(doc.number || ''));
    return json({ ok: true, sent, channel });
  }

  /* Vente enregistrée hors des horaires d'ouverture : le patron est prévenu
     par SMS et/ou e-mail quand un envoi est branché. Sans fournisseur, la
     vente reste signalée dans l'application et dans le journal admin. */
  if (path === '/api/alerts/hours' && request.method === 'POST') {
    if (!user) return json({ error: 'auth' }, 401);
    const ownerId = dataOwner(user);
    if (await blocked(env, 'hours:' + ownerId, 6)) return json({ error: 'slow' }, 429);
    const body = await readBody(request);
    const row = await env.DB.prepare('SELECT json FROM state WHERE user_id = ?').bind(ownerId).first();
    let st = {};
    try { st = JSON.parse((row && row.json) || '{}'); } catch { st = {}; }
    /* Garde-fous : l'alerte ne part que si le patron l'a activée, et les
       horaires lus sont ceux enregistrés, jamais ceux envoyés par l'appareil.
       Une vente qui n'existe pas dans la boutique ne déclenche rien. */
    const s = (st && st.settings) || {};
    if (!s.hoursAlert) return json({ error: 'off' }, 409);
    const saleId = String(body.saleId || '').slice(0, 64);
    if (!saleId) return json({ error: 'sale' }, 400);
    const sale = (Array.isArray(st.sales) ? st.sales : []).find((x) => x && String(x.id) === saleId);
    if (!sale) return json({ error: 'notfound' }, 404);
    /* Une seule alerte par vente, même si l'appareil réessaie après une
       coupure réseau. */
    if (await blocked(env, 'hoursale:' + ownerId + ':' + saleId, 1)) {
      return json({ ok: true, duplicate: true, sms: false, mail: false });
    }
    await tooMany(env, 'hoursale:' + ownerId + ':' + saleId, 1, 86400000);
    const price = Math.max(0, Math.round(Number(sale.total) || 0));
    const shop = String(st.shop || '').slice(0, 60);
    const at = /^\d{2}:\d{2}$/.test(String(body.time || '')) ? String(body.time) : '--:--';
    const from = Math.max(0, Math.min(23, Math.round(Number(s.openFrom) || 0)));
    const to = Math.max(0, Math.min(23, Math.round(Number(s.openTo) || 0)));
    const cur = String(s.currency || 'FCFA');
    const text = `Assistant Commercial : vente de ${price} ${cur} a ${at}, hors des horaires (${from}h-${to}h). Boutique ${shop}`.replace(/\s+/g, ' ').slice(0, 300);
    await tooMany(env, 'hours:' + ownerId, 6, 60 * 60000);
    const owner = await env.DB.prepare('SELECT email, phone FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(ownerId).first();
    const sms = owner && owner.phone ? await sendSms(env, owner.phone, text) : false;
    const mail = owner && owner.email ? await sendTextMail(env, owner.email, 'Assistant Commercial : vente hors horaires', text) : false;
    await adminLog(env, shop || 'boutique', 'hors-horaires', String(ownerId), `${price} · ${sms ? 'sms' : '—'} / ${mail ? 'mail' : '—'}`);
    return json({ ok: true, sms, mail });
  }

  /* Les appareils connectés du compte : date d'ouverture, dernière activité,
     adresse et navigateur. Le jeton n'est jamais renvoyé, seulement un court
     préfixe de son empreinte pour désigner une ligne à fermer. */
  if (path === '/api/sessions' && request.method === 'GET') {
    if (!user) return json({ error: 'auth' }, 401);
    const token = cookieOf(request, 'ac_session');
    const keep = token ? await sha256(token) : '';
    const rows = await env.DB.prepare(
      'SELECT token, expires, created, ip, ua FROM sessions WHERE user_id = ? AND expires > ? ORDER BY COALESCE(created, 0) DESC LIMIT 50',
    ).bind(user.id, Date.now()).all();
    /* La dernière activité n'est pas stockée à part : chaque usage repousse
       l'expiration de la fenêtre entière, donc « expires − fenêtre » la donne
       à l'heure près, sans une écriture de plus par requête. */
    const days = sessionDays(user.guarded);
    const now = Date.now();
    return json({
      sessions: (rows.results || []).map((r) => ({
        id: String(r.token).slice(0, 10),
        current: same(String(r.token), keep),
        created: Number(r.created) || 0,
        expires: Number(r.expires) || 0,
        lastSeen: Math.min(now, Math.max(Number(r.created) || 0, (Number(r.expires) || 0) - days * 86400000)),
        /* Date de fermeture absolue : la session ne se prolonge jamais
           au-delà, même utilisée tous les jours. */
        capAt: sessionHardEnd(r.created, r.expires),
        ip: r.ip ? String(r.ip).slice(0, 45) : '',
        ua: r.ua ? String(r.ua).slice(0, 200) : '',
      })),
    });
  }

  /* Fermer un appareil précis (body.id) ou tous les autres d'un coup : le
     téléphone prêté, l'ordinateur d'un cybercafé ou une session copiée.
     L'appareil courant reste connecté ; les autres doivent ressaisir le mot
     de passe (et le code 2FA s'il est actif). */
  if (path === '/api/sessions/revoke' && request.method === 'POST') {
    if (!user) return json({ error: 'auth' }, 401);
    if (await blocked(env, 'revoke:' + user.id, 10)) return json({ error: 'slow' }, 429);
    await tooMany(env, 'revoke:' + user.id, 10, 60 * 60000);
    const body = await readBody(request);
    const id = String(body.id || '').trim();
    const token = cookieOf(request, 'ac_session');
    const keep = token ? await sha256(token) : '';
    let closed = 0;
    if (id) {
      if (!/^[a-f0-9]{10}$/.test(id)) return json({ error: 'id' }, 400);
      const r = await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND substr(token, 1, 10) = ? AND token <> ?')
        .bind(user.id, id, keep).run();
      closed = (r.meta && r.meta.changes) || 0;
      if (!closed) return json({ error: 'notfound' }, 404);
      await secLog(env, user.id, 'session-revoke', 'un appareil fermé');
      return json({ ok: true, closed });
    }
    const r = await env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').bind(user.id, keep).run();
    closed = (r.meta && r.meta.changes) || 0;
    await secLog(env, user.id, 'session-revoke', closed ? `${closed} appareil(s)` : 'aucun autre appareil');
    return json({ ok: true, closed });
  }

  /* ---------------- équipe ---------------- */
  if (path === '/api/staff' && request.method === 'GET') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: 'auth' }, 401);
    if (user.ownerId) {
      const owner = await env.DB.prepare('SELECT id, email, phone, name FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.ownerId).first();
      return json({ role: 'staff', owner: owner ? { id: owner.id, email: owner.email, phone: owner.phone, name: owner.name || null } : null });
    }
    const staff = await env.DB.prepare('SELECT id, email, phone, name, perms FROM users WHERE owner_id = ? AND COALESCE(deleted, 0) = 0 ORDER BY created').bind(user.id).all();
    const invites = await env.DB.prepare(
      'SELECT code, expires FROM invites WHERE owner_id = ? AND used_by IS NULL AND expires > ? ORDER BY created DESC LIMIT 5',
    ).bind(user.id, Date.now()).all();
    return json({
      role: 'owner',
      staff: (staff.results || []).map((s) => ({ id: s.id, email: s.email, phone: s.phone, name: s.name || null, perms: parsePerms(s.perms) })),
      invites: invites.results || [],
    });
  }

  if (path === '/api/staff/invite' && request.method === 'POST') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: 'auth' }, 401);
    if (user.ownerId) return json({ error: 'owner' }, 403);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE owner_id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
    if (!canAddStaff(count && count.n, isPremiumUntil(user.premiumUntil))) {
      return json({ error: 'premium', what: 'staff' }, 403);
    }
    await tooMany(env, 'invite:' + user.id, 20, 60 * 60000);
    const code = hex(crypto.getRandomValues(new Uint8Array(3))).toUpperCase();
    const expires = Date.now() + 7 * 86400000;
    await env.DB.prepare('INSERT INTO invites (code, owner_id, created, expires) VALUES (?, ?, ?, ?)')
      .bind(code, user.id, Date.now(), expires)
      .run();
    return json({ code, expires });
  }

  if (path === '/api/staff/join' && request.method === 'POST') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: 'auth' }, 401);
    if (user.ownerId) return json({ error: 'already' }, 409);
    /* Un code à 6 caractères se devine : on limite les essais par compte et
       par adresse, sans jamais révéler si le code existe. */
    const ip = request.headers.get('cf-connecting-ip') || 'local';
    if ((await blocked(env, 'join:' + user.id, 10)) || (await blocked(env, 'joinip:' + ip, 30))) {
      return json({ error: 'slow' }, 429);
    }
    await tooMany(env, 'join:' + user.id, 10, 15 * 60000);
    await tooMany(env, 'joinip:' + ip, 30, 15 * 60000);
    const body = await readBody(request);
    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) return json({ error: 'code' }, 400);
    const invite = await env.DB.prepare('SELECT owner_id, expires, used_by FROM invites WHERE code = ?').bind(code).first();
    if (!invite || invite.used_by || invite.expires < Date.now()) return json({ error: 'code' }, 400);
    if (invite.owner_id === user.id) return json({ error: 'self' }, 400);
    /* Le plafond est vérifié aussi à l'entrée : un code créé avant le premier
       vendeur ne doit pas permettre d'en ajouter un deuxième en gratuit. */
    const owner = await env.DB.prepare('SELECT premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(invite.owner_id).first();
    const team = await env.DB.prepare('SELECT COUNT(*) AS n FROM users WHERE owner_id = ? AND COALESCE(deleted, 0) = 0').bind(invite.owner_id).first();
    if (!canAddStaff(team && team.n, isPremiumUntil(owner && owner.premium_until))) {
      return json({ error: 'premium', what: 'staff' }, 403);
    }
    await env.DB.prepare('UPDATE users SET owner_id = ?, role = ?, perms = NULL WHERE id = ?').bind(invite.owner_id, 'staff', user.id).run();
    await env.DB.prepare('UPDATE invites SET used_by = ? WHERE code = ?').bind(user.id, code).run();
    await secLog(env, user.id, 'staff-join', 'rejoint une boutique');
    return json({ ok: true, ownerId: invite.owner_id });
  }

  if (path === '/api/staff/leave' && request.method === 'POST') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: 'auth' }, 401);
    await env.DB.prepare('UPDATE users SET owner_id = NULL, role = ?, perms = NULL WHERE id = ?').bind('owner', user.id).run();
    await secLog(env, user.id, 'staff-leave', 'quitte la boutique');
    return json({ ok: true });
  }

  if (path === '/api/staff/remove' && request.method === 'POST') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: 'auth' }, 401);
    if (user.ownerId) return json({ error: 'owner' }, 403);
    const body = await readBody(request);
    const id = String(body.id || '');
    await env.DB.prepare('UPDATE users SET owner_id = NULL, role = ?, perms = NULL WHERE id = ? AND owner_id = ?').bind('owner', id, user.id).run();
    await secLog(env, id, 'staff-leave', 'retiré par le patron');
    return json({ ok: true });
  }

  /* Le patron choisit ce que chaque vendeur peut faire dans la boutique. */
  if (path === '/api/staff/perms' && request.method === 'POST') {
    const user = await currentUser(request, env);
    if (!user) return json({ error: 'auth' }, 401);
    if (user.ownerId) return json({ error: 'owner' }, 403);
    const body = await readBody(request);
    const id = String(body.id || '');
    const perms = { del: body.del !== false, price: body.price !== false };
    await env.DB.prepare('UPDATE users SET perms = ? WHERE id = ? AND owner_id = ?')
      .bind(JSON.stringify(perms), id, user.id)
      .run();
    return json({ ok: true, perms });
  }

  if (path === '/api/data' && request.method === 'GET') {
    const row = await env.DB.prepare('SELECT json, rev, updated FROM state WHERE user_id = ?').bind(dataOwner(user)).first();
    if (!row) return json({ json: null, rev: 0, updated: 0 });
    const body = user.ownerId ? maskState(row.json, user.id, [user.name, user.email]) : row.json;
    return json({ json: body, rev: row.rev, updated: row.updated });
  }

  if (path === '/api/data/history' && request.method === 'GET') {
    if (!isPremiumUntil(user.premiumUntil)) return json({ error: 'premium', what: 'history' }, 403);
    const rows = await env.DB.prepare(
      'SELECT id, rev, updated, saved, length(json) AS bytes FROM state_history WHERE user_id = ? ORDER BY id DESC LIMIT 20',
    ).bind(dataOwner(user)).all();
    return json({ versions: rows.results || [] });
  }

  if (path === '/api/data/restore' && request.method === 'POST') {
    if (user.ownerId) return json({ error: 'owner' }, 403);
    if (!isPremiumUntil(user.premiumUntil)) return json({ error: 'premium', what: 'history' }, 403);
    const body = await readBody(request);
    const id = Number(body.id) || 0;
    const version = await env.DB.prepare('SELECT json, rev, updated FROM state_history WHERE user_id = ? AND id = ?').bind(dataOwner(user), id).first();
    if (!version) return json({ error: 'notfound' }, 404);
    const current = await env.DB.prepare('SELECT json, rev, updated FROM state WHERE user_id = ?').bind(dataOwner(user)).first();
    /* L'état remplacé part dans l'historique : une restauration reste réversible. */
    if (current) await rememberState(env, dataOwner(user), current.rev, current.json, current.updated);
    const rev = (current ? current.rev : 0) + 1;
    await env.DB.prepare(
      'INSERT INTO state (user_id, json, rev, updated) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json, rev = excluded.rev, updated = excluded.updated',
    ).bind(dataOwner(user), version.json, rev, Date.now()).run();
    return json({ restored: true, rev });
  }

  if (path === '/api/data' && request.method === 'PUT') {
    const body = await readBody(request);
    const incoming = Number(body.updated) || 0;
    const incomingRev = Number(body.rev) || 0;
    const rawPayload = typeof body.json === 'string' ? body.json : JSON.stringify(body.json || {});
    const row = await env.DB.prepare('SELECT json, rev, updated FROM state WHERE user_id = ?').bind(dataOwner(user)).first();
    if (row && row.rev > incomingRev) {
      return json({ saved: false, json: user.ownerId ? maskState(row.json, user.id, [user.name, user.email]) : row.json, rev: row.rev, updated: row.updated });
    }
    /* Droits du vendeur : une suppression d'article ou un changement de prix
       de vente interdit est refusé en bloc. Le client se recale alors sur
       l'état du patron, pour qu'aucune modification partielle ne survive. */
    if (user.ownerId && row) {
      let stored = null;
      let mine = null;
      try { stored = JSON.parse(row.json || '{}'); } catch {}
      try { mine = JSON.parse(rawPayload || '{}'); } catch {}
      const violation = permViolation(stored, mine, user.perms || FULL_PERMS, user.id);
      if (violation) return json({ error: 'perm', what: violation }, 403);
    }
    /* Le vendeur envoie un état où les valeurs sensibles sont vides : on
       remet celles du patron avant d'écrire. */
    const payload = user.ownerId && row ? keepOwnerSettings(row.json, restoreMasked(row.json, rawPayload)) : rawPayload;
    /* La version écrasée est conservée avant écriture : c'est le filet de
       sécurité si une synchronisation remplace un état par erreur. */
    if (row && row.json !== payload) await rememberState(env, dataOwner(user), row.rev, row.json, row.updated);
    const rev = (row ? row.rev : 0) + 1;
    await env.DB.prepare(
      'INSERT INTO state (user_id, json, rev, updated) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json, rev = excluded.rev, updated = excluded.updated',
    ).bind(dataOwner(user), payload, rev, incoming).run();
    /* Parrainage : la première vente du filleul offrit un mois à lui et à son
       parrain. Un échec ici ne doit jamais empêcher la vente d'être gardée. */
    if (!user.ownerId) {
      try {
        const mine = await env.DB.prepare('SELECT ref_by, referral_rewarded, premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(user.id).first();
        if (mine && mine.ref_by && !Number(mine.referral_rewarded)) {
          const sent = JSON.parse(rawPayload || '{}');
          if (Array.isArray(sent.sales) && sent.sales.length) {
            const parrain = await env.DB.prepare('SELECT premium_until FROM users WHERE id = ? AND COALESCE(deleted, 0) = 0').bind(mine.ref_by).first();
            const untilMine = extendPremium(mine.premium_until, 1);
            const untilParrain = parrain ? extendPremium(parrain.premium_until, 1) : 0;
            const jobs = [env.DB.prepare('UPDATE users SET premium_until = ?, referral_rewarded = 1 WHERE id = ?').bind(untilMine, user.id)];
            if (parrain) jobs.push(env.DB.prepare('UPDATE users SET premium_until = ? WHERE id = ?').bind(untilParrain, mine.ref_by));
            await env.DB.batch(jobs);
          }
        }
      } catch { /* le parrainage reste un bonus, jamais une condition */ }
    }
    return json({ saved: true, rev, updated: incoming });
  }

  return json({ error: 'notfound' }, 404);
}

/* Numéro de document produit par l'application : DEV-2026-001, FAC-2026-012. */
const DOC_NUMBER = /^[A-Z]{3}-\d{4}-\d{3}$/;
/* Une origine illisible ("null", valeur bricolée) est refusée, jamais une
   erreur 500 : le contrôle doit répondre proprement. */
function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).host === url.host; } catch { return false; }
}

/* Page publique de la facture : le contenu vient du navigateur, donc tout est
   échappé et rien n'est exécuté. Aucun script de l'application n'y tourne. */
const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escHtml = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => HTML_ESC[c]);

function publicDocHtml(text, nonce) {
  let s;
  try { s = JSON.parse(text || '{}'); } catch { return null; }
  if (!s || typeof s !== 'object') return null;
  const labels = s.labels && typeof s.labels === 'object' ? s.labels : {};
  const L = (k, d) => escHtml(labels[k] || d);
  const lines = (Array.isArray(s.lines) ? s.lines.slice(0, 80) : [])
    .map((l) => `<tr><td>${escHtml(l && l.label)}</td><td class="n">${escHtml(l && l.qty)}</td><td class="n">${escHtml(l && l.price)}</td><td class="n">${escHtml(l && l.amount)}</td></tr>`)
    .join('');
  const client = s.client && typeof s.client === 'object' ? s.client : {};
  const clientLines = [client.name, client.phone, client.email, client.address]
    .filter(Boolean).map((v) => `<div>${escHtml(v)}</div>`).join('');
  const notes = (Array.isArray(s.notes) ? s.notes.slice(0, 6) : [])
    .map((n) => `<div>${escHtml(n)}</div>`).join('');
  const vat = s.vat && typeof s.vat === 'object' && s.vat.value
    ? `<tr><th colspan="3">${escHtml(s.vat.label)}</th><td class="n">${escHtml(s.vat.value)}</td></tr>` : '';
  const lang = /^[a-z]{2}$/.test(String(s.lang || '')) ? String(s.lang) : 'fr';
  /* Numéro de la boutique pour répondre en un geste : uniquement des chiffres,
     sinon le lien ne s'affiche pas (mieux vaut aucun bouton qu'un lien cassé). */
  const wa = String(s.wa || '').replace(/\D/g, '').slice(0, 15);
  const waText = String(s.waText || '').slice(0, 200);
  /* Même logo que sur le papier, réduit à l'envoi. Seule une image PNG ou JPEG
     en data-URL passe : une adresse distante ne doit pas charger un tiers sur
     la facture du client. */
  const logo = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]{100,16000}$/.test(String(s.logo || ''))
    ? String(s.logo) : '';
  return `<!doctype html>
<html lang="${lang}" dir="${s.rtl ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<title>${escHtml(s.title)} ${escHtml(s.number)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:18px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Tahoma,sans-serif;color:#14261b;background:#f7f4ea;font-size:17px;line-height:1.5}
.sheet{max-width:760px;margin:0 auto;background:#fff;border:1px solid #d9e5db;border-radius:14px;padding:22px}
.mark{display:block;max-height:90px;max-width:220px;margin:0 auto 12px}
.bar{height:6px;background:#14532d;border-radius:4px;margin-bottom:16px}
h1{font-size:24px;margin:0 0 4px;color:#14532d;text-transform:uppercase;letter-spacing:1px}
.num{font-size:19px;font-weight:700}
.meta{color:#5b6b60;font-size:15px;margin-bottom:14px}
.box{border:1px solid #d9e5db;border-radius:10px;padding:12px;margin:14px 0}
.box>b{display:block;margin-bottom:4px}
table{width:100%;border-collapse:collapse;margin:10px 0}
th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #e6ece7;font-size:16px}
th{font-size:14px;text-transform:uppercase;color:#5b6b60}
.n{text-align:right;white-space:nowrap}
.state{display:inline-block;margin:6px 0 2px;padding:6px 12px;border-radius:9px;font-weight:700;font-size:15px}
.state.ok{background:#e5f5e9;color:#14532d;border:1px solid #14532d}
.state.warn{background:#fff4d6;color:#7a4a00;border:1px solid #b7791f}
.notes{color:#5b6b60;font-size:14px;margin-top:14px}
footer{margin-top:16px;padding-top:12px;border-top:1px solid #e6ece7;font-size:13px;color:#5b6b60;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}
.acts{display:flex;flex-wrap:wrap;gap:10px;margin-top:16px}
.print{display:inline-flex;align-items:center;min-height:48px;padding:10px 18px;border-radius:12px;border:2px solid #14532d;background:#fff;color:#14532d;font:inherit;font-weight:700;cursor:pointer;text-decoration:none}
.write{display:inline-flex;align-items:center;min-height:48px;padding:10px 18px;border-radius:12px;border:2px solid #14532d;background:#14532d;color:#fff;font:inherit;font-weight:700;text-decoration:none}
@media print{body{background:#fff;padding:0}.sheet{border:0;border-radius:0;padding:0}.acts{display:none}}
</style>
</head>
<body>
<main class="sheet">
<div class="bar"></div>
${logo ? `<img class="mark" src="${logo}" alt="">` : ''}
<h1>${escHtml(s.title)}</h1>
<div class="num">N° ${escHtml(s.number)}</div>
<div class="meta">${escHtml(s.date || '')}</div>
<div class="box"><b>${escHtml(s.shop)}</b>${s.place ? `<div>${escHtml(s.place)}</div>` : ''}${s.contact ? `<div>${escHtml(s.contact)}</div>` : ''}</div>
<div class="box"><b>${L('client', 'Client')}</b>${clientLines || '<div>—</div>'}</div>
<table>
<thead><tr><th>${L('line', 'Désignation')}</th><th class="n">${L('qty', 'Qté')}</th><th class="n">${L('price', 'Prix')}</th><th class="n">${L('ht', 'Montant')}</th></tr></thead>
<tbody>${lines}</tbody>
</table>
<table><tbody>
<tr><th colspan="3">${L('ht', 'Total HT')}</th><td class="n">${escHtml(s.ht)}</td></tr>
${vat}
<tr><th colspan="3">${L('total', 'Total TTC')}</th><td class="n">${escHtml(s.ttc)}</td></tr>
</tbody></table>
${s.kind === 'FAC' ? `<div class="state ${s.paid ? 'ok' : 'warn'}">${s.paid ? `✓ ${L('paid', 'Payée')}${s.paidOn ? ' · ' + L('paidOn', 'payée le') + ' ' + escHtml(s.paidOn) : ''}` : L('unpaid', 'Non payée')}</div>` : ''}
${notes ? `<div class="notes">${notes}</div>` : ''}
<div class="acts">
<button class="print" id="docPrint">${L('print', 'Imprimer')}</button>
${wa ? `<a class="write" href="https://wa.me/${wa}?text=${escHtml(encodeURIComponent(waText))}" target="_blank" rel="noopener noreferrer">${L('waShop', 'Écrire à la boutique')}</a>` : ''}
</div>
<script nonce="${escHtml(nonce)}">document.getElementById('docPrint').addEventListener('click', function () { window.print(); });</script>
<footer><span>Assistant Commercial</span><span>${escHtml(s.number)}</span></footer>
</main>
</body>
</html>`;
}

/* Politique des pages de l'application : rien ne s'exécute ni ne se charge
   depuis un autre site, donc un script glissé dans une page ne peut ni partir
   ni envoyer les données de la boutique ailleurs. Le style reste libre dans la
   page (attributs style), comme dans l'administration. La publicité, quand
   elle est allumée, n'ouvre que les domaines écrits dans ses propres
   réglages ; éteinte (le défaut), la règle ne cite aucun domaine.
   La page ne s'ouvre pas dans le cadre d'un autre site et n'envoie aucun
   formulaire : tout passe par le réseau de l'application. */
const ADS_ORIGINS = [
  'https://*.googlesyndication.com',
  'https://*.doubleclick.net',
  'https://*.google.com',
  'https://*.adtrafficquality.google',
  'https://*.googletagservices.com',
];
function tagOrigins(tag) {
  const out = new Set();
  for (const m of String(tag || '').matchAll(/https:\/\/[a-z0-9.-]+/gi)) {
    try { out.add(new URL(m[0]).origin); } catch { /* pas une adresse */ }
  }
  return out;
}
/* Les pages écrites sans aucun script dans le corps reçoivent la règle
   stricte ; celles qui en portent un (présentation, /a4, /flyer) gardent la
   même règle, mais acceptent ce script-là et lui seul. */
const CSP_STRICT_PAGES = new Set([
  '/', '/index.html', '/404', '/404.html',
  '/confidentialite', '/confidentialite.html', '/confidentialite-en', '/confidentialite-en.html',
  '/confidentialite-ar', '/confidentialite-ar.html',
  '/conditions', '/conditions.html', '/conditions-en', '/conditions-en.html',
  '/conditions-ar', '/conditions-ar.html',
]);
const CSP_INLINE_PAGES = new Set([
  '/presentation', '/presentation.html', '/presentation-en', '/presentation-en.html',
  '/presentation-ar', '/presentation-ar.html', '/a4', '/a4.html', '/flyer', '/flyer.html',
]);
const CSP_PAGES = new Set([...CSP_STRICT_PAGES, ...CSP_INLINE_PAGES]);
function appCsp(cfg, inline) {
  const ads = new Set();
  if (cfg && cfg.ads) {
    for (const origin of ADS_ORIGINS) ads.add(origin);
    for (const origin of tagOrigins(cfg.adsMonetagTag)) ads.add(origin);
    for (const origin of tagOrigins(cfg.adsTop)) ads.add(origin);
    for (const origin of tagOrigins(cfg.adsBottom)) ads.add(origin);
  }
  const extra = ads.size ? ' ' + [...ads].join(' ') : '';
  return [
    "default-src 'self'",
    `script-src 'self'${inline ? " 'unsafe-inline'" : ''}${extra}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${extra}`,
    `connect-src 'self'${extra}`,
    `frame-src 'self'${extra}`,
    "font-src 'self' data:",
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "frame-ancestors 'self'",
  ].join('; ');
}
/* Règle envoyée en observation : la plus stricte, avec l'adresse qui reçoit
   les rapports. Un script écrit dans la page y apparaît comme une violation
   sans être bloqué. */
function cspReportOnly(cfg) {
  return appCsp(cfg, false) + '; report-uri /api/csp-report';
}
/* Un rapport CSP est une donnée venue du navigateur, pas un ordre : on n'en
   garde que trois champs, coupés court, et jamais l'extrait de script. */
function cspReportOf(data) {
  const rep = (data && (data['csp-report'] || data.body || data)) || {};
  const pick = (a, b) => String((rep && (rep[a] || rep[b])) || '').trim();
  const directive = pick('violated-directive', 'effectiveDirective').slice(0, 90);
  const blocked = pick('blocked-uri', 'blockedURL').slice(0, 160);
  if (!directive && !blocked) return null;
  const raw = pick('document-uri', 'documentURL');
  let doc = raw.slice(0, 120);
  try { doc = new URL(raw).pathname.slice(0, 120); } catch { /* adresse abîmée : gardée telle quelle */ }
  return { doc, detail: `${directive || 'directive inconnue'} ← ${blocked || 'inconnu'}`.slice(0, 300) };
}
/* Un même couple directive/ressource ne s'écrit qu'une fois par dix minutes :
   une page mal réglée ne remplit pas le journal. Le tableau reste borné. */
const CSP_MEMO_MAX = 200;
const cspMemo = new Map();
function cspReportFresh(detail) {
  const now = Date.now();
  const last = cspMemo.get(detail) || 0;
  if (now - last < 10 * 60000) return false;
  if (cspMemo.size >= CSP_MEMO_MAX) cspMemo.clear();
  cspMemo.set(detail, now);
  return true;
}

const DOC_CSS = 'body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Tahoma,sans-serif;background:#f7f4ea;color:#14261b;padding:24px;text-align:center}';
const docMissing = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Document introuvable</title><style>${DOC_CSS}</style></head><body><h1>Document introuvable</h1><p>Ce lien n'existe plus ou n'a jamais existé.</p><p style="color:#5b6b60">This link is no longer available.</p></body></html>`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    /* HTTPS obligatoire : une adresse http:// renvoie vers la même page en
       https://. En local (localhost, 127.0.0.1) on laisse passer, sinon le
       développement et les tests ne pourraient plus rien ouvrir. */
    if (url.protocol === 'http:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    /* Page publique d'une facture, ouverte par le QR du document. */
    const share = url.pathname.match(/^\/f\/([a-f0-9]{24})$/);
    if (share) {
      /* Le seul script de la page est celui du bouton Imprimer : il porte un
         nonce, et rien d'autre ne peut s'exécuter, même si un jour un champ
         échappé passait entre les mailles. */
      const nonce = hex(crypto.getRandomValues(new Uint8Array(12)));
      const base = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' };
      const headers = {
        ...base,
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      };
      const off = { ...base, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };
      if (!env.DB) return new Response(docMissing, { status: 503, headers: off });
      try {
        await ensureSchema(env);
        const row = await env.DB.prepare('SELECT json FROM public_docs WHERE token = ?').bind(share[1]).first();
        const html = row ? publicDocHtml(row.json, nonce) : null;
        return new Response(html || docMissing, { status: html ? 200 : 404, headers: html ? headers : off });
      } catch {
        return new Response(docMissing, { status: 503, headers: off });
      }
    }

    if (url.pathname.startsWith('/api/')) {
      if (!env.DB) return json({ error: 'database' }, 500);
      await ensureSchema(env);
      /* Nettoyage quotidien à la requête (le cron ne tourne que sur un
         déploiement Wrangler) : lancé en arrière-plan pour ne pas retarder
         la réponse. */
      if (ctx && ctx.waitUntil) ctx.waitUntil(purgeExpired(env));
      /* Stripe n'envoie ni cookie ni origine : c'est sa signature qui protège
         le webhook, pas le contrôle d'origine. */
      const isHook = url.pathname === '/api/stripe/webhook' || url.pathname === '/api/payments/hook';
      /* Un rapport CSP n'est pas une action : le navigateur le poste parfois
         sans en-tête d'origine. Rien n'y est cru, il n'écrit qu'un journal. */
      const isReport = url.pathname === '/api/csp-report';
      if (request.method !== 'GET' && !isHook && !isReport && !sameOrigin(request, url)) {
        return json({ error: 'origin' }, 403);
      }
      /* Plafond général : le refus arrive avant toute lecture de la base
         métier. Un compteur en panne ne coupe jamais la caisse. */
      if (!isHook) {
        const addr = request.headers.get('cf-connecting-ip') || 'local';
        if (await apiLimitReached(env, addr)) return json({ error: 'slow' }, 429);
      }
      try {
        return await api(request, env, url, ctx);
      } catch (e) {
        /* Le détail reste dans les journaux du serveur : un message de base de
           données renvoyé au navigateur décrit le schéma à un curieux. */
        console.error('api', url.pathname, e);
        return json({ error: 'server' }, 500);
      }
    }
    /* Pages réellement écrites, avec ou sans .html. Toute autre adresse sans
       extension et demandée comme une page reçoit la page 404 (et non le
       contenu de l'application, qui laisserait croire que l'adresse existe). */
    const knownPages = new Set([
      '/', '/index.html', '/presentation', '/presentation.html',
      '/presentation-en', '/presentation-en.html', '/presentation-ar', '/presentation-ar.html',
      '/confidentialite', '/confidentialite.html', '/conditions', '/conditions.html',
      '/confidentialite-en', '/confidentialite-en.html', '/confidentialite-ar', '/confidentialite-ar.html',
      '/conditions-en', '/conditions-en.html', '/conditions-ar', '/conditions-ar.html',
      '/flyer', '/flyer.html', '/a4', '/a4.html', '/admin', '/admin.html',
      '/404', '/404.html',
    ]);
    const cleanPath = url.pathname.replace(/\/+$/, '') || '/';
    const wantsHtml = request.method === 'GET' && String(request.headers.get('accept') || '').includes('text/html');
    const fileLike = /\.[a-z0-9]{1,8}$/i.test(cleanPath) && !/\.html?$/i.test(cleanPath);
    const missing = wantsHtml && !knownPages.has(cleanPath) && !fileLike;
    /* Adresse propre : les fichiers .html sont redirigés par l'hébergeur, et
       une redirection renverrait un corps vide à la place de la page 404. */
    const target = missing ? new Request(new URL('/404', url), request) : request;
    const response = await env.ASSETS.fetch(target);
    const copy = new Response(response.body, { status: missing ? 404 : response.status, headers: response.headers });
    /* Audience : seules les pages publiques sont comptées, jamais /admin, ni
       les factures partagées, ni les fichiers. */
    if (wantsHtml && !missing && !cleanPath.startsWith('/admin') && cleanPath !== '/404' && env.DB) {
      const count = new Set(['/', '/index.html', '/presentation', '/presentation.html', '/presentation-en', '/presentation-en.html', '/presentation-ar', '/presentation-ar.html', '/confidentialite', '/conditions', '/confidentialite-en', '/confidentialite-ar', '/conditions-en', '/conditions-ar']);
      if (count.has(cleanPath) && ctx && ctx.waitUntil) ctx.waitUntil(bumpVisit(env, cleanPath));
    }
    copy.headers.set('x-content-type-options', 'nosniff');
    copy.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
    /* Une page ouverte par un autre site ne garde pas de lien avec lui :
       elle ne peut pas lire ni réécrire la page de la boutique. */
    copy.headers.set('cross-origin-opener-policy', 'same-origin');
    copy.headers.set('x-frame-options', 'SAMEORIGIN');
    copy.headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    /* HTTPS obligatoire pendant un an, et aucun plugin Flash/PDF tiers autorisé
       à lire les données de la page. */
    copy.headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
    copy.headers.set('x-permitted-cross-domain-policies', 'none');
    /* La page de l'application reçoit la même règle que l'administration.
       Couvre l'accueil, la page 404, les six pages légales et les trois
       présentations, plus /a4 et /flyer : ces trois-là portent un script dans
       la page, la règle l'accepte sans ouvrir aucun domaine. /admin garde la
       sienne. La publicité est lue une fois par affichage de l'accueil,
       seulement quand la page en a besoin pour ouvrir ses domaines. */
    if (CSP_PAGES.has(cleanPath) && !copy.headers.has('content-security-policy')) {
      let cfg = null;
      const indexes = cleanPath === '/' || cleanPath === '/index.html';
      if (env.DB && indexes) {
        try { cfg = await readConfig(env); } catch { cfg = null; }
      }
      copy.headers.set('content-security-policy', appCsp(cfg, CSP_INLINE_PAGES.has(cleanPath)));
      /* Sur les pages qui portent un script dans leur corps, la règle
         appliquée doit l'accepter. Une seconde règle part en observation :
         la plus stricte, celle qui le refuserait. Elle ne bloque rien, elle
         dit seulement ce qu'il faudrait déplacer pour la durcir un jour. */
      if (CSP_INLINE_PAGES.has(cleanPath)) {
        copy.headers.set('content-security-policy-report-only', cspReportOnly(null));
      }
    }
    /* La page d'administration ne se laisse ni encadrer par un autre site ni
       exécuter d'autre script que le sien : une page piégée ne peut pas faire
       cliquer l'admin à sa place. Seule exception nommée, le beacon de mesure
       Cloudflare ajouté par l'hébergeur, pour éviter une erreur de console. */
    if (url.pathname === '/admin' || url.pathname === '/admin.html') {
      copy.headers.set('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; img-src 'self' data:; connect-src 'self' https://cloudflareinsights.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
      copy.headers.set('x-frame-options', 'DENY');
      copy.headers.set('referrer-policy', 'no-referrer');
      copy.headers.set('cache-control', 'no-store');
      copy.headers.set('x-robots-tag', 'noindex, nofollow');
    }
    return copy;
  },

  /* Cron quotidien (`triggers.crons` dans wrangler.jsonc) : l'entretien part
     même sans visite, à la minute près, sur un déploiement Wrangler.
     L'hébergement Sites ne reprend pas `triggers` : là, c'est la requête qui
     fait le même nettoyage. En local, `npm run dev` ajoute
     `--test-scheduled`, donc `GET /__scheduled?cron=0+3+*+*+*` le déclenche. */
  async scheduled(event, env) {
    await purgeExpired(env);
  },
};
