/* Web4All — Messagerie : synchronisation entre appareils (Google Apps Script, moteur V8).

   Installation :
   1. Ouvrez votre Google Sheet, puis Extensions > Apps Script.
   2. Remplacez tout le contenu de Code.gs par ce fichier et changez CODE_ACCES ci-dessous.
   3. Déployer > Nouveau déploiement > type « Application Web »,
      Exécuter en tant que : Moi ; Qui a accès : Tout le monde.
   4. Copiez l'adresse qui se termine par /exec et collez-la dans Paramètres > Synchronisation,
      avec le même code d'accès.
   Après une modification de ce fichier : Déployer > Gérer les déploiements > Modifier > Nouvelle version.

   Onglets utilisés : « _donnees » (caché, ne pas modifier), « Suivi » et « Historique »
   (réécrits à chaque synchronisation). Les autres onglets ne sont jamais touchés. */

// Remplacez 'CHANGE-MOI' par un code secret de votre choix (le même que celui saisi dans l'application).
// Tant qu'il vaut 'CHANGE-MOI', toutes les demandes sont refusées.
const CODE_ACCES = 'CHANGE-MOI';

const ONGLET_DONNEES = '_donnees';
const ONGLET_SUIVI = 'Suivi';
const ONGLET_HISTORIQUE = 'Historique';
const TAILLE_MORCEAU = 40000;
const FUSEAU = 'Africa/Porto-Novo';
const STATUTS = {
  en_attente: 'En attente',
  ouvert: 'Ouvert dans WhatsApp',
  envoye: 'Envoyé',
  echec: 'Échec',
  ignore: 'Ignoré'
};
const TYPES_HISTORIQUE = {
  import: 'Import', envoi: 'Envoi', groupe: 'Envoi', modif: 'Modification',
  echec: 'Échec', suppression: 'Suppression', systeme: 'Système'
};

/* ---------- Points d'entrée ---------- */

// Test de connexion (ouvrir l'adresse /exec dans un navigateur).
function doGet(e) {
  return reponse({ ok: true, app: 'web4all' });
}

// Corps attendu (texte JSON) : { code, action: 'pull' | 'push', state }.
function doPost(e) {
  try {
    const demande = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (CODE_ACCES === 'CHANGE-MOI' || demande.code !== CODE_ACCES) return reponse({ ok: false, error: 'code' });
    const verrou = LockService.getScriptLock();
    verrou.waitLock(20000);
    try {
      const classeur = SpreadsheetApp.getActiveSpreadsheet();
      const stocke = lireEtat(classeur);
      if (demande.action === 'pull') {
        return reponse({ ok: true, state: stocke, serverTime: Date.now() });
      }
      if (demande.action === 'push') {
        // mergeStates ne garde que campaigns, drafts, history et deleted : les réglages ne sont jamais stockés.
        const fusionne = mergeStates(stocke, demande.state || {});
        const change = JSON.stringify(fusionne) !== JSON.stringify(stocke);
        if (change) ecrireEtat(classeur, fusionne);
        if (change || !classeur.getSheetByName(ONGLET_SUIVI) || !classeur.getSheetByName(ONGLET_HISTORIQUE)) {
          majOngletsLisibles(classeur, fusionne);
        }
        return reponse({ ok: true, state: fusionne, serverTime: Date.now() });
      }
      return reponse({ ok: false, error: 'action inconnue' });
    } finally {
      verrou.releaseLock();
    }
  } catch (err) {
    return reponse({ ok: false, error: String((err && err.message) || err) });
  }
}

