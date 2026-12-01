// Tests des calculs qui décident de l'argent du commerçant, et de la fusion
// entre deux appareils. Aucune dépendance : node --test suffit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function charger() {
  const store = new Map();
  const ctx = {
    console,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: {
      addEventListener() {},
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {}, remove() {}, addEventListener() {} }),
      documentElement: {},
      body: { appendChild() {} },
      visibilityState: 'visible',
      title: '',
    },
    window: { addEventListener() {} },
    navigator: { onLine: true, serviceWorker: { register: () => Promise.resolve() } },
    location: { search: '', origin: 'http://localhost', pathname: '/' },
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval,
    __AC_TEST__: true,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('public/i18n.js'), ctx, { filename: 'i18n.js' });
  /* L'application ne charge que le français ; les tests vérifient les trois
     langues, donc on charge aussi les deux fichiers à la demande. */
  vm.runInContext(read('public/i18n-en.js'), ctx, { filename: 'i18n-en.js' });
  vm.runInContext(read('public/i18n-ar.js'), ctx, { filename: 'i18n-ar.js' });
  vm.runInContext(read('public/app.js'), ctx, { filename: 'app.js' });
  vm.runInContext(
    'globalThis.__ac = { creditOf, paidOf, paysOf, debtOf, totalDebt, qtyOf, vatOf, ttcOf, amountOf, money, fr, mergeStates, fresh, loadDB, saveDB, stateBytes, countRecords, methodLabel, methodOptions, figures, isoOf, todayISO, costKnownOf, bilans, invoiceDue, unpaidInvoices, saleFromInvoice, invoiceReminderText, remindLabel, remindQueue, invReminderTpl, remindStats, forgottenInvoices, remindDelay, pastSaleRecord, autoDue, supplierDueItems, logRemind, MAIL_LOG_MAX, mailLogCSV, filteredLog, logExportName, MAX_STATE, refSrc, inviteUrl, presentationUrl, parseCsv, csvPlan, outsideAt, db };',
    ctx,
  );
  return { ac: ctx.__ac, ctx };
}

const { ac, ctx } = charger();
const dansVm = (code) => vm.runInContext(code, ctx);

test('le crédit d’une vente tient compte des paiements échelonnés', () => {
  const vente = { total: 5000, paid: 2000, pays: [{ id: 'p1', amount: 1000 }] };
  assert.equal(ac.paysOf(vente), 1000);
  assert.equal(ac.paidOf(vente), 3000);
  assert.equal(ac.creditOf(vente), 2000);
});

test('une vente ne peut pas être encaissée au-delà de son total', () => {
  const vente = { total: 1000, paid: 2500 };
  assert.equal(ac.paidOf(vente), 1000);
  assert.equal(ac.creditOf(vente), 0);
});

test('une vente sans versement reste entièrement due', () => {
  assert.equal(ac.creditOf({ total: 7500 }), 7500);
  assert.equal(ac.paidOf({ total: 7500 }), 0);
});

test('la dette fournisseur ne devient jamais négative', () => {
  assert.equal(ac.debtOf({ amount: 30000, paid: 12000 }), 18000);
  assert.equal(ac.debtOf({ amount: 10000, paid: 15000 }), 0);
});

test('la TVA est appliquée au taux du document', () => {
  assert.equal(ac.vatOf({ total: 10000, vat: 18 }), 1800);
  assert.equal(ac.ttcOf({ total: 10000, vat: 18 }), 11800);
  assert.equal(ac.amountOf({ total: 10000, vat: 18 }), 11800);
  assert.equal(ac.amountOf({ total: 10000, vat: 0 }), 10000);
});

test('le stock est la somme des mouvements', () => {
  dansVm('db.moves = [{ id: "m1", pid: "p1", delta: 10 }, { id: "m2", pid: "p1", delta: -3 }, { id: "m3", pid: "p2", delta: 4 }];');
  assert.equal(ac.qtyOf({ id: 'p1' }), 7);
  assert.equal(ac.qtyOf({ id: 'p2' }), 4);
  assert.equal(ac.qtyOf({ id: 'absent' }), 0);
});

test('les montants gardent un séparateur insécable (arabe compris)', () => {
  assert.equal(ac.fr(5000), '5\u00a0000');
  assert.equal(ac.money(5000), '5\u00a0000 FCFA');
  assert.ok(!ac.fr(5000).includes(' '), 'aucune espace sécable ne doit séparer les milliers');
});

test('la fusion garde la version la plus récente de chaque enregistrement', () => {
  const local = ac.fresh();
  local.shop = 'Chez Awa';
  local.sales = [{ id: 's1', total: 5000, paid: 2000, u: 200 }];
  const remote = ac.fresh();
  remote.shop = 'Ancien nom';
  remote.sales = [{ id: 's1', total: 4000, paid: 4000, u: 100 }];
  const out = ac.mergeStates(local, remote);
  assert.equal(out.sales.length, 1);
  assert.equal(out.sales[0].total, 5000, 'la modification la plus récente gagne');
  assert.equal(out.shop, 'Chez Awa');
});

