# Guide de restauration

Ce guide décrit comment revenir à une sauvegarde prise depuis **Santé → Sauvegarde des données**.
La restauration se fait **dans l'application**, pas en ligne de commande : l'hébergement
(Freebuff Sites) ne donne aucun accès direct à la base, donc `wrangler d1 execute --remote`
n'est pas disponible pour la production.

## 1. Ce que contient le fichier

`GET /api/admin/export?type=backup` renvoie un JSON daté (`sauvegarde-AAAA-MM-JJ….json`) :

| Table | Contenu | Restaurée ? |
|---|---|---|
| `users` | comptes, équipe, premium, options 2FA | **oui** |
| `state` | état d'une boutique : articles, ventes, clients, documents, réglages de la boutique | **oui** |
| `public_docs` | documents partagés par lien public | **oui** |
| `payments` | demandes Premium et leur statut | **oui** |
| `app_config` | réglages du serveur, dont l'empreinte du code admin | non |
| `ip_bans`, `login_locks` | blocages et verrous de connexion | non |
| `admin_log`, `installs`, `visits` | journaux et compteurs | non |

Les tables non restaurées le sont volontairement : un fichier ne doit pas pouvoir
réinstaller un mot de passe d'administration, une session ou lever un blocage.

## 2. Avant de restaurer

1. **Téléchargez d'abord une sauvegarde de l'état actuel.** La restauration remplace les
   lignes, elle ne propose pas d'annulation.
2. Vérifiez que le fichier est bien celui de cette application : il contient les clés
   `at`, `counts` et `tables`.
3. Prévenez les personnes qui utilisent l'application : une ligne remplacée pendant
   qu'un vendeur travaille peut être écrasée par sa prochaine sauvegarde.

## 3. Pas à pas

1. Ouvrez `/admin`, entrez votre e-mail et votre code.
2. Onglet **Santé** → carte **Sauvegarde des données**.
3. **Télécharger une sauvegarde** : gardez ce fichier de côté (état avant restauration).
4. Dans **Restaurer un fichier** :
   - choisissez le fichier `.json` ;
   - écrivez `RESTAURER` dans le champ de confirmation ;
   - cliquez **Restaurer ce fichier**.
5. Le message indique le nombre de lignes reprises par table, ou l'erreur exacte si un
   lot a été refusé. L'opération est notée dans le journal (`restore`).

## 4. Ce que fait exactement le serveur

- `INSERT OR REPLACE` par lots de 40 lignes, sur `users`, `state`, `public_docs` et `payments`.
- Une ligne du fichier remplace celle de **même identifiant** (même `id`, `user_id`, `token`, `ref`).
- Les lignes créées **après** la sauvegarde restent en place : la restauration répare, elle
  ne remet pas la base à une date passée.
- Une colonne inconnue de cette base arrête le lot concerné ; les autres tables continuent.
  Le message le dit, sans masquer le problème.

## 5. Restaurer une seule boutique

1. choisissez le fichier : la liste **Boutique (facultatif)** se remplit avec les
   boutiques du fichier (nom de la boutique et compte) ;
2. laissez « Toutes les boutiques du fichier » pour tout reprendre, ou choisissez
   une boutique (la liste est classée par nom, avec le nombre de lignes de chaque) ;
3. écrivez `RESTAURER`, puis cliquez **Restaurer ce fichier** ;
4. un dernier avertissement résume ce qui va être envoyé (boutique ou fichier
   entier, nombre de lignes) avant l'envoi.

Seules les lignes de cette boutique partent au serveur (compte, état, documents,
paiements) : les autres boutiques du fichier ne sont pas touchées. Pour revenir à
« toutes », rouvrez le fichier ou remettez la liste sur la première ligne.

La liste est fabriquée dans `public/restore-shops.js` : une ligne par compte (deux
comptes qui portent le même nom de boutique restent deux lignes distinctes), le nom
de la boutique quand le fichier en porte un, le compte seul sinon — une seule
fois, jamais « compte · compte ».
`npm run check-local` la vérifie sur un vrai export de la base de test.

## 5 bis. Un e-mail déjà pris

Un compte se reconnaît par son e-mail, qui est unique. Si, depuis la sauvegarde,
un autre compte a pris l'adresse d'un compte du fichier, la ligne est **ignorée** :
le message l'indique (`users: e-mail … déjà pris, ligne ignorée`) et le compte
actuel n'est jamais supprimé. Le reste du fichier revient normalement — sans
cette ligne de compte, donc sans sa boutique. Vérifiez alors dans **Comptes**
quelle adresse est en place avant de réessayer. La page Santé signale ces collisions
avant l'envoi, dans le sélecteur et dans l'avertissement final.

## 6. Rappel de sauvegarde

La carte **Sauvegarde des données** affiche la date du dernier fichier
téléchargé. Sans sauvegarde depuis la mise en service, ou si la dernière date de
plus de **30 jours**, la ligne passe en rouge : un fichier trop ancien ne rend pas
les ventes, les comptes ni les paiements créés depuis.

Aucun rappel ne part par e-mail ni par SMS : c'est un rappel à l'écran, dans la
page Santé.

## 7. Limites

- Un envoi est plafonné à **2 Mo** : au-delà, découpez la restauration en plusieurs fichiers.
- Chaque table est lue et reprise à **20 000 lignes** au maximum ; `counts` indique le total réel.
- Aucune restauration n'est automatique ni planifiée : c'est une décision de l'administrateur.
- La restauration ne remplace pas une sauvegarde régulière : téléchargez un fichier au moins
  une fois par mois et gardez-le hors de l'application.

## 8. Si la connexion admin est perdue

La restauration ne touche pas `app_config`, donc elle ne peut pas rétablir un code admin.
Voies de secours, dans cet ordre :

1. le code personnel de `ADMIN_CODES` (secret Sites), qui passe avant toute empreinte ;
2. `ADMIN_CODE` (secret Sites), seulement si aucune empreinte n'a été posée en base ;
3. avec une session encore ouverte : Santé → « Revenir au code des secrets ».

## 9. Vérifier le mécanisme sans toucher la production

```bash
npm run check-local
```

Le contrôle démarre un Wrangler local sur une base de test hors du projet, exporte, puis
restaure ce même fichier : il vérifie le refus sans confirmation (400), la reprise du
fichier exporté (200, mêmes comptes), l'impossibilité de restaurer les réglages, le
refus d'une ligne dont l'e-mail est déjà pris, et la date de sauvegarde dans Santé.
