# Web4All — Messagerie

Plateforme de DeafSync pour préparer et envoyer les messages WhatsApp de la campagne Web4All.

**En ligne :** https://paul-kombetto1.github.io/web4all-messagerie/

## Ce qu'elle fait

1. **Import CSV** : colonnes `Numéro` et `Message`, avec une colonne `Nom` facultative (`{nom}` dans le message est remplacé par le nom). Le séparateur est détecté tout seul (virgule, point-virgule, tabulation). Les numéros invalides et les doublons sont signalés.
2. **Brouillons** : un brouillon par destinataire, affiché en carte. On l'ouvre pour relire ou modifier le message et vérifier le numéro, avec un aperçu WhatsApp.
3. **Envoi un par un** : le bouton « Envoyer » ouvre WhatsApp avec le message déjà rempli (lien officiel `wa.me`), puis on appuie sur « Envoyer » dans WhatsApp. C'est gratuit : ni compte Meta ni abonnement.
4. **Suivi** : un tableau de bord, des campagnes et un historique. On peut exporter un CSV et faire une sauvegarde JSON.

## Bon à savoir

- **Où sont les données** : sans synchronisation, elles restent dans le navigateur qui les a créées (localStorage), sans serveur. Avec la synchronisation, elles sont aussi enregistrées dans votre Google Sheet. Pensez à exporter une sauvegarde régulièrement.
- **Code PIN** : le code PIN facultatif protège l'accès sur l'appareil.

## Synchronisation entre appareils

Pour retrouver les mêmes campagnes, brouillons et historique sur le téléphone et l'ordinateur, gratuitement, l'application peut utiliser **votre propre Google Sheet** comme stockage, via un petit script Google Apps Script publié en application Web. Le code du script est dans [`apps-script/Code.gs`](apps-script/Code.gs).

1. Créez un Google Sheet, ouvrez **Extensions > Apps Script** et collez le contenu de `apps-script/Code.gs`.
2. Remplacez `CHANGE-MOI` par un code secret de votre choix.
3. **Déployer > Nouveau déploiement > Application Web** : exécuter en tant que « Moi », accès « Tout le monde ». Copiez l'adresse qui se termine par `/exec`.
4. Dans l'application, sur chaque appareil : **Paramètres > Synchronisation**, collez l'adresse et le code, puis « Connecter cet appareil ».

Principe : chaque appareil garde ses données en local et échange avec le script (récupération au démarrage, au retour sur l'onglet et toutes les minutes ; envoi 2 secondes après chaque modification). Les deux versions sont fusionnées sans perte : la modification la plus récente l'emporte et les suppressions sont propagées. Hors ligne, l'application continue de fonctionner et se resynchronise ensuite. Les réglages (code PIN, indicatif, etc.) restent propres à chaque appareil. Le Google Sheet contient un onglet caché `_donnees` (ne pas le modifier) et deux onglets lisibles, **Suivi** et **Historique**, réécrits à chaque synchronisation. Après une modification du script, publiez une nouvelle version (Déployer > Gérer les déploiements).

La fusion est testée par la page autonome [`test/merge-test.html`](test/merge-test.html) (à ouvrir dans un navigateur).

## Technique

Site statique en HTML, CSS et JavaScript, sans dépendance. Hébergé sur GitHub Pages.