test('la fusion additionne les paiements partiels des deux appareils', () => {
  // `paid` est l'acompte versé à la vente, `pays` les versements suivants :
  // la fusion garde le plus gros acompte et réunit les versements des deux appareils.
  const local = ac.fresh();
  local.sales = [{ id: 's1', total: 5000, paid: 1000, pays: [{ id: 'p1', amount: 1000 }] }];
  const remote = ac.fresh();
  remote.sales = [{ id: 's1', total: 5000, paid: 1000, pays: [{ id: 'p2', amount: 500 }] }];
  const out = ac.mergeStates(local, remote);
  const vente = out.sales[0];
  assert.equal(vente.pays.length, 2, 'les deux versements sont conservés');
  assert.equal(ac.paidOf(vente), 2500);
  assert.equal(ac.creditOf(vente), 2500);
});

test('la fusion ne dépasse jamais le total de la vente', () => {
  const local = ac.fresh();
  local.sales = [{ id: 's1', total: 5000, paid: 4000, pays: [{ id: 'p1', amount: 4000 }] }];
  const remote = ac.fresh();
  remote.sales = [{ id: 's1', total: 5000, paid: 5000 }];
  const out = ac.mergeStates(local, remote);
  assert.equal(ac.paidOf(out.sales[0]), 5000);
  assert.equal(ac.creditOf(out.sales[0]), 0);
});

test('une suppression ne revient pas après fusion (pierre tombale)', () => {
  const local = ac.fresh();
  local.tomb = [{ id: 's9', k: 'sales', u: 1 }];
  const remote = ac.fresh();
  remote.sales = [];
  const out = ac.mergeStates(local, remote);
  assert.equal(out.sales.filter((s) => s.id === 's9').length, 0);
});

test('la fusion garde la révision la plus haute et la boutique distante si la locale est vide', () => {
  const local = ac.fresh();
  local.meta.rev = 2;
  const remote = ac.fresh();
  remote.shop = 'Boutique distante';
  remote.meta.rev = 7;
  const out = ac.mergeStates(local, remote);
  assert.equal(out.meta.rev, 7);
  assert.equal(out.shop, 'Boutique distante');
});

test('la date du jour suit le calendrier local, pas UTC', () => {
  const locale = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  assert.equal(dansVm('todayISO()'), locale);
});

test('les moyens de paiement sont traduits sans changer la valeur enregistrée', () => {
  assert.equal(dansVm('methodLabel("Espèces")'), 'Espèces');
  dansVm('db.settings.lang = "ar"');
  assert.equal(dansVm('methodLabel("Espèces")'), 'نقدًا');
  assert.equal(dansVm('methodLabel("Banque")'), 'بنك');
  assert.equal(dansVm('methodLabel("Wave")'), 'Wave', 'un nom de service ne change pas');
  assert.ok(dansVm('methodOptions("Espèces")').includes('value="Espèces"'), 'la valeur envoyée au serveur reste en français');
  dansVm('db.settings.lang = "en"');
  assert.equal(dansVm('methodLabel("Espèces")'), 'Cash');
  dansVm('db.settings.lang = "fr"');
});

test('les trois langues exposent les mêmes clés de traduction', () => {
  // JSON.stringify évite de comparer des tableaux créés dans le contexte vm.
  const cles = JSON.parse(dansVm('JSON.stringify({ fr: Object.keys(I18N.fr), en: Object.keys(I18N.en), ar: Object.keys(I18N.ar) })'));
  const manquantes = (autre) => cles.fr.filter((k) => !cles[autre].includes(k));
  assert.deepEqual(manquantes('en'), [], 'clés absentes en anglais');
  assert.deepEqual(manquantes('ar'), [], 'clés absentes en arabe');
  const vides = ['fr', 'en', 'ar'].flatMap((l) => cles[l]
    .filter((k) => String(dansVm(`I18N.${l}[${JSON.stringify(k)}]`)).trim() === '')
    .map((k) => l + ':' + k));
  assert.deepEqual(vides, [], 'aucune traduction vide');
});

test('la sauvegarde locale signale un état trop volumineux', () => {
  dansVm('db.sales = [{ id: "zz", total: 1, note: "x".repeat(1900000) }];');
  ac.saveDB(false);
  assert.equal(ac.stateBytes() > ac.MAX_STATE, true);
  assert.equal(ac.db.meta.tooBig, true, 'le drapeau doit suivre la taille réelle');
  dansVm('db.sales = [];');
  ac.saveDB(false);
  assert.equal(ac.db.meta.tooBig, false, 'le drapeau doit retomber après nettoyage');
});

/* --- bénéfice et trésorerie : les deux erreurs trouvées à l'audit --- */
const viderPeriode = (code) => {
  dansVm(`db.expenses = []; db.debts = []; db.withdrawals = []; db.products = []; db.moves = []; ${code}`);
};

