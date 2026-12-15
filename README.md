# Web4All — Messagerie

Plateforme de DeafSync pour préparer et envoyer les messages WhatsApp de la campagne Web4All.

**En ligne :** https://paul-kombetto1.github.io/web4all-messagerie/

## Ce qu'elle fait

1. **Import CSV** : colonnes `Numéro` et `Message`, avec une colonne `Nom` facultative (`{nom}` dans le message est remplacé par le nom). Le séparateur est détecté tout seul (virgule, point-virgule, tabulation). Les numéros invalides et les doublons sont signalés.
2. **Brouillons** : un brouillon par destinataire, affiché en carte. On l'ouvre pour relire ou modifier le message et vérifier le numéro, avec un aperçu WhatsApp.
3. **Envoi un par un** : le bouton « Envoyer » ouvre WhatsApp avec le message déjà rempli (lien officiel `wa.me`), puis on appuie sur « Envoyer » dans WhatsApp. C'est gratuit : ni compte Meta ni abonnement.
4. **Suivi** : un tableau de bord, des campagnes et un historique. On peut exporter un CSV et faire une sauvegarde JSON.

## Bon à savoir

- **Où sont les données** : elles sont gardées en local dans le navigateur (localStorage) pour fonctionner hors ligne et enregistrées dans votre compte pour être retrouvées sur tous vos appareils. Pensez à exporter une sauvegarde régulièrement.
- **Code PIN** : le code PIN facultatif protège l'accès sur l'appareil.

## Comptes et synchronisation

Chaque utilisateur crée son compte (nom d'utilisateur et mot de passe) et retrouve automatiquement ses campagnes, brouillons et historique sur tous ses appareils, sans rien configurer. Les données sont gardées en local et fusionnées sans perte avec le compte (récupération au démarrage, au retour sur l'onglet et toutes les minutes ; envoi 2 secondes après chaque modification). Hors ligne, l'application continue de fonctionner et se resynchronise ensuite. Les réglages (code PIN, indicatif, etc.) restent propres à chaque appareil.

Côté hébergement, le stockage repose sur un Google Sheet derrière un script Google Apps Script ([`apps-script/Code.gs`](apps-script/Code.gs) et [`apps-script/appsscript.json`](apps-script/appsscript.json)) publié en application Web (exécuté en tant que propriétaire, accessible à tout le monde). L'administrateur déploie le dossier `apps-script/` avec `clasp` puis renseigne l'adresse `/exec` obtenue dans la constante `API_URL` en haut de [`js/app.js`](js/app.js). Pour fermer les inscriptions, il suffit de passer `INSCRIPTIONS_OUVERTES` à `false` dans `Code.gs` et de redéployer.

La fusion est testée par la page autonome [`test/merge-test.html`](test/merge-test.html) (à ouvrir dans un navigateur).

## Technique

Site statique en HTML, CSS et JavaScript, sans dépendance. Hébergé sur GitHub Pages.
