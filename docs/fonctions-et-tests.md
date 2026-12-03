# Assistant Commercial — application en ligne

Adresse de production : https://site-a48ebaa71ce945cc8ab9ac9be7f59aa8.freebuff.page

Adresse d'aperçu (base séparée) : https://site-76790ebf295d4dc6ace09a7ebc4544ad.freebuff.page

Adresse unique : `site.config.json`. `npm run site-url` recopie cette adresse dans les pages publiques, les pages légales, le sitemap, `robots.txt` et cette documentation ; `npm run site-url -- --check` échoue si une autre adresse y subsiste. `build.js` et `server.js` lisent le même fichier.

Code : dépôt `ysilue2002/mon-budget-famille`, branche `assistant-commercial`.
L'ancienne application n'y existe plus.

## Ce qui est fait et vérifié

| Exigence du cahier des charges | État |
| --- | --- |
| PWA installable, hors ligne | Fait : manifeste, service worker, ouverture sans réseau |
| **Compte avec e-mail et numéro de téléphone** | **Fait, testé** : création, connexion, déconnexion |
| **Synchronisation entre appareils** | **Fait, testé** : envoi, récupération, rafraîchissement automatique et fusion écriture par écriture |
| **Mot de passe oublié** | **Fait, testé côté application** : lien par e-mail valable 1 heure ; envoi à activer avec une clé Resend |
| Accueil : choix de la langue puis connexion | Fait, testé : français / anglais / arabe, puis connexion ou création de compte **obligatoire** |
| Connexion par e-mail **ou** par téléphone | Fait, testé : un seul champ accepte l'un ou l'autre |
| Informations de la société | Fait : pays, ville, quartier, adresse, forme de société, repris sur les documents |
| Monnaie selon le pays | Fait : déduite du pays (pas de liste de monnaies), appliquée à tous les montants |
| Bouton Paramètres dans la barre | Fait : sixième bouton en bas, ouvre le profil et la déconnexion depuis n'importe quel écran |
| Logo de la boutique | Fait : choisi dans Réglages, affiché en haut des devis et factures imprimés |
| Aperçu avant impression | Fait, testé : logo et informations de la société, choix A4 ou ticket 58 mm |
| Changement de mot de passe | Fait, testé : depuis Réglages, avec le mot de passe actuel, sans e-mail |
| Dupliquer un document | Fait, testé : copie un devis ou une facture avec un nouveau numéro et la date du jour |
| PDF par WhatsApp | Fait : vrai fichier PDF, partagé via le menu du téléphone (WhatsApp) ; sinon téléchargé et WhatsApp ouvert |
| Rechercher un document | Fait, testé : par client, numéro, date ou montant, sans recharger l'écran |
| Reçu WhatsApp après une vente | Fait, testé : proposition après chaque vente, plus un bouton « Reçu » sur chaque vente du jour |
| Historique des ventes | Fait, testé : écran dédié, filtre par période, par moyen de paiement et recherche (client, article, montant), avec total vendu, encaissé et restant |
| Reçu en PDF | Fait, testé : reçu format ticket (80 mm) avec logo et infos boutique, à partager par WhatsApp ; téléchargé si le téléphone ne sait pas partager |
| Coordonnées du client sur les documents | Fait, testé : nom, téléphone et adresse du client sont saisis sur le devis et apparaissent à l'impression, dans l'aperçu et dans le PDF |
| TVA | Fait, testé : taux réglable dans les Paramètres, appliqué aux nouveaux devis, avec Total HT, montant de la TVA et Total TTC (18 % essayé : 10 000 HT → 1 800 de TVA → 11 800 TTC) |
| PDF du devis téléchargeable et envoyable | Fait, testé : bouton Télécharger (fichier PDF valide), envoi WhatsApp et envoi e-mail avec le fichier joint sur téléphone ; sur ordinateur, l'e-mail s'ouvre sans pièce jointe (limite du navigateur) |
| Fournisseurs | Fait, testé : liste des fournisseurs avec téléphone et adresse, fiche d'ajout, bouton WhatsApp, et l'onglet s'appelle « Clients / Fournisseurs » |
| Achats de marchandise | Fait, testé : achat comptant, partiel ou à crédit, avec article et quantité, indicateur « Non livré », bouton « Marquer livré » qui entre la marchandise en stock, et paiement partiel au fournisseur |
| Précision sur une dépense | Fait, testé : champ libre en plus du motif (exemple : transport marché Adjamé), affiché dans la liste du jour |
| Marchandise livrée ou non | Fait, testé : en choisissant « Marchandise » comme motif, une case « Marchandise livrée » apparaît (cochée par défaut) ; décochée, la dépense porte « Non livré » dans la liste du jour et dans l'écran « Achats non livrés », avec un bouton « Marquer livré ». Les autres motifs n'affichent pas cette case |
| Fournisseur saisi depuis la dépense | Fait, testé : pour Marchandise, champs nom du fournisseur, téléphone, adresse et paiement Comptant / Partiel / À crédit (montant déjà payé si partiel). Le fournisseur est créé ou complété automatiquement, sans passer par la fiche fournisseur. Essai : 30 000 à crédit partiel avec 12 000 payés → fiche fournisseur créée avec téléphone et adresse, 18 000 restants dans l'état du fournisseur |
| Toutes les non-livraisons | Fait, testé : l'écran « Achats non livrés » affiche le nombre et le total des marchandises non livrées (achats fournisseurs et dépenses marchandise), avec le nombre de jours au-delà de 7 jours et un bouton « Marquer livré » qui met à jour la dépense liée |
| Compte par e-mail ou par téléphone | Fait, testé : à l'inscription, l'utilisateur choisit « Par e-mail » ou « Par téléphone » et ne remplit qu'un seul champ. Le serveur accepte un compte sans e-mail (colonne facultative, migration atomique de la table). Essai sur l'aperçu : inscription au +225 07 99 12 34 56 sans e-mail, compte créé (e-mail vide), déconnexion puis reconnexion avec le même numéro. Les comptes e-mail existants fonctionnent toujours |
| Icône d'installation | Fait, vérifié : nouveau logo (reçu blanc et sceau vert sur fond vert dégradé), icônes 192, 512, maskable et Apple 180. Les quatre fichiers répondent en ligne et le manifeste les déclare |
| Ajouter un e-mail à un compte téléphone | Fait, testé : dans Réglages, un compte sans e-mail voit « Ajouter mon e-mail » avec une phrase expliquant la récupération du mot de passe. Essai sur l'aperçu : ajout de artisan.telephone@exemple.com à un compte créé par téléphone, confirmation affichée, déconnexion puis connexion avec cette adresse réussie. Un e-mail invalide ou déjà pris est refusé, et l'envoi sans compte est bloqué |
| Pages légales en PDF et en trois langues | Fait, testé : bouton PDF sur chaque page légale (passage par la fenêtre d'impression, puis « Enregistrer au format PDF »). Le texte reste en français, référence légale ; en anglais et en arabe la note de référence est traduite et la page reste lisible de gauche à droite |
| Pages légales dans l'application | Fait, testé : Réglages contient « Informations légales » (raison sociale, adresse du siège, RCCM, IFU, contact, responsable de la publication) et deux boutons ouvrant « Mentions légales et confidentialité » et « Conditions d'utilisation ». Les champs non remplis s'affichent « à compléter ». Essai : informations enregistrées puis affichées dans la page, aucune mention manquante, 10 sections des conditions présentes |
| Clients et fournisseurs sans formulaire | Fait, testé : les cartes « Ajouter un client », « Ajouter un fournisseur » et « Achat de marchandise » ont été retirées. Les clients viennent des ventes, les fournisseurs et achats de la dépense Marchandise ; les listes et les états restent affichés |
| Coordonnées à la vente | Fait, testé : la fenêtre de vente demande le nom, le téléphone et l'adresse du client. Un client inconnu est créé automatiquement, un client connu est complété s'il manquait ses coordonnées. Essai : vente à « Client TestCoordonnees » → fiche créée avec 0700000088 et Adjamé |
| Bilan : coût des ventes et non encaissé | Fait, testé : le bilan affiche le coût des articles vendus sur la période et l'argent non encore encaissé (ventes de la période moins ce qui a été reçu) |
| Documents : WhatsApp avec PDF | Fait, testé : les boutons Dupliquer, PDF et E-mail sont retirés. Un seul bouton « Envoyer par WhatsApp » partage le PDF (devis ou facture) avec le message ; le téléchargement et l'impression restent |
| Modèle de devis | Fait, testé : le devis et la facture imprimés et en PDF reprennent le modèle fourni — barres noires haut et bas, grand titre DEVIS / FACTURE avec le numéro, Numéro et Date à droite, deux cadres arrondis (entreprise avec logo et coordonnées, client), tableau bordé Description / Quantité / Prix unitaire HT / Total HT, encadré TVA et Total TTC, mentions de bas de page. Aperçu vérifié et PDF généré (1 page) |
| État des fournisseurs | Fait, testé : dans Clients / Fournisseurs, l'onglet Fournisseurs montre d'abord l'état : total des achats, total restant à payer, nombre de marchandises non livrées, puis « Ce que je dois » par fournisseur, « Marchandises à recevoir » avec bouton Marquer livré et rappel WhatsApp, et « Fournisseurs à jour ». Les fiches s'ouvrent avec un bouton Payer par achat. Essai : 10 000 non livrés et 5 000 soldés → reste 10 000 affiché, paiement de 4 000 enregistré, reste 6 000, livraison marquée |
| Modifier ou supprimer un article | Fait, testé : modification du nom, des prix, du seuil d'alerte et de la quantité ; suppression avec confirmation. L'historique des ventes reste intact |
| Exporter l'historique des ventes | Fait, testé : bouton « Exporter (tableur) » qui respecte la période, le moyen de paiement et la recherche en cours ; fichier CSV lisible par Excel (colonnes Date, Client, Article, Quantité, Total, Payé, Reste, Moyen de paiement) |
| Modifier ou supprimer un client | Fait, testé : fiche client (nom, téléphone, adresse) modifiable ; un changement de nom met à jour ses ventes et ses documents ; la suppression retire la fiche et garde l'historique |
| Modifier ou supprimer un fournisseur | Fait, testé : même principe, avec mise à jour de ses achats ; l'historique est conservé |
| Détail par fournisseur | Fait, testé : bouton « Détail » qui affiche le total des achats, le montant payé, le reste à payer et la liste des achats avec l'état livré / non livré (essai : 65 000 achetés, 35 000 payés, 30 000 restants) |
| Exporter les contacts | Fait, testé : fichier CSV avec Type, Nom, Téléphone, Adresse, Reste dû, clients et fournisseurs réunis ; le reste dû est calculé pour chacun |
| Détail par client | Fait, testé : bouton « Détail » avec total des ventes, argent encaissé, reste à payer et liste de ses ventes (essai : 21 000 vendus, 11 000 encaissés, 10 000 restants) |
| Récapitulatif des achats non livrés | Fait, testé : écran « Achats non livrés » groupé par fournisseur avec le reste à payer, bouton « Imprimer la liste » (en-tête boutique, une ligne par achat, total) et envoi du récapitulatif par WhatsApp au fournisseur |
| Fiche fournisseur imprimable | Fait, testé : depuis « Détail », bouton « Imprimer la fiche » avec en-tête boutique, coordonnées du fournisseur, totals acheté / payé / restant, tableau des achats (avec livré ou non) et tableau des paiements enregistrés |
| Relances des clients en retard | Fait, testé : carte « À relancer » qui détecte seule les crédits dépassant le délai réglé, avec ancienneté, montant dû et bouton Relancer qui ouvre WhatsApp avec le message de relance (le message rappelle tout ce que le client doit) |
| Délai de relance réglable | Fait, testé : réglage « Délai de relance (jours) » dans les Paramètres, 30 par défaut. Essai : 30 → 1 client en retard, 60 → 0, 10 → 1, et le texte de la carte suit la valeur |
| Fiche client imprimable | Fait, testé : depuis « Détail », bouton « Imprimer la fiche » avec en-tête boutique, coordonnées du client, totals vendu / encaissé / restant, tableau des ventes et tableau de ses documents (essai : 34 000 vendus, 29 000 restants, 2 ventes, 1 devis) |
| Mode de paiement d'un achat | Fait, testé : mention automatique « Comptant », « Partiellement payé » ou « À crédit » selon le montant déjà payé, dans la liste des achats, la fiche fournisseur et la feuille imprimée |
| Livraison des ventes | Fait, testé : case « Marchandise livrée » à l'enregistrement d'une vente (cochée par défaut). Une vente non livrée porte la mention « Non livré » dans la liste du jour et l'historique, avec un bouton « Marquer livré » |
| E-mail du client | Champ « E-mail du client » conservé sur le devis et affiché sur le document. L'envoi du PDF par e-mail est retiré : le document part par WhatsApp, et l'e-mail ne sert plus qu'à la récupération du mot de passe |
| Taille du texte réglable | Fait : Réglages → Confort d’affichage propose Normale, Grande et Très grande (trois niveaux au-delà du simple « texte plus gros »). Le choix reste sur l’appareil et s’applique immédiatement ; l’ancien réglage est conservé |
| Mode sombre | Fait : case « Mode sombre » dans Confort d’affichage, sur l’appareil. Fonds, cartes, champs, étiquettes et boutons passent en sombre avec des contrastes lisibles ; les aperçus de documents restent blancs comme le papier |
| Raccourcis clavier | Fait : sur ordinateur, hors champ de saisie — N nouvelle vente, D nouvelle dépense, P réimprime le dernier document, / ou Ctrl+K ouvre la recherche, ? affiche la liste. Échap ferme la fenêtre ouverte |
| Recherche globale | Fait : bouton 🔍 dans l’en-tête (et Ctrl+K) ; cherche dès 2 lettres dans les clients (nom, téléphone, adresse), les articles et les documents (numéro, client, téléphone). Chaque résultat ouvre sa fiche ou son aperçu |
| Export JSON complet (serveur) | Fait, testé en local : bouton « Télécharger une sauvegarde » dans Santé ; `/api/admin/export?type=backup` réserve l’export à une session d’administration et renvoie un fichier daté avec dix tables (comptes, état des boutiques, documents publics, paiements, réglages, bans, verrous, journal admin, installations, visites), plafonnées à 20 000 lignes chacune avec le compte réel. Rien n’est écrit ni restauré automatiquement. Contrôles : 401 sans session, 200 et nom de pièce jointe avec session |
| Restauration d’une sauvegarde | Fait, testé en local : carte « Restaurer un fichier » dans Santé ; `/api/admin/restore` exige la session admin **et** le mot de confirmation `RESTAURER`, puis reprend `users`, `state`, `public_docs` et `payments` par `INSERT OR REPLACE` (40 lignes par lot). Réglages, sessions, blocages, verrous et journaux ne sont jamais restaurés ; une colonne inconnue arrête le lot concerné et le message le dit. Mode d’emploi : `docs/restauration.md`. Contrôles : 400 sans confirmation, 200 sans perte sur le fichier exporté, `app_config` ignoré, lignes écrites visibles dans la santé, ligne d’un e-mail déjà pris refusée sans supprimer le compte existant |
| Boutique unique et rappel de sauvegarde | Fait, testé en local : liste **Boutique (facultatif)** remplie depuis le fichier, seules les lignes de la boutique choisie sont envoyées (le fichier reste sur l’ordinateur) ; `GET /api/admin/export?type=backup` note la date dans `app_config` (`backupAt`), la carte Santé l’affiche et passe en rouge au-delà de **30 jours**. Contrôles : `backupAt` présent dans `/api/admin/health` après une sauvegarde |
| Suppression d’une boutique | Fait, testé en local : carte « Supprimer une boutique » dans Santé (liste, mot `SUPPRIMER`, confirmation du navigateur) ; `/api/admin/delete-shop` exige la session admin et le mot `SUPPRIMER`. La boutique est seulement marquée supprimée (`users.deleted`, `deleted_at`), ses sessions sont fermées, ses données restent. Le dernier compte actif ne peut pas partir (`last`). Contrôles : 401 sans session, 400 sans confirmation, refus du dernier compte, 404 pour une boutique inconnue, deux suppressions simultanées n’en laissent partir qu’une |
| Rétablissement d’une boutique | Fait, testé en local : carte « Rétablir une boutique supprimée » ; `/api/admin/restore-shop` exige le mot `RESTAURER`, efface la marque et rouvre la connexion. Contrôles : 400 sans confirmation, 404 pour une boutique inconnue ou non supprimée, compteurs de la santé inchangés après un rétablissement |
| Jours avant l’effacement | Fait, testé en local : la liste des boutiques supprimées affiche « effacée dans N jour(s) » (ou « effacée aujourd’hui »), et un rappel donne la plus proche. Le serveur calcule `purgeIn` dans `/api/admin/users?deleted=1` à partir de `deleted_at` + 30 jours, sans dépendre de l’heure du téléphone. Contrôles : boutique supprimée à l’instant → 30 jours ; `purgeIn` nul pour une boutique active, qui n’a pas de compte à rebours |
| Purge des boutiques supprimées | Fait, testé en local : carte « Purger les boutiques supprimées » (0 à 365 jours, mot `PURGER`, confirmation du navigateur) ; `/api/admin/purge-deleted` exige la session admin et le mot `PURGER` ; « 0 » purge tout de suite. Contrôles : 401 sans session, 400 sans confirmation, 0 boutique récente effacée (`days: 30`), 1 boutique effacée (`days: 0`), aucun échec (`failed: 0`), rétablissement refusé ensuite (404), compteurs de la santé mis à jour. Un lot refusé par la base compte dans `failed` et laisse une ligne `purge-failed` qui nomme la boutique ; la réponse et la page disent lesquelles ont résisté, au lieu de faire croire la purge finie. Chaque effacement est **gardé** par « encore supprimée » (`EXISTS (SELECT 1 FROM users WHERE id = ? AND COALESCE(deleted, 0) = 1)`) : un rétablissement concurrent ne vide pas les données, et le lot reste atomique. Le détail `purge-failed` du journal s’arrête à trois noms, puis « et N autre(s) » (`logNames`) |
| Réessai de la purge | Fait, testé en local (`npm run check-local`) : la carte « Purger les boutiques supprimées » propose « Relancer l’entretien maintenant ». `/api/admin/purge-retry` exige la session admin et le mot `PURGER`, puis relance la purge à trente jours sans attendre le lendemain ; aucune liste d’identifiants n’est gardée, le seuil fait le tri. Contrôles : 401 sans session, 400 sans confirmation, une suppression récente n’est jamais effacée (`due: 0`) et reste rétablissable, la page et le journal nomment les boutiques qui résistent |
| Purge automatique (entretien) | Fait, testé par `npm test` : l’entretien efface les sessions, codes, verrous et invitations périmés, puis les boutiques supprimées depuis plus de 30 jours (`DELETED_KEEP_DAYS`), au plus une fois par jour et par base (`app_config.purgeAt`). Il part de deux façons : le cron quotidien `0 3 * * *` (`triggers.crons` → `scheduled()`), qui ne tourne que sur un déploiement Wrangler — l’hébergement Sites ne reprend pas `triggers` — et s’essaie en local avec `npm run dev` (`--test-scheduled`, puis `GET /__scheduled?cron=0+3+*+*+*`) ; et à chaque requête `/api/*`, qui est le déclencheur réel en production (en arrière-plan, `waitUntil`). Le journal garde la ligne `entretien · purge-deleted`, et une ligne `purge-failed` qui nomme la boutique qui a résisté ; le cache de la santé tombe à chaque entretien. La date `purgeAt` n’est écrite **qu’après** le travail : un lot en panne est retenté à la requête suivante, pas repoussé de vingt-quatre heures. Contrôles : seuil à 30 jours, compte effacé en dernier, `docs` et `admin_log` jamais effacés, base en panne → aucune fausse réussite, lot refusé compté et nommé, `purgeAt` après le lot, second appel dans l’heure sans effet, cron déclaré et branché, réveil local `--test-scheduled`, `test/scheduled.test.mjs` (un réveil lance le lot et date `purgeAt`). Chaque effacement est gardé par « encore supprimée » ; un rétablissement concurrent ne perd rien, et la ligne `purge-failed` nomme trois boutiques puis « et N autre(s) » |
| Import CSV des articles et clients | Fait : fichier CSV (séparateur ; ou , BOM et guillemets gérés), en-têtes reconnus (nom, prix d’achat, prix de vente, quantité, seuil, téléphone, adresse), aperçu avant fusion. Les noms existants sont mis à jour, le stock passe par un mouvement, jamais par écrasement |
| Mode kiosque vendeur | Fait, testé en local pour la sortie : réglage par appareil qui masque l’en-tête des réglages et bloque les suppressions ; déconnexion après 5 minutes sans activité ; sortie par trois appuis sur le logo avec le mot de passe du compte (401 mauvais mot de passe, 200 bon mot de passe, 403 origine étrangère) |
| Alerte de vente hors horaires | Fait, testé en local : horaires d’ouverture réglables (réglage réservé au patron, le serveur garde les siens), carte « Ventes hors horaires » chez le patron, ligne au journal, et endpoint qui prévient le patron par SMS et/ou e-mail quand un fournisseur est branché (sans fournisseur : 200, envoi à faux). Le serveur relit la vente et les horaires enregistrés au lieu de croire l’appareil, ne part qu’une fois par vente (réessai : `duplicate`), et répond 404 pour une vente inconnue, 409 si le patron a désactivé l’alerte. Contrôlé en local : 14/14 |
| Relance d’une facture par SMS ou e-mail | Fait, testé en local pour les refus : bouton à côté de WhatsApp quand l’envoi est branché ; le serveur construit le texte depuis la facture enregistrée (ni numéro ni montant choisis par le navigateur), 20 relances par heure. Sans fournisseur : 503 ; anonyme : 401 |
| Rappels automatiques par SMS ou e-mail | Fait : option séparée dans Relances, mêmes jours et heures que la liste WhatsApp, cinq factures au plus par déclenchement, e-mail en relais quand il n’y a pas de numéro |
| Limites et sécurité | Fait, testé : 20 échecs de connexion par 15 minutes et par adresse, 20 inscriptions et 30 demandes de mot de passe par heure, en-têtes `x-frame-options`, `x-content-type-options`, `referrer-policy` et `permissions-policy` présents sur le site |
| Icône d'état de synchronisation | Fait : « sauvegardé », « envoi… », « en attente », « hors ligne » |
| Ventes et dépenses en deux gestes | Fait, moyens de paiement séparés |
| Prélèvement personnel isolé | Fait, hors bénéfice |
| Stock : achat, vente, marge, alertes, valeur | Fait |
| Crédit clients, paiement partiel | Fait, « argent dehors » recalculé |
| Dettes fournisseurs | Fait |
| Numérotation DEV/FAC par année | Fait, sans trou |
| Devis en facture en un geste | Fait |
| PDF et impression A4 / ticket 58 mm | Fait par la fenêtre d'impression (« Enregistrer en PDF ») |
| Partage WhatsApp et e-mail | Fait pour chaque document |
| Relance WhatsApp à cinq variables | Fait, texte modifiable et suivi par langue |
| Trois langues, arabe inversé | Fait |
| Bilans jour / mois / année | Fait |
| Publicité haut et bas, fermable, masquée hors ligne | Emplacements présents, désactivés par défaut |
| Partage de l'application | Fait : partage natif, sinon copie du lien |
| Mise en production | Faite sur l'hébergement Sites (Cloudflare), base séparée de l'aperçu |
| Code QR de partage | Fait, testé : code affiché dans Réglages → Partager, avec le lien et la copie |
| Bouton d'installation | Fait : Réglages → Installer l'application, avec les étapes Android et iPhone |

## À la première ouverture

1. Choix de la langue : français, anglais ou arabe (l'arabe inverse l'écran).
2. Écran de connexion ou de création de compte. **Le compte est obligatoire** :
   il n'y a plus de mode « sans compte ».
3. À la création : e-mail, téléphone, mot de passe, ainsi que la forme de
   société, le pays, la ville, le quartier et l'adresse. La monnaie est déduite
   du pays (par exemple Côte d'Ivoire → FCFA, France → €) : il n'y a pas de
   liste de monnaies à parcourir.
4. Ensuite, le nom de la boutique est demandé, puis l'application s'ouvre.

Pour se connecter, un seul champ suffit : l'e-mail **ou** le numéro de
Téléphone, avec le mot de passe. Un numéro peut s'écrire avec ou sans
indicatif pays. Un même numéro ne peut pas servir à deux comptes.

## Le compte, en détail

- L'écran **Réglages → Mon compte** demande l'adresse e-mail, le numéro de
  téléphone et un mot de passe de huit caractères minimum.
- Le mot de passe est haché en PBKDF2-SHA256 (100 000 tours, sel aléatoire) et
  n'est jamais stocké en clair.
- La session est un cookie `HttpOnly`, `Secure`, valable 30 jours. La date est
  repoussée à chaque usage : seule une session inutilisée pendant 30 jours
  expire d'elle-même. Un compte garde au plus cinq sessions (voir plus bas).
- Une adresse déjà utilisée est refusée, même écrite en majuscules.
- Une fois connecté, chaque saisie est envoyée au serveur 1,2 seconde plus
  tard ; l'indicateur en haut à droite passe à « sauvegardé ».
- Sur un second téléphone : se connecter avec le même e-mail et le même mot de
  passe, les données reviennent.
- **Deux téléphones ouverts en même temps** : chaque téléphone redemande le
  cloud toutes les 20 secondes, et dès qu'il revient à l'écran, au clic ou à la
  reconnexion réseau. Une vente saisie sur le premier apparaît donc sur le
  second sans rien recharger. L'écran Réglages → Mon compte affiche l'heure de
  la dernière sauvegarde.
- Le serveur tient un **numéro de révision** incrémenté à chaque sauvegarde :
  un téléphone qui envoie une version plus ancienne est refusé et reçoit la
  version du cloud. Cela protège même si les horloges des deux téléphones ne
  sont pas à la même heure.

## Informations sur les documents

Les devis et factures imprimés (A4 et ticket) portent en en-tête : le logo
facultatif, le nom de la boutique, la forme de société, l'adresse, le quartier,
la ville, le pays, le téléphone et l'e-mail du compte. Tous les montants utilisent la monnaie du pays
choisi. Ces informations se modifient dans Réglages, et se synchronisent entre
les téléphones.

## Vérifié en conditions réelles

Essai complet, avec de vrais clics et de vraies requêtes :

- Refus d'un e-mail invalide, d'un téléphone de trois chiffres, d'un mot de
  passe trop court.
- Création d'un compte `awa2@exemple.com` avec le numéro `+225 05 44 33 22 11`,
  session ouverte, compte relu depuis le serveur.
- Envoi des données : sauvegarde confirmée (révision 2).
- Vidage du stockage local, puis récupération : la boutique « Chez Awa » revient,
  indicateur « sauvegardé ».
- Déconnexion : l'accès aux données est refusé (401). Reconnexion avec un
  mauvais mot de passe : refusée. Avec le bon : acceptée.
- Création en double avec la même adresse en majuscules : refusée.
- **Deux téléphones simulés** avec deux sessions séparées sur le même compte :
  le second reçoit la boutique, y ajoute une vente, le premier la voit arriver
  au rafraîchissement automatique. Une version périmée envoyée par le premier
  est refusée et remplacée par celle du cloud. Après déconnexion, l'accès est
  refusé (401).
- Le reste de l'application (vente, stock, crédit, avenant, impression, trois
  langues) a été testé à l'étape précédente et fonctionne toujours.

## Limites à connaître

1. **La vérification du numéro par SMS demande un fournisseur branché.** Sans
   `SENT_API_KEY` et `SENT_PROJECT_ID`, le numéro sert quand même à retrouver le
   compte, mais il reste marqué « non vérifié » ; on peut le vérifier plus tard
   depuis Réglages → Mon compte.
2. **La fusion est faite écriture par écriture** : ventes, dépenses, articles,
   clients, documents et mouvements de stock s'additionnent, y compris les
   paiements partiels. Si les deux téléphones modifient le *même*
   enregistrement au même moment, la dernière modification de cet
   enregistrement gagne.
3. **Le mot de passe oublié envoie un e-mail**, mais l'envoi doit être activé
   avec une clé Resend et une adresse d'expédition vérifiée (voir plus bas).
4. Les données sont stockées en un seul bloc JSON par compte, ce qui suffit pour
   une boutique mais pas pour des milliers d'écritures.
5. La publicité reste éteinte sans identifiant AdSense ou sans couple
   Monetag (une seule balise `<script>` copiée du tableau de bord) réglé dans
   `/admin`.
6. **La production Sites remplace l'ancien site Render** : nouvelle adresse et
   base de données séparée (les comptes créés en aperçu n'y sont pas).
7. **Le compte est obligatoire** : la première ouverture demande une connexion
   internet pour créer le compte. Ensuite, l'application fonctionne hors ligne
   sur le téléphone et se resynchronise au retour du réseau.

## Publicité

Deux fournisseurs possibles, réglés dans `/admin` → Réglages → Publicité :

- **Google AdSense** : identifiant éditeur `ca-pub-…` et deux emplacements.
- **Monetag** : le tag « In-Page Push » ou « Vignette » copié **tel quel**
  depuis le tableau de bord et collé en entier. Ce n'est ni une URL de zone ni
  un identifiant à part dans l'application. Il doit être une seule balise
  `<script>` à source https, sans code en ligne ; seuls `src`, `async`,
  `defer`, `crossorigin` et les attributs `data-*` sont recréés. Il est chargé
  une fois dans l'en-tête.

Rien n'est demandé au fournisseur tant que la case « Afficher la publicité »
n'est pas cochée, que le commerçant n'a pas accepté le bandeau de consentement
et, pour Monetag, que l'appareil n'est pas un compte Premium ou hors ligne.

**Le service worker n'est pas celui de Monetag.** Le format Monetag « service
worker » (fichier `sw.js` à la racine) est refusé par l'administration : il
s'installerait sur la même portée que celui de l'application, remplacerait le
hors-ligne et donnerait à un script tiers le contrôle de toutes les requêtes
du site. La publicité Monetag ne fonctionne donc que par tag dans la page, pas
par notifications push.

## Mot de passe oublié

1. Réglages → Mon compte → « Mot de passe oublié ? ».
2. Le commerçant écrit l'e-mail **ou** le numéro du compte ; le serveur crée un
   code à huit signes valable 30 minutes (un seul par compte, l'ancien est
   effacé, un nouvel envoi n'est possible qu'après 5 minutes). Le code part par
   e-mail et, si le fournisseur SMS est branché, aussi par SMS.
3. Sans e-mail ni SMS, l'assistance donne le code : WhatsApp si le numéro du
   support est réglé, sinon un e-mail prérempli vers l'adresse de support.
4. Le commerçant saisit le code et son nouveau mot de passe dans l'application.
4. Après l'enregistrement, toutes les sessions du compte sont fermées ; il faut
   se reconnecter avec le nouveau mot de passe.
5. La réponse est toujours la même, que le compte existe ou non : impossible de
   deviner les adresses inscrites.

Pour que les e-mails partent vraiment, deux réglages sont nécessaires dans
Sites → Assistant Commercial → Secrets :

- `RESEND_API_KEY` : clé créée sur resend.com (offre gratuite).
- `MAIL_FROM` : adresse d'expédition vérifiée dans Resend, par exemple
  `Assistant Commercial <compte@votre-domaine.com>`.

Pour le SMS, ajouter `SENT_API_KEY` et `SENT_PROJECT_ID` (sent.dm). Sans ces
réglages, le formulaire répond « aucun envoi automatique n'est activé » et
propose l'assistance ; aucune donnée n'est modifiée. L'onglet Réglages de
`/admin` détaille les cinq étapes et propose un **SMS d'essai**.

## Vérifier le numéro

1. À l'inscription par téléphone, quand le SMS est branché, un code à **6
   chiffres** part tout de suite. L'inscription n'attend pas la réponse : sans
   réseau SMS, le compte est créé et la vérification reste proposée.
2. La feuille « Vérifier le numéro » s'ouvre après l'inscription ; « Plus tard »
   la referme sans rien bloquer. On la retrouve dans Réglages → Mon compte →
   « Vérifier mon numéro ». **Sans SMS branché, ce bouton n'apparaît pas** :
   `/api/config` dit si l'envoi est disponible, et l'application cache le geste
   plutôt que de le laisser échouer.
3. Le code vaut **15 minutes**, un seul code par compte, un nouvel envoi au plus
   tôt après une minute (5 envois par heure). Cinq essais faux brûlent le code.
4. Une fois vérifié, le compte affiche « Numéro vérifié » ; le numéro est alors
   une preuve et non plus une simple coordonnée.
5. L'essai de l'admin envoie le même type de message : il confirme que la clé
   Sent, le projet et le crédit du compte fonctionnent, sans attendre qu'un
   commerçant perde son mot de passe.
6. Dans `/admin`, l'onglet Boutiques affiche « numéro vérifié » ou « numéro non
   vérifié » sous chaque boutique, et le compte de numéros vérifiés en tête de
   liste : on sait qui peut se dépanner seul.

## Double authentification du commerçant

1. Réglages → Mon compte → « Activer la double authentification ». Le mot de
   passe actuel est redemandé, puis un **secret Base32** et un lien
   `otpauth://` sont affichés : on les saisit dans Google Authenticator, Aegis,
   Authy ou équivalent.
2. Un premier **code à 6 chiffres** confirme que le téléphone est déjà
   configuré ; le serveur ne l'active qu'après cette preuve.
3. Huit **codes de secours** sont affichés une seule fois. Chacun ne sert
   qu'une fois et remplace le code à 6 chiffres si le téléphone est perdu.
4. À la connexion, le mot de passe seul ne crée plus de session : le code est
   demandé dans le même formulaire. Un code déjà utilisé est refusé (compteur
   de pas de temps retenu en base).
5. Pour désactiver : mot de passe **et** code (ou code de secours). Une session
   laissée ouverte ne suffit donc pas à retirer la serrure.
6. Les erreurs de code comptent dans les mêmes plafonds que la connexion
   (10 essais par identifiant, 100 par IP, 10 par compte, 15 minutes).

7. Téléphone **et** codes de secours perdus : l'administration peut retirer la
   2FA depuis `/admin` → Boutiques → « Réinitialiser la 2FA », après avoir
   vérifié l'identité de la boutique par un autre canal. L'opération est
   tracée dans le journal d'administration et dans celui du compte ; la
   boutique retrouve sa connexion avec le mot de passe seul.

## Journal de sécurité

Réglages → Mon compte → « Journal de sécurité » affiche les cent derniers
événements du compte, du plus récent au plus ancien : créations, connexions,
mots de passe ou codes 2FA refusés, activation/désactivation/réinitialisation
de la 2FA, changement de mot de passe, ajout d'e-mail, récupération par code,
numéro vérifié, arrivée ou sortie d'équipe. Une ligne ne contient jamais de
secret : seulement le fait, un repère court (par exemple « mot de passe +
2FA · adresse IP ») et l'heure.

Un vendeur ne voit que ses propres événements. Le patron voit les siens **et**
ceux de son équipe, avec le nom du compte concerné. Le journal est borné à cent
lignes par compte et oublié après quatre cents jours. Le bouton « Exporter le
journal (CSV) » télécharge les lignes affichées (date, heure, action, détail,
compte) dans un fichier lisible par Excel.

Les **échecs d'envoi SMS** (crédit épuisé, fournisseur en panne, numéro refusé)
laissent une ligne « sms » dans le **journal d'administration**, visible dans
l'onglet Journal, avec les quatre derniers chiffres du numéro et le motif
(« code de récupération », « vérification du numéro »). Un client qui ne reçoit
pas son code parce que le fournisseur est tombé ne se découvre donc plus au
téléphone : la ligne est là le jour même.

« Déconnecter mes autres appareils » (Réglages → Mon compte) ferme toutes les
sessions du compte sauf celle du téléphone utilisé : un appareil prêté ou une
session copiée doit ressaisir le mot de passe, puis le code 2FA s'il est actif.
L'opération est tracée dans le journal de sécurité (`session-revoke`) et
limitée à dix demandes par heure.

Juste au-dessus, « Appareils connectés » liste les sessions encore ouvertes :
navigateur déduit de l'agent utilisateur (Chrome, Safari, Firefox, Edge ;
Windows, Android, iPhone/iPad, Mac, Linux), date et heure d'ouverture, adresse
réseau, et un repère « cet appareil » sur la session courante. Chaque autre
ligne a son bouton « Déconnecter » (`POST /api/sessions/revoke` avec `id`) qui
ferme cette session seule. Aucun jeton n'est renvoyé : l'identifiant affiché
est un préfixe de dix signes de l'empreinte SHA-256 du jeton, et la session
courante ne peut pas être fermée par ce bouton (il faut « Se déconnecter »).

Un compte garde **au plus cinq sessions** : une sixième connexion ferme la
plus ancienne sans rien demander. La liste reste donc courte et lisible, et un
jeton oublié sur un téléphone prêté ne survit pas indéfiniment.

En plus de la date glissante, chaque session a un **plafond absolu de 90
jours** à partir de son ouverture : même utilisée tous les jours, elle est
fermée au bout de trois mois et le mot de passe doit être ressaisi. Un
téléphone perdu cesse donc d'être une porte ouverte.

Chaque ligne d'« Appareils connectés » affiche aussi la **dernière activité**.
Elle n'est pas stockée à part : chaque usage repousse l'expiration de la
fenêtre entière, donc « fermeture prévue moins la fenêtre » la donne à l'heure
près, sans une écriture de plus par requête.

L'option **« Compte protégé »** (Réglages → Mon compte, `POST
/api/account/guarded`) ramène cette fenêtre glissante de trente à **sept
jours** : un téléphone prêté ou un poste partagé se déconnecte seul après une
semaine sans usage, sans gêner le commerçant qui ouvre l'application chaque
jour. Le choix est tracé dans le journal de sécurité (`guarded-on`,
`guarded-off`).

## Sécurité

Ce qui protège déjà l'application :

- **Mots de passe** : PBKDF2-SHA256, 100 000 tours, sel unique par compte,
  comparaison à temps constant. Jamais stocké ni journalisé en clair.
- **Sessions** : jeton aléatoire de 32 octets, stocké haché, cookie `HttpOnly`,
  `Secure`, `SameSite=Lax`, expiration 30 jours en base, repoussée à chaque
  usage, et plafond absolu de 90 jours après l'ouverture. Cinq sessions au plus
  par compte (la plus ancienne est fermée). Changer le mot de passe ferme
  toutes les autres sessions.
- **Verrouillage de connexion** : par identifiant (e-mail ou numéro), dix
  échecs ferment la porte quinze minutes, quinze échecs une heure, vingt
  échecs un jour. Le compte est remis à zéro par une connexion réussie ou
  après sept jours sans échec ; l'administration le débloque d'un clic
  (Boutiques → Débloquer ou onglet Santé), et le message affiché dit combien
  de minutes attendre. Les verrous expirés ou abandonnés depuis plus de
  sept jours sont purgés automatiquement.
- **Données périmées** : sessions expirées, codes de réinitialisation et de
  vérification dépassés, invitations échues, copies de factures anciennes et
  compteurs de limitation sont effacés automatiquement, au plus une fois par
  jour, à l'occasion d'une requête (le cron ne tourne que sur un déploiement
  Wrangler ; en production, c'est la requête qui déclenche l'entretien).
- **Administration** : cookie signé séparé (`SameSite=Strict`, 8 heures), code
  d'administration comparé par empreinte, second facteur TOTP facultatif avec
  anti-rejeu, huit codes de secours à usage unique, verrou après 8 essais par
  e-mail et 20 par adresse.
- **Liste noire d'adresses** : l'administration (onglet Santé) refuse les
  connexions et les inscriptions venues d'une adresse listée, avec une durée
  de 1 à 720 heures. Les sessions déjà ouvertes restent valides ; l'adresse
  est purgée d'elle-même à sa date de fin (`DELETE FROM ip_bans WHERE until < now`).
- **Défi anti-robot** : après cinq échecs depuis la même adresse, la connexion
  demande une petite addition (`GET /api/login/challenge`, valable dix minutes
  et à usage unique) avant de réessayer. Un échec de défi ne verrouille pas le
  compte visé, pour qu'on ne ferme pas la boutique d'un autre par plaisanterie.
- **Limitation** : connexion (10 essais/15 min par identifiant et par IP, 100
  par IP), inscription (20/h/IP), mot de passe oublié (10/h/IP), vérification
  du numéro (5/h/compte), changement de mot de passe et ajout d'e-mail (10/h),
  codes Premium, invitations, demandes de paiement.
- **Entrées** : toutes les requêtes SQL utilisent des paramètres liés ; les
  pages publiques de facture échappent tout et n'autorisent qu'un script à
  nonce ; le corps des requêtes est plafonné à 2 Mo.
- **CSRF** : les écritures exigent la même origine que l'application, et les
  cookies sont `SameSite`.
- **Droits vendeur** : `del` et `price` sont vérifiés côté serveur (suppression
  d'articles, documents, clients, fournisseurs, propres ventes ; changement de
  prix et de total de document), pas seulement grisés dans l'interface.
- **En-têtes** : `nosniff`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`, HSTS un an, CSP stricte sur `/admin` et sur les pages
  de facture.

Corrigé lors du dernier contrôle :

1. Les erreurs serveur ne renvoient plus le message interne (schéma, SQL) :
   réponse `{"error":"server"}` et détail dans les journaux uniquement.
2. « Mot de passe oublié » renvoie exactement la même réponse qu'un compte
   existe ou non : plus d'annuaire des adresses et numéros inscrits.
3. La connexion calcule un mot de passe factice quand l'identifiant est
   inconnu : la durée de réponse ne révèle plus l'existence du compte.
4. Ajouter un e-mail exige désormais le **mot de passe actuel** : une session
   empruntée ne peut plus s'approprier le compte via la récupération.
5. Le changement de mot de passe est limité à 10 essais par heure (force brute
   du mot de passe actuel et coût CPU).
6. Les droits vendeur sont contrôlés sur toutes les collections, plus seulement
   les articles, et le compteur d'essais du code SMS est incrémenté avant
   comparaison (pas de contournement par requêtes simultanées).
7. La CSP de `/admin` autorise nommément le beacon de mesure Cloudflare
   (`static.cloudflareinsights.com`) : plus d'erreur de blocage dans la console
   de l'administration, sans élargir la politique à d'autres tiers.
8. Documentation Monetag corrigée : plus de « couple URL + zone » (qui
   n'existe pas dans l'administration), un seul tag `<script>` collé en entier,
   et le format « service worker » expliqué comme volontairement refusé.
9. Cinq sessions au plus par compte : une nouvelle connexion ferme la plus
   ancienne, sans rien demander à la boutique.
10. Expiration glissante : chaque usage repousse la session de 30 jours, donc
    seule une session réellement inutilisée expire.
11. Purge automatique des données périmées (sessions, codes, invitations,
    compteurs), au plus une fois par jour et sans cron à configurer.
12. Plafond absolu des sessions : quatre-vingt-dix jours après l'ouverture,
    même si la session est utilisée chaque jour.
13. Verrouillage progressif d'un identifiant après des échecs de connexion
    (15 minutes, 1 heure, 24 heures), avec déblocage depuis l'administration.
14. Onglet « Santé » dans l'administration : sessions ouvertes, identifiants
    bloqués, taille des tables, date du dernier entretien, état de l'e-mail,
    plus les **trente derniers jours** (connexions réussies par jour, taux
    d'échec de connexion, plus grosse boutique) et un bouton **« Purger les
    verrous expirés »** qui efface tout de suite verrous, blocages d'adresses,
    défis et compteurs périmés, sans attendre l'entretien quotidien.
15. Essai d'envoi d'e-mail depuis les Réglages : confirme la clé Resend et
    l'expéditeur sans attendre qu'un commerçant perde son mot de passe.

Restes connus : la réinitialisation 2FA est un geste manuel de
l'administration (pas d'auto-service après vérification) ; l'e-mail et le SMS
ne sont pas branchés en production, donc la récupération passe encore par
l'assistance ; le journal de sécurité n'envoie encore ni alerte (nouvel
appareil, codes 2FA refusés) ni résumé hebdomadaire : il se consulte, s'exporte
et signale les échecs d'envoi SMS.

## Accès administrateur : retrouver ou changer le code

1. Page `/admin`. Trois champs : un e-mail de `ADMIN_EMAILS`, le code commun
   (`ADMIN_CODE`), et le code à 6 chiffres — ce dernier reste **vide** tant
   qu'`ADMIN_TOTP` n'est pas posé.
2. Le code n'est jamais envoyé par e-mail et Sites ne le réaffiche pas : perdu,
   il se **remplace**, il ne se relit pas.
3. Voie normale, session encore ouverte : onglet **Santé** → « Changer le code
   d'administration ». Le nouveau code s'affiche une seule fois, puis seule son
   empreinte reste en base (`app_config.adminCodeHash`). Les sessions déjà
   ouvertes restent valables ; elles expirent au bout de 8 heures.
4. Retour en arrière : Santé → « Revenir au code des secrets » efface cette
   empreinte ; `ADMIN_CODE` redevient le seul code valable.
5. Voie de secours sans aucune session : Sites → Secrets → `ADMIN_CODE`, puis
   redéploiement. Si un code a été tourné depuis Santé, c'est l'empreinte en
   base qui gagne : effacer `adminCodeHash` dans D1
   (`DELETE FROM app_config WHERE key LIKE 'adminCode%';`), puis redéployer.
6. Huit codes faux bloquent l'identifiant quinze minutes (« Trop d'essais »).
   Les verrous listés dans Santé concernent les comptes de boutiques, pas la
   page d'administration : pour elle, il suffit d'attendre.