test('un achat de marchandise n’est pas compté deux fois dans le bénéfice', () => {
  viderPeriode(`db.sales = [{ id: 's1', date: todayISO(), total: 80000, cost: 50000, costKnown: true, paid: 80000 }];
    db.expenses = [{ id: 'e1', date: todayISO(), amount: 50000, label: 'Marchandise' }];`);
  const f = dansVm('figures("jour")');
  assert.equal(f.ca, 80000, 'chiffre d’affaires');
  assert.equal(f.cogs, 50000, 'coût des articles vendus');
  assert.equal(f.dep, 50000, 'la dépense reste visible');
  assert.equal(f.purchases, 50000, 'achats de marchandises isolés');
  assert.equal(f.profit, 30000, 'marge réelle : 80 000 − 50 000');
});

test('le bénéfice retranche quand même les autres dépenses', () => {
  viderPeriode(`db.sales = [{ id: 's2', date: todayISO(), total: 80000, cost: 50000, costKnown: true, paid: 80000 }];
    db.expenses = [{ id: 'e2', date: todayISO(), amount: 50000, label: 'Marchandise' },
                   { id: 'e3', date: todayISO(), amount: 7000, label: 'Loyer' }];`);
  const f = dansVm('figures("jour")');
  assert.equal(f.profit, 23000, '30 000 de marge − 7 000 de loyer');
});

test('une vente d’un mois précédent encaissée ce mois-ci entre dans la trésorerie', () => {
  const vieux = dansVm('(() => { const d = new Date(); d.setMonth(d.getMonth() - 1); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); })()');
  viderPeriode(`db.sales = [{ id: 's3', date: ${JSON.stringify(vieux)}, total: 10000, cost: 0, costKnown: true, paid: 0, pays: [{ id: 'p1', amount: 10000, u: Date.now() }] }];`);
  const f = dansVm('figures("mois")');
  assert.equal(f.ca, 0, 'la vente ne gonfle pas le CA du mois');
  assert.equal(f.cash, 10000, 'mais l’argent reçu ce mois est compté');
});

test('le bilan n’affiche qu’une seule ligne d’argent dehors', () => {
  viderPeriode(`db.sales = [{ id: 's5', date: todayISO(), total: 5000, cost: 1000, costKnown: true, paid: 3500 }];`);
  const f = dansVm('figures("tout")');
  assert.equal(f.due, 1500, 'reste dû sur les ventes de la période');
  const html = dansVm('bilans()');
  assert.equal((html.match(/On me doit encore/g) || []).length, 1, 'une seule ligne');
  assert.ok(!html.includes('Argent dehors'), 'le doublon est supprimé');
});

test('un coût à zéro est traité comme un coût inconnu', () => {
  assert.equal(ac.costKnownOf(0), false, '0 ne renseigne rien sur le bénéfice');
  assert.equal(ac.costKnownOf(1200), true);
  viderPeriode(`db.sales = [{ id: 's6', date: todayISO(), total: 5000, cost: 0, costKnown: false, paid: 5000 }];`);
  assert.equal(dansVm('figures("jour")').unknownCost.length, 1, 'la vente doit être signalée');
});

test('la trésorerie ne compte jamais plus que le total d’une vente', () => {
  viderPeriode(`db.sales = [{ id: 's4', date: todayISO(), total: 10000, cost: 0, costKnown: true, paid: 10000,
    pays: [{ id: 'p2', amount: 5000, u: Date.now() }] }];`);
  const f = dansVm('figures("jour")');
  assert.equal(f.cash, 10000, 'acompte + versement plafonnés au total');
});

/* --- factures payées : elles n'entrent dans le CA qu'une fois réglées --- */

test('une facture payée entre dans le CA du mois du règlement', () => {
  viderPeriode(`db.sales = []; db.docs = [
    { id: 'f1', kind: 'FAC', date: '2026-01-05', paidDate: todayISO(), total: 50000, vat: 0, lines: [] },
    { id: 'f2', kind: 'FAC', date: todayISO(), total: 30000, vat: 0, lines: [] },
    { id: 'f3', kind: 'DEV', date: todayISO(), paidDate: todayISO(), total: 9999, vat: 0, lines: [] }];`);
  const f = dansVm('figures("jour")');
  assert.equal(f.inv, 50000, 'seule la facture payée compte');
  assert.equal(f.ca, 50000, 'elle entre dans le chiffre d’affaires');
  assert.equal(f.cash, 50000, 'et dans l’encaissé');
  assert.ok(dansVm('bilans()').includes('dont factures payées'), 'la ligne est visible au bilan');
});

test('une facture compte dans le mois où elle est réglée, pas celui de son émission', () => {
  viderPeriode(`db.sales = []; db.docs = [{ id: 'f4', kind: 'FAC', date: '2026-01-05', paidDate: '2026-02-10', total: 20000, vat: 0, lines: [] }];`);
  assert.equal(dansVm('figures("mois", "2026-01")').ca, 0, 'émise en janvier, pas encore payée');
  assert.equal(dansVm('figures("mois", "2026-02")').ca, 20000, 'le règlement de février compte');
});

