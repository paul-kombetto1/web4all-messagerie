/* Web4All — Messagerie : comptes et synchronisation entre appareils (Google Apps Script, moteur V8).

   Déployé en application Web (« Exécuter en tant que : Moi », « Qui a accès : Tout le monde »).
   Onglets utilisés dans le Google Sheet (créés automatiquement au besoin) :
   - « _comptes » (caché) : comptes utilisateurs (utilisateur | sel | empreinte | cree_le).
   - « _sessions » (caché) : sessions actives (jeton | utilisateur | expire_le).
   - « _etat_<utilisateur> » (caché) : état JSON de chaque utilisateur, découpé par morceaux.
   - « Suivi - <utilisateur> » et « Historique - <utilisateur> » : vues lisibles réécrites à chaque push.
   Les autres onglets du classeur ne sont jamais touchés. */

// À exécuter une seule fois (bouton « Exécuter ») pour autoriser le script à utiliser ce Google Sheet.
function autoriser() {
  SpreadsheetApp.getActiveSpreadsheet().getName();
  CacheService.getScriptCache();
  LockService.getScriptLock();
}

// Mettre false pour empêcher la création de nouveaux comptes.
const INSCRIPTIONS_OUVERTES = true;

const ONGLET_COMPTES = '_comptes';
const ONGLET_SESSIONS = '_sessions';
const PREFIXE_ETAT = '_etat_';
const TAILLE_MORCEAU = 40000;
const FUSEAU = 'Africa/Porto-Novo';
const REGEX_UTILISATEUR = /^[a-z0-9._-]{3,30}$/;
const MIN_MDP = 6;
const ITERATIONS_MDP = 2000;
const DUREE_SESSION = 180 * 86400000; // 180 jours
const MAX_ECHECS = 8;
const FENETRE_ECHECS_MS = 15 * 60 * 1000; // 15 minutes
const FENETRE_ECHECS_S = 15 * 60;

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

