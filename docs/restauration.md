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

Le fichier contient toutes les boutiques. Pour n'en reprendre qu'une :

1. ouvrez le JSON dans un éditeur de texte ;
2. dans `tables`, ne gardez que la ligne voulue de `users` **et** la ligne de `state`
   qui porte le même `user_id` (faites une copie du fichier avant) ;
3. envoyez ce fichier réduit : les autres boutiques ne sont pas touchées.

## 6. Limites

- Un envoi est plafonné à **2 Mo** : au-delà, découpez la restauration en plusieurs fichiers.
- Chaque table est lue et reprise à **20 000 lignes** au maximum ; `counts` indique le total réel.
- Aucune restauration n'est automatique ni planifiée : c'est une décision de l'administrateur.
- La restauration ne remplace pas une sauvegarde régulière : téléchargez un fichier au moins
  une fois par mois et gardez-le hors de l'application.

## 7. Si la connexion admin est perdue

La restauration ne touche pas `app_config`, donc elle ne peut pas rétablir un code admin.
Voies de secours, dans cet ordre :

1. le code personnel de `ADMIN_CODES` (secret Sites), qui passe avant toute empreinte ;
2. `ADMIN_CODE` (secret Sites), seulement si aucune empreinte n'a été posée en base ;
3. avec une session encore ouverte : Santé → « Revenir au code des secrets ».

## 8. Vérifier le mécanisme sans toucher la production

```bash
npm run check-local
```

Le contrôle démarre un Wrangler local sur une base de test hors du projet, exporte, puis
restaure ce même fichier : il vérifie le refus sans confirmation (400), la reprise du
fichier exporté (200, mêmes comptes) et l'impossibilité de restaurer les réglages.