test('le rapport mensuel reste disponible sur un mois sans données', () => {
  viderPeriode(`db.sales = []; db.expenses = []; db.docs = []; db.withdrawals = [];`);
  const f = dansVm('figures("mois", "2020-03")');
  assert.equal(f.ca, 0);
  assert.equal(f.profit, 0);
  assert.ok(dansVm('monthsWithData()').includes(dansVm('todayISO().slice(0, 7)')));
});

/* --- facture convertie en vente : une seule source de revenu --- */

test('une facture transformée en vente n’est pas comptée deux fois', () => {
  viderPeriode(`db.sales = [{ id: 's9', date: todayISO(), total: 50000, cost: 0, costKnown: false, paid: 50000 }];
    db.docs = [{ id: 'f9', kind: 'FAC', date: todayISO(), paidDate: todayISO(), saleId: 's9', total: 50000, vat: 0, lines: [] }];`);
  const f = dansVm('figures("jour")');
  assert.equal(f.inv, 0, 'la facture liée est ignorée');
  assert.equal(f.ca, 50000, 'seule la vente compte');
});

test('une facture impayée est un dû mais pas encore un revenu', () => {
  viderPeriode(`db.sales = []; db.docs = [{ id: 'f7', kind: 'FAC', date: todayISO(), total: 20000, vat: 0, lines: [] }];`);
  const f = dansVm('figures("jour")');
  assert.equal(f.ca, 0, 'pas encore un revenu');
  assert.equal(f.invDue, 20000, 'mais un montant à réclamer');
  assert.equal(dansVm('invoiceDue()'), 20000);
  assert.ok(dansVm('bilans()').includes(dansVm('money(20000)')), 'le bilan affiche la facture impayée');
});

/* --- facture → vente : coût et moyen de paiement --- */

test('une facture payée avec coût produit une vente soldée au bon prix', () => {
  viderPeriode(`db.sales = []; db.docs = [{ id: 'f5', kind: 'FAC', number: 'FAC-5', date: isoOf(new Date(Date.now() - 5 * 86400000)),
    paidDate: todayISO(), total: 30000, vat: 0, cost: 12000, party: 'Awa', lines: [] }];`);
  const d = dansVm('db.docs[0]');
  const s = { ...dansVm('saleFromInvoice(db.docs[0], "Wave")') };
  assert.equal(s.total, 30000);
  assert.equal(s.paid, 30000, 'facture payée : vente soldée');
  assert.equal(s.date, d.paidDate, 'à la date du règlement');
  assert.equal(s.method, 'Wave', 'le moyen de paiement est celui choisi');
  assert.equal(dansVm('costKnownOf')(s.cost), true, 'coût saisi : bénéfice réel');
  assert.equal(s.docId, 'f5', 'la vente pointe vers sa facture');
});

test('une facture impayée devient une vente à crédit sans coût connu', () => {
  viderPeriode(`db.sales = []; db.docs = [{ id: 'f6', kind: 'FAC', number: 'FAC-6', date: todayISO(), total: 8000, vat: 0, party: 'Koffi', lines: [] }];`);
  const s = { ...dansVm('saleFromInvoice(db.docs[0], "")') };
  assert.equal(s.paid, 0, 'rien d’encaissé');
  assert.equal(dansVm('costKnownOf')(s.cost), false, 'coût 0 = inconnu, pas gratuit');
  dansVm('db.docs[0].saleId = "s-test"');
  assert.equal(dansVm('invoiceDue()'), 0, 'plus rien à réclamer après conversion');
});

/* --- relance d'une facture impayée --- */

test('la relance d’une facture est courtoise et reprend la facture', () => {
  viderPeriode(`db.sales = []; db.shop = 'Chez Awa'; db.settings.phone = '07 00 00 00 00';
    db.docs = [{ id: 'f3', kind: 'FAC', number: 'FAC-2026-003', date: todayISO(), total: 25000, vat: 0, party: 'Koffi', lines: [] }];`);
  const text = dansVm('invoiceReminderText(db.docs[0])');
  assert.match(text, /^Bonjour Koffi,/);
  assert.ok(text.includes('FAC-2026-003'), 'le numéro de la facture');
  assert.ok(text.includes(dansVm('money(25000)')), 'le montant');
  assert.ok(text.includes(dansVm('dayFR(db.docs[0].date)')), 'la date de la facture');
  assert.ok(text.includes('Chez Awa'), 'la boutique signe le message');
  assert.ok(text.includes('07 00 00 00 00'), 'le téléphone de la boutique');
  assert.ok(text.includes('ne pas tenir compte'), 'une porte de sortie si déjà payée');
  assert.ok(!text.includes('['), 'aucun champ non remplacé');
});

/* --- date de la dernière relance --- */