function reponse(objet) {
  return ContentService.createTextOutput(JSON.stringify(objet)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------- Stockage de l'état (onglet caché « _donnees ») ---------- */

function etatVide() {
  return { campaigns: [], drafts: [], history: [], deleted: {} };
}

function ongletDonnees(classeur) {
  let feuille = classeur.getSheetByName(ONGLET_DONNEES);
  if (!feuille) {
    feuille = classeur.insertSheet(ONGLET_DONNEES);
    try { feuille.hideSheet(); } catch (e) { /* impossible de cacher le seul onglet visible */ }
  }
  return feuille;
}

// Concatène les cellules non vides de la colonne A.
function lireEtat(classeur) {
  const feuille = ongletDonnees(classeur);
  const n = feuille.getLastRow();
  if (n < 1) return etatVide();
  const json = feuille.getRange(1, 1, n, 1).getValues()
    .map((ligne) => ligne[0])
    .filter((v) => v !== '' && v != null)
    .map(String)
    .join('');
  if (!json) return etatVide();
  const etat = JSON.parse(json);
  const estObjet = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  return {
    campaigns: Array.isArray(etat.campaigns) ? etat.campaigns : [],
    drafts: Array.isArray(etat.drafts) ? etat.drafts : [],
    history: Array.isArray(etat.history) ? etat.history : [],
    deleted: estObjet(etat.deleted) ? etat.deleted : {}
  };
}

// Découpe le JSON en morceaux de 40 000 caractères (une cellule chacun, colonne A).
function ecrireEtat(classeur, etat) {
  const feuille = ongletDonnees(classeur);
  const json = JSON.stringify(etat);
  const morceaux = [];
  let i = 0;
  while (i < json.length) {
    let fin = Math.min(i + TAILLE_MORCEAU, json.length);
    // Ne pas couper un caractère sur deux cellules (émojis : paires de substitution).
    const c = json.charCodeAt(fin - 1);
    if (fin < json.length && c >= 0xD800 && c <= 0xDBFF) fin--;
    // L'apostrophe empêche Sheets d'interpréter le morceau (formule, nombre, date) ; elle n'est pas relue.
    morceaux.push(["'" + json.slice(i, fin)]);
    i = fin;
  }
  feuille.getRange('A:A').clearContent();
  assurerTaille(feuille, morceaux.length, 1);
  feuille.getRange(1, 1, morceaux.length, 1).setValues(morceaux);
}

function assurerTaille(feuille, lignes, colonnes) {
  if (feuille.getMaxRows() < lignes) feuille.insertRowsAfter(feuille.getMaxRows(), lignes - feuille.getMaxRows());
  if (feuille.getMaxColumns() < colonnes) feuille.insertColumnsAfter(feuille.getMaxColumns(), colonnes - feuille.getMaxColumns());
}

/* ---------- Onglets lisibles « Suivi » et « Historique » ---------- */

function majOngletsLisibles(classeur, etat) {
  const campagnes = {};
  etat.campaigns.forEach((c) => { campagnes[c.id] = c.name || ''; });
  const suivi = etat.drafts.map((d) => [
    texte(campagnes[d.campaignId] || ''),
    texte(d.name || ''),
    texte(formaterNumero(d.phone, d.phoneRaw)),
    texte(STATUTS[d.status] || d.status || ''),
    texte(formaterDate(d.sentAt)),
    texte(formaterDate(d.updatedAt)),
    texte(d.message || '')
  ]);
  ecrireOnglet(classeur, ONGLET_SUIVI, ['Campagne', 'Nom', 'Numéro', 'Statut', 'Envoyé le', 'Modifié le', 'Message'], suivi);

  const historique = etat.history.slice()
    .sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0))
    .map((h) => [texte(formaterDate(h.at)), texte(TYPES_HISTORIQUE[h.type] || h.type || ''), texte(h.text || '')]);
  ecrireOnglet(classeur, ONGLET_HISTORIQUE, ['Date', 'Type', 'Détail'], historique);
}

// Réécrit entièrement un onglet en une seule opération, en-tête en gras et figée.
function ecrireOnglet(classeur, nom, entetes, lignes) {
  let feuille = classeur.getSheetByName(nom);
  if (!feuille) feuille = classeur.insertSheet(nom);
  feuille.clearContents();
  const valeurs = [entetes].concat(lignes);
  assurerTaille(feuille, valeurs.length + 1, entetes.length);
  feuille.getRange(1, 1, valeurs.length, entetes.length).setValues(valeurs);
  feuille.getRange(1, 1, 1, entetes.length).setFontWeight('bold');
  feuille.setFrozenRows(1);
}

