/* Liste des boutiques d'un fichier de sauvegarde, pour le sélecteur
   « Boutique (facultatif) » de la page d'administration.

   Le fichier ne quitte pas l'ordinateur : il est seulement relu ici, dans le
   navigateur, pour proposer ses boutiques avant l'envoi. Une ligne par compte
   (deux comptes d'un même nom de boutique restent deux lignes), le nom de la
   boutique quand le fichier en porte un, l'e-mail sinon.

   Le même fichier sert au contrôle local (`npm run check-local`) : la liste est
   donc vérifiée sur un vrai export, pas sur une copie de la logique. */
(function (root) {
  'use strict';

  function list(data) {
    const out = [];
    if (!data || typeof data !== 'object' || !data.tables) return out;
    const shops = new Map();
    const states = new Map();
    for (const r of Array.isArray(data.tables.state) ? data.tables.state : []) {
      try {
        const s = JSON.parse(String(r.json || '{}'));
        if (s && s.shop) states.set(String(r.user_id || ''), String(s.shop));
      } catch { /* boutique illisible : l'e-mail du compte suffit */ }
    }
    for (const u of Array.isArray(data.tables.users) ? data.tables.users : []) {
      /* Une ligne de compte peut dater d'avant l'e-mail : le numéro suffit. */
      const id = String(u.id || '');
      if (!id) continue;
      const who = String(u.email || u.phone || id);
      /* Une boutique qui porte déjà le texte du compte n'ajoute rien :
         « sans-boutique@… · sans-boutique@… » se lirait deux fois. */
      const shop = states.get(id);
      shops.set(id, shop && shop !== who ? `${shop} · ${who}` : who);
    }
    for (const [id, label] of shops) out.push({ id, label });
    /* Boutiques classées par nom : le sélecteur est plus facile à parcourir,
       surtout quand plusieurs comptes partagent le même nom de boutique. */
    out.sort((a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'fr', { sensitivity: 'base' }));
    return out;
  }

  root.RestoreShops = { list };
  if (typeof module === 'object' && module.exports) module.exports = { list };
}(typeof globalThis !== 'undefined' ? globalThis : this));