test('la date de la dernière relance se lit en clair', () => {
  viderPeriode(`db.sales = []; db.docs = [
    { id: 'a', kind: 'FAC', number: 'FAC-1', date: todayISO(), total: 1000, vat: 0, lines: [], party: 'A' },
    { id: 'b', kind: 'FAC', number: 'FAC-2', date: todayISO(), total: 1000, vat: 0, lines: [], party: 'B', remindedAt: todayISO() },
    { id: 'c', kind: 'FAC', number: 'FAC-3', date: todayISO(), total: 1000, vat: 0, lines: [], party: 'C', remindedAt: isoOf(new Date(Date.now() - 86400000)) },
    { id: 'd', kind: 'FAC', number: 'FAC-4', date: todayISO(), total: 1000, vat: 0, lines: [], party: 'D', remindedAt: isoOf(new Date(Date.now() - 3 * 86400000)) }];`);
  assert.equal(dansVm('remindLabel(db.docs[0])'), 'jamais relancée');
  assert.equal(dansVm('remindLabel(db.docs[1])'), 'relancée aujourd’hui');
  assert.equal(dansVm('remindLabel(db.docs[2])'), 'relancée hier');
  assert.equal(dansVm('remindLabel(db.docs[3])'), 'relancée il y a 3 jours');
  assert.equal(dansVm('remindLabel(null)'), 'jamais relancée');
});

/* --- relance groupée et texte modifiable --- */

test('la relance groupée ne reprend que les factures à relancer', () => {
  viderPeriode(`db.sales = []; db.docs = [
    { id: 'q1', kind: 'FAC', number: 'A', date: isoOf(new Date(Date.now() - 10 * 86400000)), total: 1000, vat: 0, lines: [], party: 'A' },
    { id: 'q2', kind: 'FAC', number: 'B', date: todayISO(), total: 1000, vat: 0, lines: [], party: 'B', remindedAt: todayISO() },
    { id: 'q3', kind: 'FAC', number: 'C', date: isoOf(new Date(Date.now() - 20 * 86400000)), total: 1000, vat: 0, lines: [], party: 'C', remindedAt: isoOf(new Date(Date.now() - 8 * 86400000)) },
    { id: 'q4', kind: 'FAC', number: 'D', date: todayISO(), total: 1000, vat: 0, lines: [], party: 'D', paidDate: todayISO() },
    { id: 'q5', kind: 'FAC', number: 'E', date: todayISO(), total: 1000, vat: 0, lines: [], party: 'E', remindedAt: isoOf(new Date(Date.now() - 3 * 86400000)) }];`);
  assert.equal(dansVm('remindQueue().map((d) => d.id).join(",")'), 'q3,q1',
    'la plus ancienne d’abord ; ni les payées, ni celles relancées cette semaine');
});

test('le texte de relance des factures est modifiable et se réinitialise', () => {
  viderPeriode(`db.sales = []; db.docs = [{ id: 'f8', kind: 'FAC', number: 'FAC-8', date: todayISO(), total: 5000, vat: 0, party: 'Awa', lines: [] }];
    db.settings.invReminder = { fr: 'Rappel : [Montant] pour [Numéro Facture], merci [Nom du Client].' };`);
  assert.equal(dansVm('invoiceReminderText(db.docs[0])'),
    `Rappel : ${dansVm('money(5000)')} pour FAC-8, merci Awa.`, 'le texte saisi est utilisé');
  dansVm('db.settings.invReminder = { fr: "   " }');
  assert.ok(dansVm('invoiceReminderText(db.docs[0])').includes('Bonjour Awa'),
    'un texte vide revient au modèle par défaut');
  dansVm('db.settings.invReminder = {}');
  assert.ok(dansVm('invReminderTpl()').includes('[Numéro Facture]'), 'le modèle par défaut garde ses variables');
});

/* --- alerte des factures oubliées et bilan des relances --- */

test('l’alerte signale les factures oubliées, pas les récentes', () => {
  viderPeriode(`db.sales = []; db.docs = [
    { id: 'g1', kind: 'FAC', number: 'G1', date: isoOf(new Date(Date.now() - 10 * 86400000)), total: 1000, vat: 0, lines: [], party: 'A' },
    { id: 'g2', kind: 'FAC', number: 'G2', date: isoOf(new Date(Date.now() - 3 * 86400000)), total: 1000, vat: 0, lines: [], party: 'B' },
    { id: 'g3', kind: 'FAC', number: 'G3', date: isoOf(new Date(Date.now() - 20 * 86400000)), total: 1000, vat: 0, lines: [], party: 'C', remindedAt: isoOf(new Date(Date.now() - 2 * 86400000)) }];`);
  assert.equal(dansVm('forgottenInvoices().map((d) => d.id).join(",")'), 'g1',
    'une facture de 3 jours attend son échéance, une relancée cette semaine est écartée');
});