## Prochaines étapes

1. Poser les secrets d'envoi : `RESEND_API_KEY` et `MAIL_FROM` (expéditeur
   validé chez Resend) pour les codes et les rappels, `SENT_API_KEY` et
   `SENT_PROJECT_ID` pour les SMS.
2. Reprendre un nom de domaine propre.
3. Envoyer les relances clients par SMS, pas seulement les codes.
4. Suivre les **échecs d'envoi SMS** (fournisseur en panne, crédit épuisé) dans
   une petite ligne du journal : fait — chaque échec apparaît dans le journal
   d'administration, avec les quatre derniers chiffres du numéro.
5. **Alerter** le patron (e-mail ou WhatsApp) quand une connexion vient d'un
   nouvel appareil, ou après trois codes 2FA refusés.
6. Durcir encore les sessions : durée plus courte pour les comptes sensibles,
   et « dernière activité » par appareil (elle n'est pas encore affichée ;
   seule la date d'ouverture l'est).
7. Journal de sécurité exportable en CSV pour les litiges avec un vendeur :
   fait ; restent les alertes et un envoi périodique à l'administration.
8. **Multi-boutique** (plusieurs points de vente pour un même compte, tableau
   de bord consolidé) : non commencé. C'est une refonte du modèle de données
   (l'état, les vendeurs et la sauvegarde sont aujourd'hui liés à un seul
   propriétaire), à traiter comme un lot à part avec migration et isolement
   vérifiés, pas comme un réglage. Le plan de découpage (tables, routes,
   migration, phases, risques, critères d'acceptation) est écrit dans
   l'artifact « Pistes de suivi — Assistant Commercial ».
9. Pistes de suite (imprimante thermique, scan de code-barres, inventaire
   tournant, commandes fournisseur, catalogue WhatsApp, verrouillage par
   code) : idées seulement, listées dans le même artifact, aucune n'est codée.

## Qualité web, référencement et confiance

Vérifié le 1er décembre 2026. Les pages sont statiques (servies par le Worker),
le français est la langue de référence ; les pages légales sont en français,
avec un lien depuis les trois versions de la présentation.

| Point | État | Preuve / limite |
| --- | --- | --- |
| 1. Politique de confidentialité | Fait, 3 langues | `/confidentialite` (fr), `/confidentialite-en`, `/confidentialite-ar` : données, durées, cookies, droits, contact. |
| 2. Conditions générales | Fait, 3 langues | `/conditions` (fr), `/conditions-en`, `/conditions-ar` : compte, données, usage, disponibilité, responsabilité, résiliation. |
| 3. Clés secrètes hors du front-end | Fait, vérifié | Aucune valeur de secret dans `public/` ; `/api/config` ne renvoie que des drapeaux publics. Les noms de variables n'apparaissent que dans l'aide admin. |
| 4. HTTPS forcé | Fait | Redirection 301 `http://` → `https://` dans le Worker (hors localhost), HSTS un an, `includeSubDomains`. Non testable en local (Wrangler sert en http) : à contrôler sur l'adresse publique. |
| 5. Bandeau de consentement | Déjà en place | Bandeau au premier lancement, choix mémorisé et modifiable dans Réglages → Confidentialité. |
| 6. Titres et descriptions meta | Fait | `index`, présentation (fr/en/ar), pages légales, 404 ; `admin` en `noindex`. |
| 7. Image d'aperçu réseaux sociaux | Déjà en place | `og.jpg` (1200×630) + variantes `og-en.jpg`, `og-ar.jpg`, balises Open Graph et Twitter. |
| 8. Favicon | Fait | `favicon.ico` (16/32/48) + icône PNG 192 et icône iOS. |
| 9. Sitemap et robots.txt | Fait | `/sitemap.xml` (10 pages propres, dont les 4 pages légales traduites) et `/robots.txt` (admin, API et factures exclus). |
| 10. Texte alternatif | Fait, vérifié | Toutes les `<img>` des pages publiques ont un `alt` ; les logos décoratifs sont vides et `aria-hidden` quand le nom est écrit à côté. |
| 11. Images compressées | Fait | PNG réencodés (icônes 512 : 213 → 146 Ko, 185 → 135 Ko ; 192 : 49 → 38 Ko), JPEG qualité 82 progressifs (64 → 56 Ko). |
| 12. Vitesse vérifiée | Mesurée | En local, compressé : page 1,1 Ko, `app.min.js` 60 Ko, `i18n.min.js` 13 Ko, CSS 5,6 Ko ; première réponse 0,03–0,21 s. Mesure locale, pas un audit Lighthouse. |
| 13. Contraste | Vérifié | Ratios calculés : texte principal 15,5:1, gris 5,3:1 sur crème et 5,6:1 sur blanc, en-tête 7,5:1, boutons 6,7 à 9,1:1, mode sombre 9:1 et 11,6:1. Tous ≥ 4,5:1. |
| 14. Mobile | Déjà en place | `viewport` sur les 10 pages, grilles fluides, 6 points de rupture, boutons ≥ 44 px ; présentation testée à 360 px de large. |
| 15. Page 404 | Fait, testé | `/404` servie avec le statut 404 pour toute adresse inconnue, liens vers l'application et les pages légales. Ouverte dans un navigateur : titre, texte et liens corrects ; statut 404 vérifié en local et en production. |
| 16. Liens cassés | Vérifiés | Contrôle automatique des `href`/`src` locaux sur les 10 pages : aucun cassé (les deux liens `/api/admin/export` de l'admin sont des téléchargements, pas des pages). |
| 17. Validation des formulaires | Fait | Champs `required`, `minlength`, `maxlength`, types e-mail/téléphone, messages d'erreur en clair ; le serveur revalide (e-mail, téléphone, mot de passe). |
| 18. Anti-spam | Fait | Limite d'inscriptions par adresse IP côté serveur, verrouillage après échecs, piège à robots invisible dans le formulaire. |
| 19. Mesure d'audience | Fait, testé | Compteur maison dans D1 : visites par jour et par page publique, sans cookie ni adresse IP. Affiché dans Admin → Santé (30 jours, aujourd'hui, pages les plus vues). Contrôlé dans un navigateur : « 17 sur 30 jours, 17 aujourd'hui », avec le détail par page. |
| 20. Un seul appel à l'action | Fait | La présentation garde un seul bouton principal (« Ouvrir l'application ») ; les pages légales n'ont que la navigation et le contact. |

Les pages légales existent en trois langues (`-en`, `-ar`) avec un sélecteur de
langue, des balises `hreflang` et des liens localisés depuis la présentation et
depuis l'application (le lien suit la langue choisie). Le contenu français reste
la référence ; les traductions doivent être relues en même temps que lui.

À refaire après un changement de domaine : l'URL absolue des balises Open Graph,
le `sitemap.xml`, `robots.txt`, les adresses canoniques et les `hreflang`
(c'est-à-dire les six pages légales et les trois pages de présentation).

## Dépôt GitHub

Le dépôt `ysilue2002/mon-budget-famille`, branche `main`, ne contient plus
l'ancienne application : tout le code React/Express a été retiré et remplacé
par `public/`, `worker.js`, `sites-manifest.json` et ce README. Le commit est
`e2a150d`.

Le projet Supabase et les services Render existent toujours dans leurs
tableaux de bord, avec leurs adresses. En revanche, Render ne peut pas
construire cette version (ce n'est plus une application Node) : l'ancien site
ne sera plus mis à jour et peut être suspendu depuis Render. La nouvelle
application est hébergée sur Sites.

Le détail de l'application est dans le `README.md` à la racine du dépôt.
