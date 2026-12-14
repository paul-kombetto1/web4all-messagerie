# Web4All — Messagerie

Plateforme de DeafSync pour préparer et envoyer les messages WhatsApp de la campagne Web4All.

**En ligne :** https://paul-kombetto1.github.io/web4all-messagerie/

## Ce qu'elle fait

1. **Import CSV** : colonnes `Numéro` et `Message`, avec une colonne `Nom` facultative (`{nom}` dans le message est remplacé par le nom). Le séparateur est détecté tout seul (virgule, point-virgule, tabulation). Les numéros invalides et les doublons sont signalés.
2. **Brouillons** : un brouillon par destinataire, affiché en carte. On l'ouvre pour relire ou modifier le message et vérifier le numéro, avec un aperçu WhatsApp.
3. **Envoi un par un** : le bouton « Envoyer » ouvre WhatsApp avec le message déjà rempli (lien officiel `wa.me`), puis on appuie sur « Envoyer » dans WhatsApp. C'est gratuit : ni compte Meta ni abonnement.
4. **Suivi** : un tableau de bord, des campagnes et un historique. On peut exporter un CSV et faire une sauvegarde JSON.

## Bon à savoir

- **Où sont les données** : elles restent dans le navigateur qui les a créées (localStorage), sans serveur. Pensez à exporter une sauvegarde régulièrement.
- **Code PIN** : le code PIN facultatif protège l'accès sur l'appareil.

## Technique

Site statique en HTML, CSS et JavaScript, sans dépendance. Hébergé sur GitHub Pages.