test('le bilan des relances dit ce qui a été payé après un rappel', () => {
  viderPeriode(`const D = (n) => isoOf(new Date(Date.now() - n * 86400000));
    db.sales = [{ id: 's4', date: D(3), total: 4000, paid: 4000, cost: 0, costKnown: false }];
    db.docs = [
      { id: 'r1', kind: 'FAC', number: 'R1', date: D(20), total: 10000, vat: 0, lines: [], party: 'A', remindedAt: D(10), paidDate: D(4) },
      { id: 'r2', kind: 'FAC', number: 'R2', date: D(9), total: 5000, vat: 0, lines: [], party: 'B', remindedAt: D(5) },
      { id: 'r3', kind: 'FAC', number: 'R3', date: D(30), total: 20000, vat: 0, lines: [], party: 'C', remindedAt: D(2), paidDate: D(1) },
      { id: 'r4', kind: 'FAC', number: 'R4', date: D(12), total: 4000, vat: 0, lines: [], party: 'D', remindedAt: D(6), saleId: 's4' }];`);
  const s = dansVm('remindStats("tout")');
  assert.equal(s.count, 4, 'quatre factures relancées');
  assert.equal(s.amount, 39000);
  assert.equal(s.paid, 3, 'deux réglées sur facture, une par sa vente');
  assert.equal(s.paidAmount, 34000);
  assert.equal(s.unpaid, 1);
  assert.equal(s.unpaidAmount, 5000);
  assert.equal(s.rate, 87);
  assert.equal(dansVm('remindStats("jour").count'), 0, 'rien de relancé aujourd’hui');
});

/* --- délai de relance réglable --- */

test('le délai de relance se règle et décide de la file', () => {
  viderPeriode(`db.sales = []; db.settings.invRemindDays = 7; db.docs = [
    { id: 'v1', kind: 'FAC', number: 'V1', date: isoOf(new Date(Date.now() - 5 * 86400000)), total: 1000, vat: 0, lines: [], party: 'A', clientEmail: 'a@x.ci' },
    { id: 'v2', kind: 'FAC', number: 'V2', date: isoOf(new Date(Date.now() - 10 * 86400000)), total: 1000, vat: 0, lines: [], party: 'B', clientEmail: 'b@x.ci' },
    { id: 'v3', kind: 'FAC', number: 'V3', date: isoOf(new Date(Date.now() - 10 * 86400000)), total: 1000, vat: 0, lines: [], party: 'C' }];`);
  assert.equal(dansVm('remindDelay()'), 7, '7 jours par défaut');
  assert.equal(dansVm('remindQueue().map((d) => d.id).join(",")'), 'v2,v3', 'la plus ancienne d’abord');
  dansVm('db.settings.invRemindDays = 3');
  assert.equal(dansVm('remindDelay()'), 3);
  assert.equal(dansVm('remindQueue().map((d) => d.id).join(",")'), 'v2,v3,v1',
    'un délai plus court fait entrer la facture de 5 jours');
  dansVm('db.settings.invRemindDays = 7');
});

test('une facture réglée avant sa relance n’est pas comptée impayée', () => {
  viderPeriode(`db.sales = []; db.docs = [{ id: 'x1', kind: 'FAC', number: 'X1', date: isoOf(new Date(Date.now() - 20 * 86400000)),
    total: 3000, vat: 0, lines: [], party: 'A',
    paidDate: isoOf(new Date(Date.now() - 8 * 86400000)), remindedAt: todayISO() }];`);
  const s = dansVm('remindStats("tout")');
  assert.equal(s.count, 1, 'une facture relancée');
  assert.equal(s.paid, 0, 'payée avant le rappel : pas « payée après »');
  assert.equal(s.unpaid, 0, 'et pas « encore impayée » non plus');
});

/* --- journal des relances --- */

test('chaque relance est journalisée et le journal reste borné', () => {
  dansVm('db.mailLog = []');
  dansVm('logRemind({ number: "FAC-1", party: "A", amount: 1000, channel: "wa", to: "0700", ok: true })');
  const log = dansVm('db.mailLog').map((e) => ({ ...e }));
  assert.equal(log.length, 1);
  assert.equal(log[0].channel, 'wa');
  assert.equal(log[0].ok, true);
  assert.equal(log[0].amount, 1000);
  assert.ok(log[0].at > 0, 'horodaté');
  dansVm('for (let i = 0; i < 400; i++) logRemind({ number: "X" + i, amount: 1, channel: "email", ok: false })');
  assert.equal(dansVm('db.mailLog.length'), dansVm('MAIL_LOG_MAX'), 'journal borné');
  assert.equal(dansVm('db.mailLog[db.mailLog.length - 1].number'), 'X399', 'les plus récentes sont gardées');
  dansVm('db.mailLog = []');
});

/* --- export du journal --- */

test('le journal des relances s’exporte en CSV lisible', () => {
  /* L'export ne dépend pas des filtres à l'écran : on les remet à zéro, sinon
     les relances de novembre sortent du filtre « ce mois-ci » en décembre. */
  dansVm(`logChannel = 'all'; logResult = 'all'; logPeriod = 'tout'; db.mailLog = [
    { id: 'l1', at: Date.parse('2026-11-17T10:30:00'), number: 'FAC-1', party: 'Awa "A"', amount: 5000, channel: 'wa', to: '0700', ok: true },
    { id: 'l2', at: Date.parse('2026-11-17T11:00:00'), number: 'FAC-2', party: 'Koffi', amount: 2000, channel: 'email', to: 'k@x.ci', ok: false }];`);
  const lines = dansVm('mailLogCSV()').split('\r\n');
  assert.equal(lines.length, 3, 'en-tête + deux relances');
  assert.ok(lines[0].includes('"Date"') && lines[0].includes('"Montant"') && lines[0].includes('"Résultat"'));
  assert.ok(lines[1].includes('"FAC-1"') && lines[1].includes('"5000"') && lines[1].includes('"Réussi"'));
  assert.ok(lines[1].includes('"Awa ""A"""'), 'guillemets échappés pour Excel');
  assert.ok(lines[2].includes('"Échec"') && lines[2].includes('"k@x.ci"'));
  dansVm('db.mailLog = []');
});