// Corps attendu (texte JSON) : { action, username, password, token, state }.
function doPost(e) {
  try {
    const demande = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = demande.action;
    const verrou = LockService.getScriptLock();
    verrou.waitLock(20000);
    try {
      const classeur = SpreadsheetApp.getActiveSpreadsheet();
      if (action === 'signup') return actionSignup(classeur, demande);
      if (action === 'login') return actionLogin(classeur, demande);
      if (action === 'logout') return actionLogout(classeur, demande);
      if (action === 'pull') return actionPull(classeur, demande);
      if (action === 'push') return actionPush(classeur, demande);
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

/* ---------- Actions ---------- */

function actionSignup(classeur, demande) {
  if (!INSCRIPTIONS_OUVERTES) return reponse({ ok: false, error: 'inscriptions_fermees' });
  const utilisateur = normaliserUtilisateur(demande.username);
  if (!REGEX_UTILISATEUR.test(utilisateur)) return reponse({ ok: false, error: 'utilisateur_invalide' });
  const mdp = typeof demande.password === 'string' ? demande.password : '';
  if (mdp.length < MIN_MDP) return reponse({ ok: false, error: 'mot_de_passe_court' });
  if (trouverCompte(classeur, utilisateur)) return reponse({ ok: false, error: 'utilisateur_existe' });

  const sel = Utilities.getUuid();
  const empreinte = empreinteMotDePasse(sel, mdp);
  ajouterCompte(classeur, utilisateur, sel, empreinte);
  const jeton = creerSession(classeur, utilisateur);
  return reponse({ ok: true, token: jeton, username: utilisateur });
}

function actionLogin(classeur, demande) {
  const utilisateur = normaliserUtilisateur(demande.username);
  const mdp = typeof demande.password === 'string' ? demande.password : '';
  if (!REGEX_UTILISATEUR.test(utilisateur) || !mdp) return reponse({ ok: false, error: 'identifiants' });
  if (tropDEssais(utilisateur)) return reponse({ ok: false, error: 'trop_essais' });

  const compte = trouverCompte(classeur, utilisateur);
  if (!compte) {
    enregistrerEchec(utilisateur);
    return reponse({ ok: false, error: 'identifiants' });
  }
  const calculee = empreinteMotDePasse(compte.sel, mdp);
  if (!egaliteTempsConstant(calculee, compte.empreinte)) {
    enregistrerEchec(utilisateur);
    return reponse({ ok: false, error: 'identifiants' });
  }

  effacerEchecs(utilisateur);
  const jeton = creerSession(classeur, utilisateur);
  return reponse({ ok: true, token: jeton, username: utilisateur });
}

function actionLogout(classeur, demande) {
  const jeton = typeof demande.token === 'string' ? demande.token : '';
  if (jeton) supprimerSession(classeur, jeton);
  return reponse({ ok: true });
}

function actionPull(classeur, demande) {
  const utilisateur = verifierSession(classeur, demande.token);
  if (!utilisateur) return reponse({ ok: false, error: 'session' });
  const stocke = lireEtat(classeur, utilisateur);
  return reponse({ ok: true, state: stocke, username: utilisateur, serverTime: Date.now() });
}

function actionPush(classeur, demande) {
  const utilisateur = verifierSession(classeur, demande.token);
  if (!utilisateur) return reponse({ ok: false, error: 'session' });
  const stocke = lireEtat(classeur, utilisateur);
  // mergeStates ne garde que campaigns, drafts, history et deleted : les réglages ne sont jamais stockés.
  const fusionne = mergeStates(stocke, demande.state || {});
  const change = JSON.stringify(fusionne) !== JSON.stringify(stocke);
  if (change) ecrireEtat(classeur, utilisateur, fusionne);
  const nomSuivi = 'Suivi - ' + utilisateur;
  const nomHist = 'Historique - ' + utilisateur;
  if (change || !classeur.getSheetByName(nomSuivi) || !classeur.getSheetByName(nomHist)) {
    majOngletsLisibles(classeur, utilisateur, fusionne);
  }
  return reponse({ ok: true, state: fusionne, serverTime: Date.now() });
}

/* ---------- Comptes, mots de passe et limitation d'essais ---------- */

function normaliserUtilisateur(v) {
  return String(v == null ? '' : v).trim().toLowerCase();
}

// SHA-256 itéré 2000 fois sur (sel + mot de passe + empreinte précédente), encodé en base64.
function empreinteMotDePasse(sel, mdp) {
  const base = Utilities.newBlob(sel + mdp).getBytes();
  let digest = [];
  for (let i = 0; i < ITERATIONS_MDP; i++) {
    digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, base.concat(digest));
  }
  return Utilities.base64Encode(digest);
}

function egaliteTempsConstant(a, b) {
  const sa = String(a == null ? '' : a);
  const sb = String(b == null ? '' : b);
  let diff = sa.length ^ sb.length;
  const max = Math.max(sa.length, sb.length);
  for (let i = 0; i < max; i++) {
    diff |= (sa.charCodeAt(i) || 0) ^ (sb.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function lireEchecs(utilisateur) {
  const brut = CacheService.getScriptCache().get('echecs:' + utilisateur);
  if (!brut) return [];
  try {
    const liste = JSON.parse(brut);
    if (!Array.isArray(liste)) return [];
    const maintenant = Date.now();
    return liste.filter((t) => maintenant - Number(t) < FENETRE_ECHECS_MS);
  } catch (e) {
    return [];
  }
}

function tropDEssais(utilisateur) {
  return lireEchecs(utilisateur).length >= MAX_ECHECS;
}

function enregistrerEchec(utilisateur) {
  const liste = lireEchecs(utilisateur);
  liste.push(Date.now());
  CacheService.getScriptCache().put('echecs:' + utilisateur, JSON.stringify(liste), FENETRE_ECHECS_S);
}

function effacerEchecs(utilisateur) {
  CacheService.getScriptCache().remove('echecs:' + utilisateur);
}

function ongletCache(classeur, nom, entetes) {
  let feuille = classeur.getSheetByName(nom);
  if (!feuille) {
    feuille = classeur.insertSheet(nom);
    try { feuille.hideSheet(); } catch (e) { /* impossible de cacher le seul onglet visible */ }
  }
  if (entetes && feuille.getLastRow() < 1) {
    assurerTaille(feuille, 1, entetes.length);
    feuille.getRange(1, 1, 1, entetes.length).setValues([entetes]);
  }
  return feuille;
}

function ongletComptes(classeur) {
  return ongletCache(classeur, ONGLET_COMPTES, ['utilisateur', 'sel', 'empreinte', 'cree_le']);
}

function trouverCompte(classeur, utilisateur) {
  const feuille = ongletComptes(classeur);
  const n = feuille.getLastRow();
  if (n < 2) return null;
  const lignes = feuille.getRange(2, 1, n - 1, 4).getValues();
  for (let i = 0; i < lignes.length; i++) {
    if (String(lignes[i][0]) === utilisateur) {
      return {
        utilisateur: String(lignes[i][0]),
        sel: String(lignes[i][1]),
        empreinte: String(lignes[i][2]),
        creeLe: Number(lignes[i][3]) || 0
      };
    }
  }
  return null;
}

function ajouterCompte(classeur, utilisateur, sel, empreinte) {
  const feuille = ongletComptes(classeur);
  const ligne = feuille.getLastRow() + 1;
  assurerTaille(feuille, ligne, 4);
  feuille.getRange(ligne, 1, 1, 4).setValues([[texte(utilisateur), texte(sel), texte(empreinte), Date.now()]]);
}

/* ---------- Sessions (onglet caché « _sessions ») ---------- */

function ongletSessions(classeur) {
  return ongletCache(classeur, ONGLET_SESSIONS, ['jeton', 'utilisateur', 'expire_le']);
}

function lireSessionsActives(feuille) {
  const n = feuille.getLastRow();
  if (n < 2) return [];
  const maintenant = Date.now();
  return feuille.getRange(2, 1, n - 1, 3).getValues()
    .filter((l) => l[0] && l[1] && Number(l[2]) > maintenant)
    .map((l) => ({ jeton: String(l[0]), utilisateur: String(l[1]), expireLe: Number(l[2]) }));
}

function ecrireSessions(feuille, sessions) {
  const lignes = sessions.map((s) => [texte(s.jeton), texte(s.utilisateur), s.expireLe]);
  const valeurs = [['jeton', 'utilisateur', 'expire_le']].concat(lignes);
  feuille.clearContents();
  assurerTaille(feuille, valeurs.length, 3);
  feuille.getRange(1, 1, valeurs.length, 3).setValues(valeurs);
}

function creerSession(classeur, utilisateur) {
  const feuille = ongletSessions(classeur);
  const actives = lireSessionsActives(feuille);
  const jeton = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const expireLe = Date.now() + DUREE_SESSION;
  actives.push({ jeton, utilisateur, expireLe });
  ecrireSessions(feuille, actives);
  return jeton;
}

function verifierSession(classeur, jeton) {
  if (typeof jeton !== 'string' || !jeton) return null;
  const feuille = ongletSessions(classeur);
  const n = feuille.getLastRow();
  if (n < 2) return null;
  const maintenant = Date.now();
  const lignes = feuille.getRange(2, 1, n - 1, 3).getValues();
  for (let i = 0; i < lignes.length; i++) {
    if (Number(lignes[i][2]) > maintenant && egaliteTempsConstant(String(lignes[i][0]), jeton)) {
      return String(lignes[i][1]);
    }
  }
  return null;
}

function supprimerSession(classeur, jeton) {
  const feuille = ongletSessions(classeur);
  const actives = lireSessionsActives(feuille)
    .filter((s) => !egaliteTempsConstant(s.jeton, jeton));
  ecrireSessions(feuille, actives);
}

/* ---------- Stockage de l'état (onglets cachés « _etat_<utilisateur> ») ---------- */

function etatVide() {
  return { campaigns: [], drafts: [], history: [], deleted: {} };
}

function ongletEtat(classeur, utilisateur) {
  return ongletCache(classeur, PREFIXE_ETAT + utilisateur, null);
}

// Concatène les cellules non vides de la colonne A.
function lireEtat(classeur, utilisateur) {
  const feuille = ongletEtat(classeur, utilisateur);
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
function ecrireEtat(classeur, utilisateur, etat) {
  const feuille = ongletEtat(classeur, utilisateur);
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

/* ---------- Onglets lisibles « Suivi - <utilisateur> » et « Historique - <utilisateur> » ---------- */

function majOngletsLisibles(classeur, utilisateur, etat) {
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
  ecrireOnglet(classeur, 'Suivi - ' + utilisateur, ['Campagne', 'Nom', 'Numéro', 'Statut', 'Envoyé le', 'Modifié le', 'Message'], suivi);

  const historique = etat.history.slice()
    .sort((x, y) => (Number(y.at) || 0) - (Number(x.at) || 0))
    .map((h) => [texte(formaterDate(h.at)), texte(TYPES_HISTORIQUE[h.type] || h.type || ''), texte(h.text || '')]);
  ecrireOnglet(classeur, 'Historique - ' + utilisateur, ['Date', 'Type', 'Détail'], historique);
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