// Texte forcé : l'apostrophe empêche Sheets de convertir la cellule (numéro, date, formule).
function texte(v) {
  const s = String(v == null ? '' : v).slice(0, 49000);
  return s === '' ? '' : "'" + s;
}

// +229 01 97 02 84 33 pour un numéro béninois à 12 chiffres, sinon + suivi des chiffres.
function formaterNumero(phone, phoneRaw) {
  const chiffres = String(phone || '').replace(/\D/g, '');
  if (chiffres.length === 12 && chiffres.indexOf('229') === 0) {
    return '+229 ' + chiffres.slice(3).match(/.{2}/g).join(' ');
  }
  if (chiffres) return '+' + chiffres;
  return String(phoneRaw || '');
}

// jj/mm/aaaa hh:mm (heure du Bénin), vide si la date est absente.
function formaterDate(t) {
  const n = Number(t);
  if (!n) return '';
  return Utilities.formatDate(new Date(n), FUSEAU, 'dd/MM/yyyy HH:mm');
}

/* ---------- Fusion de deux états ----------
   Copie identique dans js/app.js et test/merge-test.html : à modifier partout à la fois. */
function mergeStates(a, b) {
  const DAY = 86400000;
  const now = Date.now();
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const list = (v) => (Array.isArray(v) ? v : []);
  const stamp = (x) => Number(x.updatedAt || x.createdAt) || 0;
  a = a || {};
  b = b || {};
  // Suppressions : pour chaque id, la date la plus récente.
  const deleted = {};
  [a.deleted, b.deleted].forEach((src) => {
    if (!src || typeof src !== 'object') return;
    Object.keys(src).forEach((id) => {
      const t = Number(src[id]) || 0;
      if (!has(deleted, id) || t > deleted[id]) deleted[id] = t;
    });
  });
  // Union par id : la version la plus récente gagne, celle de b en cas d'égalité.
  // L'ordre est celui de a, puis les nouveaux éléments de b.
  const unite = (la, lb) => {
    const out = [];
    const pos = Object.create(null);
    [list(la), list(lb)].forEach((items, side) => {
      items.forEach((x) => {
        if (!x || x.id == null) return;
        if (!has(pos, x.id)) { pos[x.id] = out.length; out.push(x); return; }
        const cur = out[pos[x.id]];
        if (stamp(x) > stamp(cur) || (side === 1 && stamp(x) === stamp(cur))) out[pos[x.id]] = x;
      });
    });
    return out;
  };
  const alive = (x) => !(has(deleted, x.id) && deleted[x.id] >= stamp(x));
  const campaigns = unite(a.campaigns, b.campaigns).filter(alive)
    .sort((x, y) => (Number(x.createdAt) || 0) - (Number(y.createdAt) || 0));
  const liveCamp = Object.create(null);
  campaigns.forEach((c) => { liveCamp[c.id] = true; });
  const drafts = unite(a.drafts, b.drafts)
    .filter((d) => alive(d) && !(has(deleted, d.campaignId) && !liveCamp[d.campaignId]));
  // Historique : union par id, du plus récent au plus ancien, 2000 entrées au plus.
  const seen = Object.create(null);
  const history = list(a.history).concat(list(b.history))
    .filter((h) => {
      if (!h || h.id == null || seen[h.id] || has(deleted, h.id)) return false;
      seen[h.id] = true;
      return true;
    })
    .sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0))
    .slice(0, 2000);
  // On oublie les suppressions de plus de 90 jours.
  const kept = {};
  Object.keys(deleted).forEach((id) => {
    if (now - deleted[id] < 90 * DAY) kept[id] = deleted[id];
  });
  return { campaigns, drafts, history, deleted: kept };
}