/* --- filtres du journal --- */

test('le journal se filtre par canal, résultat et période', () => {
  dansVm(`db.docs = (db.docs || []).filter((d) => d.id !== 'z1').concat([{ id: 'z1', kind: 'FAC', number: 'Z1', date: todayISO(), total: 1000, vat: 0, party: 'A', lines: [] }]);
    db.mailLog = [
      { id: 'f1', at: Date.now() - 1000, docId: 'z1', number: 'Z1', party: 'A', amount: 1000, channel: 'email', to: 'a@x.ci', ok: false },
      { id: 'f2', at: Date.now() - 2000, docId: 'z1', number: 'Z1', party: 'A', amount: 1000, channel: 'email', to: 'a@x.ci', ok: true },
      { id: 'f3', at: Date.now() - 3000, docId: 'z1', number: 'Z1', party: 'A', amount: 1000, channel: 'wa', to: '0700', ok: true }];
    logChannel = 'all'; logResult = 'all'; logPeriod = 'tout';`);
  assert.equal(dansVm('filteredLog().length'), 3, 'sans filtre');
  dansVm('logChannel = "email"');
  assert.equal(dansVm('filteredLog().length'), 2, 'canal e-mail');
  dansVm('logResult = "fail"');
  assert.equal(dansVm('filteredLog().length'), 1, 'e-mail en échec');
  dansVm('logChannel = "all"; logResult = "all"; logPeriod = "jour"');
  assert.equal(dansVm('filteredLog().length'), 3, 'tout est du jour');
  dansVm('logPeriod = "tout"; logChannel = "wa"; logResult = "fail"');
  assert.equal(dansVm('filteredLog().length'), 0, 'combinaison vide');
  dansVm('db.mailLog = []; db.docs = db.docs.filter((d) => d.id !== "z1"); logChannel = "all"; logResult = "all"; logPeriod = "tout"');
});

/* --- nom d'export et logo de l'en-tête --- */

test('le nom de l’export dit ce que le fichier contient', () => {
  dansVm('logChannel = "email"; logResult = "fail"; logPeriod = "tout"');
  assert.equal(dansVm('logExportName()'), 'relances-email-echecs-tout.csv');
  dansVm('logChannel = "all"; logResult = "ok"; logPeriod = "mois"');
  assert.equal(dansVm('logExportName()'), `relances-reussis-${dansVm('todayISO().slice(0,7)')}.csv`);
  dansVm('logChannel = "wa"; logResult = "all"; logPeriod = "tout"');
  assert.equal(dansVm('logExportName()'), 'relances-whatsapp-tout.csv');
  dansVm('logChannel = "all"; logResult = "all"; logPeriod = "tout"');
  assert.equal(dansVm('logExportName()'), 'relances-tout.csv');
});


test('le lien d’invitation garde le code du parrain', () => {
  assert.equal(ac.refSrc('AWA7'), 'p-awa7');
  assert.equal(ac.inviteUrl('AWA7'), 'http://localhost/presentation?src=p-awa7');
  assert.ok(ac.inviteUrl('').endsWith('/presentation'), 'sans code : pas de canal');
  assert.ok(!ac.presentationUrl('doc').includes('p-'), 'la marque des documents n’est pas un parrainage');
});

test('une vente passée garde sa date et ne crée ni stock ni dette', () => {
  const s = ac.pastSaleRecord({ date: '2026-03-04', product: ' Savon ', total: 5000, today: '2026-11-22' });
  assert.equal(s.date, '2026-03-04');
  assert.equal(s.total, 5000);
  assert.equal(s.paid, 5000);
  assert.equal(ac.creditOf(s), 0);
  assert.equal(s.product, 'Savon');
  assert.equal(s.qty, 1);
  assert.equal(s.pid, '');
});

test('une vente passée refuse un montant vide, une date vide ou une date future', () => {
  assert.equal(ac.pastSaleRecord({ date: '2026-03-04', total: 0, today: '2026-11-22' }), null);
  assert.equal(ac.pastSaleRecord({ date: '', total: 1000, today: '2026-11-22' }), null);
  assert.equal(ac.pastSaleRecord({ date: '2026-12-01', total: 1000, today: '2026-11-22' }), null);
  assert.equal(ac.pastSaleRecord({ date: '2026-03-04', total: -50, today: '2026-11-22' }), null);
});

