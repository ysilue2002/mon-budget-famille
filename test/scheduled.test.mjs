// Gestionnaire planifié (`scheduled`) : le cron quotidien lance le même
// entretien qu'une requête. Fichier séparé du reste : node --test donne à
// chaque fichier son propre processus, donc son propre module — le compteur en
// mémoire (`purgeMark`) ne bloque pas l'essai.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'worker.js'), 'utf8');
const mod = await import('data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64'));

/* Fausse base D1 : chaque requête est notée au lieu d'être exécutée. */
function fakeDb() {
  const log = [];
  const stmt = (sql) => {
    const s = {
      sql,
      args: [],
      bind(...args) { s.args = args; return s; },
      async first() { log.push({ sql, args: s.args }); return null; },
      async all() { return { results: [] }; },
      async run() { log.push({ sql, args: s.args }); return { success: true }; },
    };
    return s;
  };
  const env = {
    DB: {
      prepare: stmt,
      async batch(list) { log.push({ call: 'batch', sqls: list }); return []; },
    },
  };
  return { env, log };
}

test('cron · le réveil planifié fait l’entretien et date la journée', async () => {
  assert.equal(typeof mod.default.scheduled, 'function', 'scheduled est branché');
  const { env, log } = fakeDb();
  await mod.default.scheduled({ cron: '0 3 * * *' }, env);
  const batch = log.find((x) => x.call === 'batch');
  assert.ok(batch, 'le réveil lance le lot d’entretien');
  assert.ok(batch.sqls.some((s) => /^DELETE FROM sessions WHERE expires < \?$/.test(s.sql)),
    'les sessions périmées partent');
  const stamp = log.find((x) => /^INSERT INTO app_config \(key, value\) VALUES \('purgeAt', \?\)/.test(x.sql));
  assert.ok(stamp, 'la date d’entretien est écrite');
  assert.ok(log.indexOf(batch) < log.indexOf(stamp), 'la date est écrite après le travail');
  /* Un second réveil dans l'heure ne refait rien : le cron et les requêtes
     partagent le même compteur. */
  const seen = log.length;
  await mod.default.scheduled({ cron: '0 3 * * *' }, env);
  assert.equal(log.length, seen);
});