test('la relance programmée attend l’heure, le bon jour et une seule fois par jour', () => {
  const base = { autoRemind: true, autoRemindHour: 9 };
  assert.equal(ac.autoDue(new Date(2026, 10, 22, 8, 0), base), false, 'trop tôt');
  assert.equal(ac.autoDue(new Date(2026, 10, 22, 9, 0), base), true, 'heure atteinte');
  assert.equal(ac.autoDue(new Date(2026, 10, 22, 18, 0), { ...base, autoRemindDay: '2026-11-22' }), false, 'déjà fait');
  assert.equal(ac.autoDue(new Date(2026, 10, 22, 9, 0), { autoRemind: false, autoSupRemind: false }), false, 'désactivé');
  assert.equal(ac.autoDue(new Date(2026, 10, 22, 19, 0), { autoSupRemind: true, autoRemindHour: 18 }), true, 'fournisseur seul');
  /* 22/11/2026 est un dimanche (7) : une programmation du lundi ne part pas. */
  assert.equal(ac.autoDue(new Date(2026, 10, 22, 9, 0), { ...base, autoRemindEvery: 'semaine', autoRemindWeekday: 1 }), false);
  assert.equal(ac.autoDue(new Date(2026, 10, 23, 9, 0), { ...base, autoRemindEvery: 'semaine', autoRemindWeekday: 1 }), true);
});

test('la relance fournisseur ne garde que les numéros et les restes dus', () => {
  const items = ac.supplierDueItems([
    { supplier: 'Grossiste', amount: 30000, paid: 10000 },
    { supplier: 'Grossiste', amount: 5000, paid: 5000 },
    { supplier: 'SansNumero', amount: 9000, paid: 0 },
  ], [{ name: 'Grossiste', phone: '+225 07 00 00 00 00' }, { name: 'SansNumero', phone: '' }]);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'Grossiste');
  assert.equal(items[0].rest, 20000);
  assert.equal(items[0].phone, '+225 07 00 00 00 00');
});

test('le lecteur CSV gère BOM, point-virgule, virgule et guillemets', () => {
  const rows = ac.parseCsv('\ufeffnom;prix de vente\r\n"Savon, doux";1500\r\nCafé;2000\r\n');
  assert.equal(rows.length, 3, 'en-tête et deux lignes');
  /* Les tableaux viennent d'un autre contexte VM : les recopier pour que
     l'égalité profonde compare les valeurs et non le prototype. */
  assert.deepEqual([...rows[0]], ['nom', 'prix de vente']);
  assert.deepEqual([...rows[1]], ['Savon, doux', '1500'], 'virgule protégée par les guillemets');
  assert.deepEqual([...rows[2]], ['Café', '2000']);
  const commas = ac.parseCsv('nom,telephone\n"Awa ""la grande""",0700000000');
  assert.deepEqual([...commas[1]], ['Awa "la grande"', '0700000000'], 'guillemets doublés');
});

test('le plan CSV reconnaît articles et clients par leurs en-têtes', () => {
  const plan = ac.csvPlan("nom;prix d'achat;prix de vente;quantité;seuil;téléphone;adresse\nSavon;700;1000;12;3;0700000000;Adjamé\n");
  assert.equal(plan.products.length, 1);
  assert.equal(plan.parties.length, 1);
  assert.equal(plan.products[0].name, 'Savon');
  assert.equal(plan.products[0].buy, 700);
  assert.equal(plan.products[0].sell, 1000);
  assert.equal(plan.products[0].qty, 12);
  assert.equal(plan.products[0].alert, 3);
  assert.equal(plan.parties[0].phone, '0700000000');
  assert.equal(plan.parties[0].address, 'Adjamé');
  /* Un fichier de contacts seuls ne crée pas d'articles. */
  const contacts = ac.csvPlan('nom;téléphone\nAwa;0700000000\n');
  assert.equal(contacts.products.length, 0);
  assert.equal(contacts.parties.length, 1);
  /* Un fichier d'articles seuls ne crée pas de clients. */
  const articles = ac.csvPlan('nom;prix de vente\nSavon;1000\n');
  assert.equal(articles.products.length, 1);
  assert.equal(articles.parties.length, 0);
});

test('les horaires d’ouverture couvrent le jour et la nuit', () => {
  const jour = { hoursAlert: true, openFrom: 8, openTo: 20 };
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 9, 0), jour), false, '9 h : ouvert');
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 20, 0), jour), true, '20 h : fermé');
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 7, 59), jour), true, '7 h 59 : fermé');
  const nuit = { hoursAlert: true, openFrom: 22, openTo: 6 };
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 23, 0), nuit), false, '23 h : ouvert la nuit');
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 3, 0), nuit), false, '3 h : ouvert la nuit');
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 12, 0), nuit), true, 'midi : fermé');
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 12, 0), { ...jour, hoursAlert: false }), false, 'alerte désactivée');
  assert.equal(ac.outsideAt(new Date(2026, 0, 5, 12, 0), { hoursAlert: true, openFrom: 8, openTo: 8 }), false, 'journée entière');
});
