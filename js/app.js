/* Web4All — Messagerie (DeafSync)
   Application statique : import CSV -> brouillons -> envoi via lien officiel WhatsApp (wa.me).
   Les données sont gardées localement (localStorage) et synchronisées avec votre compte
   via Google Apps Script (apps-script/Code.gs). */
(() => {
  'use strict';

  const API_URL = 'https://script.google.com/macros/s/AKfycbyY5unVVs7NElWe4Eg727akQlfgmkjldALYCdSWlXfYlqu9a4VsaZmd8NEC40LSzpg/exec'; // adresse /exec du script Google, renseignée au déploiement

  /* ---------- Données ---------- */
  const KEY = 'web4all.v1';
  const DEFAULT_SETTINGS = { autoConfirm: true, defaultCountry: '229', pinHash: null };
  const STATUS = {
    en_attente: 'En attente',
    ouvert: 'Ouvert dans WhatsApp',
    envoye: 'Envoyé',
    echec: 'Échec',
    ignore: 'Ignoré'
  };
  const HIST_TYPES = {
    import: 'Import', envoi: 'Envoi', modif: 'Modification',
    echec: 'Échec', suppression: 'Suppression', systeme: 'Système'
  };
  const WIN_NAME = 'web4all_wa';

  let S = load();

  // deleted : { id: date de suppression } pour propager les suppressions aux autres appareils.
  function emptyState() {
    return { campaigns: [], drafts: [], history: [], deleted: {}, settings: { ...DEFAULT_SETTINGS } };
  }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY));
      if (raw && Array.isArray(raw.drafts)) {
        return {
          campaigns: (raw.campaigns || []).map((c) => (c.updatedAt ? c : { ...c, updatedAt: c.createdAt || 0 })),
          drafts: raw.drafts, history: raw.history || [],
          deleted: isObj(raw.deleted) ? raw.deleted : {}, // ancien format : pas de deleted
          settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) }
        };
      }
    } catch (e) { /* données illisibles : on repart à zéro */ }
    return emptyState();
  }
  // fromSync = true : enregistrement après une synchronisation, sans relancer d'envoi.
  function save(fromSync) {
    try { localStorage.setItem(KEY, JSON.stringify(S)); }
    catch (e) { toast('Stockage du navigateur plein : exportez une sauvegarde puis supprimez d\'anciennes campagnes.', 'error'); }
    if (fromSync !== true) schedulePush();
  }
  function log(type, text) {
    S.history.unshift({ id: uid(), at: Date.now(), type, text });
    if (S.history.length > 2000) S.history.length = 2000;
  }
  // Marque des éléments comme supprimés (campagnes, brouillons, entrées d'historique).
  function markDeleted(ids) {
    const now = Date.now();
    ids.forEach((id) => { S.deleted[id] = now; });
  }

  /* ---------- Fusion de deux états ----------
     Copie identique dans apps-script/Code.gs et test/merge-test.html : à modifier partout à la fois. */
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

  /* ---------- Outils ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, one, many) => n + ' ' + (n > 1 ? many : one);
  const fmtNum = (n) => new Intl.NumberFormat('fr-FR').format(n);
  const fmtDate = (t) => t ? new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const fmtDateTime = (t) => t ? new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const fmtDuration = (s) => {
    if (s < 60) return s + ' s';
    const m = Math.floor(s / 60), r = s % 60;
    if (m < 60) return m + ' min' + (r ? ' ' + r + ' s' : '');
    return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
  };
  const normKey = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
  const getDraft = (id) => S.drafts.find((d) => d.id === id);
  const getCampaign = (id) => S.campaigns.find((c) => c.id === id);

  function download(name, content, type) {
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ---------- Numéros de téléphone ---------- */
  const CODES = ['229', '225', '221', '228', '226', '227', '223', '224', '237', '241', '242', '243', '235', '236', '240', '250', '257', '261', '216', '212', '213', '33', '32', '41', '1'];

  function normPhone(raw, cc) {
    let s = String(raw || '').trim().replace(/[^\d+]/g, '');
    if (s.startsWith('00')) s = '+' + s.slice(2);
    let digits;
    if (s.startsWith('+')) {
      digits = s.slice(1).replace(/\+/g, '');
    } else {
      s = s.replace(/\+/g, '');
      if (cc && s.startsWith(cc) && s.length >= cc.length + 8) digits = s;
      else if (s.length >= 8 && s.length <= 10) digits = (cc || '') + s;
      else digits = s;
    }
    const valid = /^\d{10,15}$/.test(digits);
    return { digits, valid };
  }

  function fmtPhone(digits) {
    if (!digits) return '';
    const code = CODES.find((c) => digits.startsWith(c) && digits.length - c.length >= 7) || '';
    const rest = digits.slice(code.length);
    const pairs = rest.length % 2 === 0 ? rest.match(/.{1,2}/g) : [rest.slice(0, 1)].concat(rest.slice(1).match(/.{1,2}/g) || []);
    return '+' + (code ? code + ' ' : '') + pairs.join(' ');
  }

  // Numéro affiché : formaté s'il est valide, sinon tel qu'il a été saisi.
  const showPhone = (d) => normPhone(d.phone, '').valid ? fmtPhone(d.phone) : (d.phoneRaw || d.phone || '');

  const waUrl = (digits, text) => 'https://wa.me/' + digits + '?text=' + encodeURIComponent(text || '');

  /* ---------- CSV ---------- */
  function parseCSV(text) {
    text = String(text || '').replace(/^﻿/, '');
    const firstLine = text.split(/\r?\n/).find((l) => l.trim() !== '') || '';
    let delim = ',', best = 0;
    for (const c of [';', ',', '\t', '|']) {
      const n = firstLine.split(c).length - 1;
      if (n > best) { best = n; delim = c; }
    }
    const rows = [];
    let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { f += '"'; i++; } else q = false;
        } else f += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) { row.push(f); f = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(f); rows.push(row); row = []; f = '';
      } else f += ch;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }

  const HEAD_PHONE = ['numero', 'numeros', 'phonenumber', 'telephones', 'num', 'telephone', 'tel', 'phone', 'whatsapp', 'mobile', 'contact', 'numerowhatsapp', 'numerodetelephone'];
  const HEAD_MSG = ['message', 'messages', 'texte', 'text', 'msg', 'contenu'];
  const HEAD_NAME = ['nom', 'name', 'entreprise', 'client', 'prenom', 'nomcomplet', 'societe', 'commerce', 'boutique'];

  function analyzeCSV(text, fileName) {
    const rows = parseCSV(text);
    const res = { fileName, rows: 0, ready: [], invalid: [], dups: 0, headerFound: false, error: null };
    if (!rows.length) { res.error = 'Le fichier est vide.'; return res; }
    const head = rows[0].map(normKey);
    let iPhone = head.findIndex((h) => HEAD_PHONE.includes(h));
    let iMsg = head.findIndex((h) => HEAD_MSG.includes(h));
    let iName = head.findIndex((h, k) => k !== iPhone && HEAD_NAME.includes(h));
    let data = rows;
    if (iPhone >= 0 || iMsg >= 0) {
      res.headerFound = true;
      data = rows.slice(1);
      if (iPhone < 0) iPhone = iMsg === 0 ? 1 : 0;
      if (iMsg < 0) iMsg = [0, 1, 2].find((k) => k !== iPhone && k !== iName);
    } else {
      iPhone = 0; iMsg = 1; iName = -1;
    }
    const seen = new Set();
    const cc = S.settings.defaultCountry;
    data.forEach((r, k) => {
      const phoneRaw = String(r[iPhone] || '').trim();
      const name = iName >= 0 ? String(r[iName] || '').trim() : '';
      let message = String(r[iMsg] || '').trim();
      message = message.replace(/\{\s*nom\s*\}/gi, name);
      if (!phoneRaw && !message) return;
      res.rows++;
      const p = normPhone(phoneRaw, cc);
      const item = { line: k + (res.headerFound ? 2 : 1), phoneRaw, phone: p.digits, name, message, error: null };
      if (!p.valid) item.error = 'Numéro invalide';
      else if (!message) item.error = 'Message vide';
      if (!item.error && seen.has(p.digits)) { res.dups++; return; }
      if (!item.error) seen.add(p.digits);
      (item.error ? res.invalid : res.ready).push(item);
    });
    if (!res.rows) res.error = 'Aucune ligne exploitable dans ce fichier.';
    return res;
  }

  const SAMPLE_CSV = '﻿Numéro;Nom;Message\n' +
    '+229 01 00 00 00 01;Boutique Awa;"Bonjour {nom}, c\'est l\'équipe DeafSync. Comme convenu au téléphone, voici les détails de Web4All : un site web et 2 vidéos offerts pour votre activité. Je vous envoie un exemple ?"\n' +
    '+229 01 00 00 00 02;Restaurant Chez Koffi;"Bonjour {nom}, merci pour notre échange. Avec Web4All, vos clients pourront voir votre menu et commander sur WhatsApp depuis votre site. Voulez-vous voir un exemple ?"\n' +
    '+229 01 00 00 00 03;Salon Grâce;"Bonjour {nom}, comme promis, voici le lien de Web4All : giving-back-deafsync.vercel.app. Il reste des places, on réserve la vôtre ?"\n';

  /* ---------- Statistiques ---------- */
  function stats(list) {
    const s = { total: list.length, en_attente: 0, ouvert: 0, envoye: 0, echec: 0, ignore: 0 };
    list.forEach((d) => { s[d.status] = (s[d.status] || 0) + 1; });
    s.ready = s.total - s.echec;
    s.pending = s.en_attente + s.ouvert;
    return s;
  }
  const campaignDrafts = (cid) => S.drafts.filter((d) => d.campaignId === cid);

  /* ---------- Icônes ---------- */
  const I = {
    dashboard: '<path d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    drafts: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    campaigns: '<path d="M3 7h18M3 12h18M3 17h12"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
    send: '<path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
    edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    play: '<path d="m7 4 13 8-13 8z"/>',
    skip: '<path d="m5 4 10 8-10 8zM19 5v14"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    sync: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5M3 21v-5h5"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><path d="M1 1l22 22"/>',
    whatsapp: '<path d="M20.5 3.5A11.8 11.8 0 0 0 1.9 17.8L.3 23.7l6-1.6A11.8 11.8 0 0 0 20.5 3.5zM12.1 21.6a9.8 9.8 0 0 1-5-1.4l-.4-.2-3.6.9 1-3.5-.2-.4a9.8 9.8 0 1 1 8.2 4.6zm5.4-7.3c-.3-.2-1.8-.9-2-1s-.5-.1-.7.1-.8 1-1 1.2-.4.2-.7.1a8 8 0 0 1-4-3.5c-.3-.5.3-.5.9-1.6.1-.2 0-.4 0-.5l-.9-2.2c-.2-.6-.5-.5-.7-.5h-.6a1.1 1.1 0 0 0-.8.4 3.4 3.4 0 0 0-1 2.5 5.9 5.9 0 0 0 1.2 3.1 13.5 13.5 0 0 0 5.2 4.6c1.9.8 2.7.9 3.6.8a3.1 3.1 0 0 0 2-1.4 2.5 2.5 0 0 0 .2-1.4c-.1-.1-.3-.2-.7-.4z"/>'
  };
  const icon = (name, cls = '') => name === 'whatsapp'
    ? '<svg class="ic ' + cls + '" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + I.whatsapp + '</svg>'
    : '<svg class="ic ' + cls + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + I[name] + '</svg>';

  /* ---------- Navigation ---------- */
  const NAV = [
    { id: 'dashboard', label: 'Tableau de bord', short: 'Accueil', icon: 'dashboard' },
    { id: 'nouvelle', label: 'Nouvelle campagne', short: 'Nouvelle', icon: 'plus' },
    { id: 'brouillons', label: 'Brouillons', short: 'Brouillons', icon: 'drafts' },
    { id: 'campagnes', label: 'Campagnes', short: 'Campagnes', icon: 'campaigns' },
    { id: 'historique', label: 'Historique', short: 'Historique', icon: 'history' },
    { id: 'parametres', label: 'Paramètres', short: 'Paramètres', icon: 'settings' }
  ];
  const LOGO = '<span class="logo">Web<b>4</b>All</span><span class="logo-sub">Messagerie</span>';

  function route() {
    const h = location.hash.replace(/^#\/?/, '');
    const [path, qs] = h.split('?');
    const params = new URLSearchParams(qs || '');
    const id = NAV.some((n) => n.id === path) ? path : 'dashboard';
    return { id, params };
  }

  function renderChrome(active) {
    const pendingCount = S.drafts.filter((d) => d.status === 'en_attente').length;
    $('#sidebar').innerHTML =
      '<div class="brand">' + LOGO + '</div>' +
      '<nav class="side-nav">' + NAV.map((n) =>
        '<a href="#/' + n.id + '" class="side-link' + (n.id === active ? ' active' : '') + '"' + (n.id === active ? ' aria-current="page"' : '') + '>' +
        icon(n.icon) + '<span>' + n.label + '</span>' +
        (n.id === 'brouillons' && pendingCount ? '<em class="count">' + fmtNum(pendingCount) + '</em>' : '') + '</a>').join('') +
      '</nav>' +
      '<div class="side-foot">' + syncIndicator() +
      (S.settings.pinHash ? '<button class="side-link" data-action="lock">' + icon('lock') + '<span>Verrouiller</span></button>' : '') +
      '<p class="side-note">Une initiative <strong>DeafSync</strong></p></div>';

    const cur = NAV.find((n) => n.id === active);
    $('#topbar').innerHTML = '<div class="brand">' + LOGO + '</div><div class="top-meta"><span class="top-title">' + esc(cur.label) + '</span>' + syncIndicator() + '</div>';

    const mobile = ['dashboard', 'nouvelle', 'brouillons', 'campagnes'];
    $('#bottomnav').innerHTML = mobile.map((id) => {
      const n = NAV.find((x) => x.id === id);
      return '<a href="#/' + id + '" class="bn' + (id === active ? ' active' : '') + '" aria-label="' + n.label + '">' + icon(n.icon) + '<span>' + n.short + '</span>' +
        (id === 'brouillons' && pendingCount ? '<em class="dot"></em>' : '') + '</a>';
    }).join('') +
      '<button class="bn' + (['historique', 'parametres'].includes(active) ? ' active' : '') + '" data-action="more-menu" aria-label="Plus">' + icon('more') + '<span>Plus</span></button>';
  }

  /* ---------- État de l'interface ---------- */
  const ui = { campaign: 'all', status: 'all', q: '', selected: new Set(), limit: 60, histType: 'all', pending: null, modalDraft: null, modalList: [] };

  function render() {
    const r = route();
    if (r.id === 'brouillons' && r.params.get('c')) {
      ui.campaign = r.params.get('c');
      ui.status = 'all';
      ui.selected.clear();
      history.replaceState(null, '', '#/brouillons');
    }
    renderChrome(r.id);
    const views = { dashboard: viewDashboard, nouvelle: viewNew, brouillons: viewDrafts, campagnes: viewCampaigns, historique: viewHistory, parametres: viewSettings };
    $('#app').innerHTML = '<div class="page page-' + r.id + '">' + views[r.id]() + '</div>';
    if (r.id === 'nouvelle') bindDropzone();
  }

  function refresh() {
    const y = window.scrollY;
    const focus = document.activeElement && document.activeElement.id;
    const caret = focus && document.activeElement.selectionStart;
    render();
    window.scrollTo(0, y);
    if (focus && $('#' + focus)) {
      const el = $('#' + focus);
      el.focus();
      if (caret != null && el.setSelectionRange) el.setSelectionRange(caret, caret);
    }
  }

  /* ---------- Vues ---------- */
  function pageHead(title, sub, actions = '') {
    return '<div class="page-head"><div><h1>' + title + '</h1>' + (sub ? '<p class="sub">' + sub + '</p>' : '') + '</div>' +
      (actions ? '<div class="head-actions">' + actions + '</div>' : '') + '</div>';
  }

  function emptyView(title, text, actions) {
    return '<div class="empty"><div class="empty-ic">' + icon('drafts') + '</div><h2>' + title + '</h2><p>' + text + '</p><div class="empty-actions">' + actions + '</div></div>';
  }

  function viewDashboard() {
    const st = stats(S.drafts);
    const head = pageHead('Tableau de bord', 'Vos messages WhatsApp en un coup d\'œil.',
      '<a class="btn btn-primary" href="#/nouvelle">' + icon('upload') + 'Importer un CSV</a>');
    if (!S.drafts.length) {
      return head + emptyView('Bienvenue sur Web4All Messagerie',
        'Importez un fichier CSV avec deux colonnes, Numéro et Message. Chaque ligne devient un brouillon prêt à envoyer sur WhatsApp.',
        '<a class="btn btn-primary" href="#/nouvelle">' + icon('upload') + 'Importer un fichier CSV</a>' +
        '<button class="btn btn-ghost" data-action="sample">' + icon('download') + 'Télécharger un exemple de CSV</button>');
    }
    const rate = st.ready ? Math.round((st.envoye / st.ready) * 100) : 0;
    const kpis = [
      { k: 'Contacts importés', v: st.total, ic: 'users', cls: 'k-navy' },
      { k: 'Brouillons prêts', v: st.ready, ic: 'drafts', cls: 'k-gold' },
      { k: 'Envoyés', v: st.envoye, ic: 'check', cls: 'k-green' },
      { k: 'En attente', v: st.pending, ic: 'clock', cls: 'k-blue' },
      { k: 'Échecs', v: st.echec, ic: 'alert', cls: 'k-coral' }
    ];
    const last = S.campaigns.slice().sort((a, b) => b.createdAt - a.createdAt)[0];
    let lastHtml = '';
    if (last) {
      const ls = stats(campaignDrafts(last.id));
      const lr = ls.ready ? Math.round((ls.envoye / ls.ready) * 100) : 0;
      lastHtml = '<section class="panel"><div class="panel-head"><h2>Dernière campagne</h2><a class="link" href="#/campagnes">Toutes les campagnes</a></div>' +
        '<div class="last-camp"><div><h3>' + esc(last.name) + '</h3><p class="muted">' + fmtDate(last.createdAt) + ' · ' + plural(ls.total, 'contact', 'contacts') + '</p></div>' +
        '<div class="progress"><span style="width:' + lr + '%"></span></div>' +
        '<p class="camp-line"><b>' + fmtNum(ls.envoye) + '</b> ' + (ls.envoye > 1 ? 'envoyés' : 'envoyé') + ' · <b>' + fmtNum(ls.pending) + '</b> en attente · <b>' + fmtNum(ls.echec) + '</b> ' + (ls.echec > 1 ? 'échecs' : 'échec') + '</p>' +
        '<a class="btn btn-primary" href="#/brouillons?c=' + esc(last.id) + '">' + icon('send') + 'Reprendre</a></div></section>';
    }
    const recent = S.history.slice(0, 6);
    return head +
      '<div class="kpis">' + kpis.map((x) => '<div class="kpi ' + x.cls + '"><span class="kpi-ic">' + icon(x.ic) + '</span><b>' + fmtNum(x.v) + '</b><span>' + x.k + '</span></div>').join('') + '</div>' +
      '<section class="panel rate"><div class="panel-head"><h2>Taux d\'envoi</h2><b class="rate-num">' + rate + ' %</b></div>' +
      '<div class="progress big"><span style="width:' + rate + '%"></span></div>' +
      '<p class="muted">' + fmtNum(st.envoye) + ' messages envoyés sur ' + fmtNum(st.ready) + ' brouillons prêts.</p></section>' +
      '<div class="grid-2">' + lastHtml +
      '<section class="panel"><div class="panel-head"><h2>Activité récente</h2><a class="link" href="#/historique">Historique</a></div>' +
      (recent.length ? '<ul class="feed">' + recent.map(feedItem).join('') + '</ul>' : '<p class="muted">Aucune activité pour l\'instant.</p>') +
      '</section></div>';
  }

  function feedItem(h) {
    const ic = { import: 'upload', envoi: 'send', groupe: 'send', modif: 'edit', echec: 'alert', suppression: 'trash', systeme: 'settings' }[h.type] || 'clock';
    return '<li class="feed-item t-' + h.type + '"><span class="feed-ic">' + icon(ic) + '</span><div><p>' + esc(h.text) + '</p><time>' + fmtDateTime(h.at) + '</time></div></li>';
  }

  function viewNew() {
    const head = pageHead('Nouvelle campagne', 'Importez vos contacts : chaque ligne devient un brouillon personnalisé.');
    if (ui.pending) return head + viewPreview(ui.pending);
    return head +
      '<div class="grid-new">' +
      '<section class="panel">' +
      '<label class="dropzone" id="dropzone" for="file-csv" tabindex="0">' +
      '<span class="dz-ic">' + icon('upload') + '</span>' +
      '<strong>Glissez votre fichier CSV ici</strong><span class="muted">ou</span>' +
      '<span class="btn btn-primary">Choisir un fichier</span>' +
      '<span class="muted small">Fichier .csv ou .txt, encodé en UTF-8</span>' +
      '<input type="file" id="file-csv" accept=".csv,.txt,text/csv,text/plain" hidden></label>' +
      '<details class="paste"><summary>Ou coller le contenu CSV</summary>' +
      '<textarea id="paste-csv" rows="6" placeholder="Numéro;Message&#10;+229 01 97 00 00 00;Bonjour, ..."></textarea>' +
      '<button class="btn btn-dark" data-action="analyze-paste">Analyser le texte</button></details>' +
      '</section>' +
      '<aside class="panel format"><h2>Format attendu</h2>' +
      '<p>Deux colonnes obligatoires, une ligne par contact :</p>' +
      '<div class="code">Numéro;Message<br>+229 01 97 00 00 01;Bonjour, ...</div>' +
      '<ul class="tips"><li>Une colonne <b>Nom</b> est facultative : écrivez <b>{nom}</b> dans le message pour l\'insérer.</li>' +
      '<li>Séparateur virgule, point-virgule ou tabulation : il est détecté tout seul.</li>' +
      '<li>Un numéro sans indicatif reçoit l\'indicatif +' + esc(S.settings.defaultCountry) + ' (modifiable dans les paramètres).</li>' +
      '<li>N\'importez que des contacts qui ont accepté d\'être contactés.</li></ul>' +
      '<button class="btn btn-ghost" data-action="sample">' + icon('download') + 'Télécharger l\'exemple</button></aside>' +
      '</div>';
  }

  function viewPreview(p) {
    const dflt = (p.fileName ? p.fileName.replace(/\.[^.]+$/, '') : 'Campagne') + ' — ' + new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
    const sample = p.ready.slice(0, 5);
    return '<section class="panel preview">' +
      '<div class="preview-stats">' +
      '<div class="ps ok"><b>' + fmtNum(p.ready.length) + '</b><span>' + (p.ready.length > 1 ? 'brouillons prêts' : 'brouillon prêt') + '</span></div>' +
      '<div class="ps bad"><b>' + fmtNum(p.invalid.length) + '</b><span>' + (p.invalid.length > 1 ? 'lignes en erreur' : 'ligne en erreur') + '</span></div>' +
      '<div class="ps dup"><b>' + fmtNum(p.dups) + '</b><span>' + (p.dups > 1 ? 'doublons écartés' : 'doublon écarté') + '</span></div></div>' +
      (sample.length ? '<h3>Aperçu</h3><div class="mini-cards">' + sample.map((d) =>
        '<div class="mini"><div class="mini-top">' + avatar(d.name, d.phone) + '<div><b>' + esc(d.name || fmtPhone(d.phone)) + '</b><span>' + esc(fmtPhone(d.phone)) + '</span></div></div><p>' + esc(d.message) + '</p></div>').join('') + '</div>' : '') +
      (p.invalid.length ? '<details class="errors"><summary>' + (p.invalid.length > 1 ? 'Voir les ' + p.invalid.length + ' lignes en erreur' : 'Voir la ligne en erreur') + '</summary><ul>' +
        p.invalid.slice(0, 50).map((d) => '<li>Ligne ' + d.line + ' : <b>' + esc(d.phoneRaw || '(vide)') + '</b> — ' + esc(d.error) + '</li>').join('') + '</ul>' +
        '<p class="muted small">Ces lignes seront gardées avec le statut « Échec » pour que vous puissiez les corriger.</p></details>' : '') +
      '<div class="field"><label for="camp-name">Nom de la campagne</label><input id="camp-name" type="text" maxlength="80" value="' + esc(dflt) + '"></div>' +
      '<div class="row-actions"><button class="btn btn-ghost" data-action="cancel-import">Annuler</button>' +
      '<button class="btn btn-primary" data-action="create-drafts"' + (p.ready.length + p.invalid.length ? '' : ' disabled') + '>' + icon('drafts') + 'Créer les brouillons</button></div>' +
      '</section>';
  }

  function avatar(name, phone) {
    const label = (name || '').trim();
    const initials = label ? label.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() : '';
    let h = 0; const seed = label || phone || '';
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) % 360;
    return '<span class="avatar" style="--h:' + h + '">' + (initials ? esc(initials) : icon('user')) + '</span>';
  }

  function badge(status) {
    return '<span class="badge b-' + status + '">' + STATUS[status] + '</span>';
  }

  function filteredDrafts() {
    const q = normKey(ui.q);
    const qDigits = ui.q.replace(/\D/g, '');
    return S.drafts.filter((d) => {
      if (ui.campaign !== 'all' && d.campaignId !== ui.campaign) return false;
      if (ui.status !== 'all' && d.status !== ui.status) return false;
      if (ui.q) {
        const hit = (qDigits && d.phone.includes(qDigits)) || normKey(d.name).includes(q) || normKey(d.message).includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }

  function viewDrafts() {
    if (ui.campaign !== 'all' && !getCampaign(ui.campaign)) ui.campaign = 'all';
    const head = pageHead('Brouillons', 'Relisez, modifiez et envoyez chaque message.',
      '<a class="btn btn-primary" href="#/nouvelle">' + icon('upload') + 'Importer un CSV</a>');
    if (!S.drafts.length) {
      return head + emptyView('Aucun brouillon', 'Importez un fichier CSV pour créer vos premiers brouillons.',
        '<a class="btn btn-primary" href="#/nouvelle">' + icon('upload') + 'Importer un fichier CSV</a>');
    }
    const base = ui.campaign === 'all' ? S.drafts : campaignDrafts(ui.campaign);
    const st = stats(base);
    const list = filteredDrafts();
    const shown = list.slice(0, ui.limit);
    const chips = [['all', 'Tous', st.total]].concat(Object.keys(STATUS).map((k) => [k, STATUS[k], st[k]]));
    const sel = ui.selected.size;
    return head +
      '<div class="toolbar">' +
      '<div class="tb-row">' +
      '<select id="f-campaign" aria-label="Campagne"><option value="all">Toutes les campagnes</option>' +
      S.campaigns.slice().sort((a, b) => b.createdAt - a.createdAt).map((c) => '<option value="' + esc(c.id) + '"' + (c.id === ui.campaign ? ' selected' : '') + '>' + esc(c.name) + '</option>').join('') + '</select>' +
      '<label class="search">' + icon('search') + '<input id="f-search" type="search" placeholder="Numéro, nom ou mot-clé" value="' + esc(ui.q) + '"></label>' +
      '</div>' +
      '<div class="chips" role="tablist">' + chips.map(([k, l, n]) =>
        '<button class="chip' + (ui.status === k ? ' on' : '') + (k !== 'all' ? ' c-' + k : '') + '" data-action="filter-status" data-v="' + k + '" role="tab" aria-selected="' + (ui.status === k) + '">' + l + ' <em>' + fmtNum(n) + '</em></button>').join('') + '</div>' +
      '</div>' +
      '<div class="selbar' + (sel ? ' on' : '') + '">' +
      '<label class="check"><input type="checkbox" data-action="select-all"' + (sel && sel >= list.length && list.length ? ' checked' : '') + '><span>' + (sel ? plural(sel, 'sélectionné', 'sélectionnés') : 'Tout sélectionner (' + fmtNum(list.length) + ')') + '</span></label>' +
      (sel ? '<div class="sel-actions">' +
        '<button class="btn btn-sm btn-ghost" data-action="sel-status" data-v="envoye">Marquer envoyé</button>' +
        '<button class="btn btn-sm btn-ghost" data-action="sel-status" data-v="en_attente">Remettre en attente</button>' +
        '<button class="btn btn-sm btn-ghost" data-action="sel-status" data-v="ignore">Ignorer</button>' +
        '<button class="btn btn-sm btn-danger-ghost" data-action="sel-delete">' + icon('trash') + 'Supprimer</button>' +
        '<button class="btn btn-sm btn-link" data-action="sel-clear">Désélectionner</button></div>' : '') +
      '</div>' +
      (list.length ? '<div class="cards">' + shown.map(draftCard).join('') + '</div>' +
        (list.length > shown.length ? '<div class="more"><button class="btn btn-ghost" data-action="more">Afficher plus (' + fmtNum(list.length - shown.length) + ' restants)</button></div>' : '')
        : '<div class="empty small"><p>Aucun brouillon ne correspond à ces filtres.</p><button class="btn btn-ghost" data-action="reset-filters">Effacer les filtres</button></div>');
  }

  function draftCard(d) {
    const camp = ui.campaign === 'all' ? getCampaign(d.campaignId) : null;
    const checked = ui.selected.has(d.id);
    const date = d.sentAt ? 'Envoyé le ' + fmtDateTime(d.sentAt) : 'Modifié le ' + fmtDateTime(d.updatedAt);
    return '<article class="draft-card s-' + d.status + (checked ? ' selected' : '') + '" data-action="open-draft" data-id="' + esc(d.id) + '" tabindex="0" aria-label="Brouillon pour ' + esc(d.name || fmtPhone(d.phone)) + '">' +
      '<div class="dc-top">' +
      '<label class="dc-check" data-stop="1"><input type="checkbox" data-action="toggle-select" data-id="' + esc(d.id) + '"' + (checked ? ' checked' : '') + ' aria-label="Sélectionner"></label>' +
      avatar(d.name, d.phone) +
      '<div class="dc-who"><b>' + esc(d.name || showPhone(d) || 'Sans numéro') + '</b><span>' + esc(d.name ? showPhone(d) : (camp ? camp.name : '')) + '</span></div>' +
      badge(d.status) + '</div>' +
      '<div class="bubble"><p>' + esc(d.message || '(message vide)') + '</p></div>' +
      (d.error ? '<p class="dc-error">' + icon('alert') + esc(d.error) + '</p>' : '') +
      '<div class="dc-foot"><span class="muted small">' + date + (camp ? ' · ' + esc(camp.name) : '') + '</span>' +
      '<div class="dc-actions">' +
      '<button class="icon-btn" data-action="open-draft" data-id="' + esc(d.id) + '" aria-label="Ouvrir le brouillon">' + icon('edit') + '</button>' +
      '<button class="icon-btn wa" data-action="send-one" data-id="' + esc(d.id) + '" aria-label="Envoyer sur WhatsApp"' + (d.status === 'echec' ? ' disabled' : '') + '>' + icon('whatsapp') + '</button>' +
      '</div></div></article>';
  }

  function viewCampaigns() {
    const head = pageHead('Campagnes', 'Chaque import crée une campagne.', '<a class="btn btn-primary" href="#/nouvelle">' + icon('plus') + 'Nouvelle campagne</a>');
    if (!S.campaigns.length) return head + emptyView('Aucune campagne', 'Votre première campagne apparaîtra ici après un import.', '<a class="btn btn-primary" href="#/nouvelle">' + icon('upload') + 'Importer un fichier CSV</a>');
    return head + '<div class="camp-grid">' + S.campaigns.slice().sort((a, b) => b.createdAt - a.createdAt).map((c) => {
      const s = stats(campaignDrafts(c.id));
      const r = s.ready ? Math.round((s.envoye / s.ready) * 100) : 0;
      return '<article class="camp-card"><div class="cc-head"><div><h3>' + esc(c.name) + '</h3><p class="muted small">' + fmtDate(c.createdAt) + (c.fileName ? ' · ' + esc(c.fileName) : '') + '</p></div><b class="cc-rate">' + r + ' %</b></div>' +
        '<div class="progress"><span style="width:' + r + '%"></span></div>' +
        '<div class="cc-stats"><span><b>' + fmtNum(s.total) + '</b>' + (s.total > 1 ? 'contacts' : 'contact') + '</span><span class="g"><b>' + fmtNum(s.envoye) + '</b>' + (s.envoye > 1 ? 'envoyés' : 'envoyé') + '</span><span class="bl"><b>' + fmtNum(s.pending) + '</b>en attente</span><span class="co"><b>' + fmtNum(s.echec) + '</b>' + (s.echec > 1 ? 'échecs' : 'échec') + '</span></div>' +
        '<div class="cc-actions"><a class="btn btn-sm btn-primary" href="#/brouillons?c=' + esc(c.id) + '">Voir les brouillons</a>' +
        '<button class="btn btn-sm btn-ghost" data-action="camp-export" data-id="' + esc(c.id) + '">' + icon('download') + 'Exporter</button>' +
        '<button class="btn btn-sm btn-ghost" data-action="camp-rename" data-id="' + esc(c.id) + '">' + icon('edit') + 'Renommer</button>' +
        '<button class="btn btn-sm btn-danger-ghost" data-action="camp-delete" data-id="' + esc(c.id) + '">' + icon('trash') + 'Supprimer</button></div></article>';
    }).join('') + '</div>';
  }

  function viewHistory() {
    const head = pageHead('Historique', 'Tout ce qui s\'est passé sur la plateforme.',
      S.history.length ? '<button class="btn btn-ghost" data-action="clear-history">' + icon('trash') + 'Vider l\'historique</button>' : '');
    if (!S.history.length) return head + emptyView('Historique vide', 'Les imports et les envois apparaîtront ici.', '<a class="btn btn-primary" href="#/nouvelle">Importer un fichier CSV</a>');
    const list = S.history.filter((h) => ui.histType === 'all' || h.type === ui.histType).slice(0, 300);
    const groups = {};
    list.forEach((h) => {
      const k = new Date(h.at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      (groups[k] = groups[k] || []).push(h);
    });
    return head +
      '<div class="chips">' + [['all', 'Tout']].concat(Object.entries(HIST_TYPES)).map(([k, l]) =>
        '<button class="chip' + (ui.histType === k ? ' on' : '') + '" data-action="hist-filter" data-v="' + k + '">' + l + '</button>').join('') + '</div>' +
      (list.length ? Object.entries(groups).map(([day, items]) => '<section class="panel tl"><h2 class="tl-day">' + esc(day) + '</h2><ul class="feed">' + items.map(feedItem).join('') + '</ul></section>').join('')
        : '<div class="empty small"><p>Aucune entrée de ce type.</p></div>');
  }

  function viewSettings() {
    const s = S.settings;
    const pinOk = !!(window.crypto && crypto.subtle);
    return pageHead('Paramètres', 'Gérez votre compte, réglez l\'envoi et protégez l\'accès.') +
      '<div class="settings">' +
      accountPanel() +

      '<section class="panel"><h2>Envoi</h2>' +
      '<label class="switch"><input id="set-auto" type="checkbox"' + (s.autoConfirm ? ' checked' : '') + '><span class="sw"></span><span>Considérer un message comme envoyé dès son ouverture dans WhatsApp</span></label>' +
      '<p class="hint">Désactivé, le message reste « Ouvert dans WhatsApp » jusqu\'à ce que vous le marquiez envoyé.</p>' +
      '<div class="field"><label for="set-cc">Indicatif pays par défaut</label><div class="inline"><span class="prefix">+</span><input id="set-cc" type="text" inputmode="numeric" maxlength="4" value="' + esc(s.defaultCountry) + '"></div>' +
      '<p class="hint">Ajouté aux numéros importés sans indicatif. 229 = Bénin.</p></div>' +
      '<button class="btn btn-primary" data-action="save-settings">' + icon('check') + 'Enregistrer</button></section>' +

      '<section class="panel"><h2>Envoi WhatsApp</h2>' +
      '<div class="status-line"><span class="pulse"></span><div><b>Envoi un par un — prêt</b><p class="muted small">Chaque message s\'ouvre pré-rempli dans WhatsApp : vous appuyez sur « Envoyer ». C\'est gratuit : aucun compte Meta ni abonnement n\'est nécessaire.</p></div></div>' +
      '<button class="btn btn-wa" data-action="test-send">' + icon('whatsapp') + 'Envoyer un message test</button></section>' +

      '<section class="panel"><h2>Sécurité</h2>' +
      (pinOk ? (s.pinHash
        ? '<p>Un code PIN protège l\'accès sur cet appareil.</p><div class="row-actions left"><button class="btn btn-ghost" data-action="pin-set">Changer le code</button><button class="btn btn-danger-ghost" data-action="pin-remove">Retirer le code</button><button class="btn btn-dark" data-action="lock">' + icon('lock') + 'Verrouiller maintenant</button></div>'
        : '<p>Ajoutez un code PIN pour protéger l\'accès sur cet appareil.</p><button class="btn btn-dark" data-action="pin-set">' + icon('lock') + 'Définir un code PIN</button>')
        : '<p class="muted">Le verrouillage par code demande une connexion sécurisée (https).</p>') +
      '<p class="hint">Protège l\'accès sur cet appareil. Vos données sont enregistrées dans votre compte et accessibles sur vos autres appareils.</p></section>' +

      '<section class="panel"><h2>Données</h2>' +
      '<p class="muted">' + plural(S.campaigns.length, 'campagne', 'campagnes') + ' · ' + plural(S.drafts.length, 'brouillon', 'brouillons') + '. Elles sont enregistrées dans votre compte ; une sauvegarde reste utile.</p>' +
      '<div class="row-actions left"><button class="btn btn-ghost" data-action="backup">' + icon('download') + 'Exporter une sauvegarde</button>' +
      '<button class="btn btn-ghost" data-action="restore">' + icon('upload') + 'Restaurer une sauvegarde</button>' +
      '<button class="btn btn-danger-ghost" data-action="wipe">' + icon('trash') + 'Tout effacer</button></div></section>' +
      '</div>';
  }

  function accountPanel() {
    const user = session ? session.username : '';
    return '<section class="panel"><h2>Compte</h2>' +
      '<p>Connecté en tant que <b>' + esc(user) + '</b>.</p>' +
      syncStatusLine() +
      '<div class="row-actions left">' +
      '<button class="btn btn-primary" data-action="sync-now">' + icon('sync') + 'Synchroniser maintenant</button>' +
      '<button class="btn btn-danger-ghost" data-action="logout">Se déconnecter</button>' +
      '</div></section>';
  }

  /* ---------- Import ---------- */
  function bindDropzone() {
    const dz = $('#dropzone'), input = $('#file-csv');
    if (!dz) return;
    input.addEventListener('change', () => { if (input.files[0]) readFile(input.files[0]); input.value = ''; });
    ['dragenter', 'dragover'].forEach((e) => dz.addEventListener(e, (ev) => { ev.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((e) => dz.addEventListener(e, (ev) => { ev.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', (ev) => { const f = ev.dataTransfer.files[0]; if (f) readFile(f); });
    dz.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); input.click(); } });
  }

  function readFile(file) {
    if (file.size > 5 * 1024 * 1024) { toast('Fichier trop lourd (5 Mo maximum).', 'error'); return; }
    const fr = new FileReader();
    fr.onload = () => runAnalysis(String(fr.result), file.name);
    fr.onerror = () => toast('Impossible de lire ce fichier.', 'error');
    fr.readAsText(file, 'UTF-8');
  }

  function runAnalysis(text, fileName) {
    const res = analyzeCSV(text, fileName);
    if (res.error) { toast(res.error, 'error'); return; }
    ui.pending = res;
    refresh();
    window.scrollTo(0, 0);
  }

  function createDrafts() {
    const p = ui.pending;
    if (!p) return;
    const name = ($('#camp-name').value || '').trim() || 'Campagne du ' + fmtDate(Date.now());
    const now = Date.now();
    const camp = { id: uid(), name, createdAt: now, updatedAt: now, fileName: p.fileName || '' };
    S.campaigns.push(camp);
    const mk = (d, status, error) => ({ id: uid(), campaignId: camp.id, phone: d.phone, phoneRaw: d.phoneRaw, name: d.name, message: d.message, status, error: error || null, updatedAt: now, sentAt: null });
    p.ready.forEach((d) => S.drafts.push(mk(d, 'en_attente')));
    p.invalid.forEach((d) => S.drafts.push(mk(d, 'echec', d.error)));
    log('import', 'Campagne « ' + name + ' » : ' + plural(p.ready.length, 'brouillon créé', 'brouillons créés') + (p.invalid.length ? ', ' + plural(p.invalid.length, 'ligne en erreur', 'lignes en erreur') : '') + (p.dups ? ', ' + plural(p.dups, 'doublon écarté', 'doublons écartés') : '') + '.');
    save();
    ui.pending = null;
    toast(plural(p.ready.length, 'brouillon créé', 'brouillons créés') + '.', 'success');
    location.hash = '#/brouillons?c=' + camp.id;
  }

  /* ---------- Envoi individuel ---------- */
  function markOpened(d) {
    const prev = { status: d.status, sentAt: d.sentAt };
    d.status = S.settings.autoConfirm ? 'envoye' : 'ouvert';
    d.sentAt = Date.now();
    d.updatedAt = Date.now();
    return prev;
  }

  function sendOne(id) {
    const d = getDraft(id);
    if (!d) return;
    const p = normPhone(d.phone, S.settings.defaultCountry);
    if (!p.valid) { toast('Numéro invalide : corrigez-le avant d\'envoyer.', 'error'); openDraft(id); return; }
    if (!d.message.trim()) { toast('Le message est vide.', 'error'); return; }
    const w = window.open(waUrl(p.digits, d.message), WIN_NAME);
    if (!w) { toast('Le navigateur a bloqué l\'ouverture de WhatsApp. Autorisez les fenêtres pop-up pour ce site.', 'error'); return; }
    const prev = markOpened(d);
    log('envoi', 'Message ' + (d.status === 'envoye' ? 'envoyé' : 'ouvert dans WhatsApp') + ' : ' + (d.name ? d.name + ' (' + fmtPhone(d.phone) + ')' : fmtPhone(d.phone)) + '.');
    save();
    refreshKeepModal();
    // L'annulation retrouve le brouillon par son id : une synchronisation a pu remplacer l'objet entre-temps.
    toast(d.status === 'envoye' ? 'Marqué comme envoyé.' : 'Ouvert dans WhatsApp.', 'success', {
      label: 'Annuler', fn: () => {
        const x = getDraft(id);
        if (!x) return;
        x.status = prev.status; x.sentAt = prev.sentAt; x.updatedAt = Date.now();
        save(); refreshKeepModal();
      }
    });
  }

  function refreshKeepModal() {
    refresh();
    if (ui.modalDraft && $('.modal-draft')) openDraft(ui.modalDraft, true);
  }

  /* ---------- Modale brouillon ---------- */
  function openDraft(id, keepList) {
    const d = getDraft(id);
    if (!d) return;
    if (!keepList || !ui.modalList.includes(id)) ui.modalList = filteredDrafts().map((x) => x.id);
    if (!ui.modalList.includes(id)) ui.modalList = [id];
    ui.modalDraft = id;
    const i = ui.modalList.indexOf(id);
    const camp = getCampaign(d.campaignId);
    const p = normPhone(d.phone || d.phoneRaw, S.settings.defaultCountry);
    openModal(
      '<div class="modal-head"><div class="mh-who">' + avatar(d.name, d.phone) + '<div><h2 id="modal-title">' + esc(d.name || showPhone(d) || 'Brouillon') + '</h2><p class="muted small">' + esc(camp ? camp.name : '') + ' · ' + (i + 1) + ' / ' + ui.modalList.length + '</p></div></div>' +
      '<div class="mh-nav"><button class="icon-btn" data-action="draft-prev" aria-label="Brouillon précédent"' + (i <= 0 ? ' disabled' : '') + '>' + icon('left') + '</button>' +
      '<button class="icon-btn" data-action="draft-next" aria-label="Brouillon suivant"' + (i >= ui.modalList.length - 1 ? ' disabled' : '') + '>' + icon('right') + '</button>' +
      '<button class="icon-btn" data-action="close-modal" aria-label="Fermer">' + icon('close') + '</button></div></div>' +
      '<div class="modal-body draft-body">' +
      '<div class="draft-form">' +
      '<div class="field"><label for="d-phone">Numéro WhatsApp</label><input id="d-phone" type="tel" value="' + esc(p.valid ? fmtPhone(p.digits) : (d.phoneRaw || d.phone)) + '"><p class="hint" id="d-phone-hint"></p></div>' +
      '<div class="field"><label for="d-name">Nom <span class="muted">(facultatif)</span></label><input id="d-name" type="text" maxlength="80" value="' + esc(d.name) + '"></div>' +
      '<div class="field"><label for="d-msg">Message</label><textarea id="d-msg" rows="8">' + esc(d.message) + '</textarea><p class="hint right" id="d-count"></p></div>' +
      '<div class="field"><label>Statut</label><div class="status-pick">' + badge(d.status) +
      '<select id="d-status" aria-label="Changer le statut">' + Object.keys(STATUS).map((k) => '<option value="' + k + '"' + (k === d.status ? ' selected' : '') + '>' + STATUS[k] + '</option>').join('') + '</select></div>' +
      (d.sentAt ? '<p class="hint">Envoyé le ' + fmtDateTime(d.sentAt) + '</p>' : '') + '</div>' +
      '</div>' +
      '<div class="wa-preview" aria-label="Aperçu WhatsApp"><div class="wa-bar">' + avatar(d.name, d.phone) + '<span id="pv-name">' + esc(d.name || fmtPhone(d.phone)) + '</span></div>' +
      '<div class="wa-wall"><div class="wa-bubble"><p id="pv-msg"></p><span class="wa-time">' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + ' ✓✓</span></div></div></div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-danger-ghost" data-action="draft-delete">' + icon('trash') + 'Supprimer</button>' +
      '<div class="mf-right"><button class="btn btn-ghost" data-action="draft-save">Enregistrer</button>' +
      '<button class="btn btn-wa" data-action="draft-send">' + icon('whatsapp') + 'Envoyer sur WhatsApp</button></div></div>',
      'modal-draft');
    const upd = () => {
      const msg = $('#d-msg').value;
      $('#pv-msg').textContent = msg || ' ';
      $('#d-count').textContent = fmtNum(msg.length) + ' caractères';
      const pp = normPhone($('#d-phone').value, S.settings.defaultCountry);
      const hint = $('#d-phone-hint');
      hint.textContent = pp.valid ? '✓ ' + fmtPhone(pp.digits) : 'Numéro invalide : ajoutez l\'indicatif, par exemple +229 01 97 00 00 00';
      hint.className = 'hint ' + (pp.valid ? 'ok' : 'bad');
      $('#pv-name').textContent = $('#d-name').value.trim() || (pp.valid ? fmtPhone(pp.digits) : '');
    };
    ['#d-msg', '#d-phone', '#d-name'].forEach((s) => $(s).addEventListener('input', upd));
    upd();
  }

  function saveDraftFromModal(silent) {
    const d = getDraft(ui.modalDraft);
    if (!d) return null;
    const p = normPhone($('#d-phone').value, S.settings.defaultCountry);
    const msg = $('#d-msg').value;
    const name = $('#d-name').value.trim();
    const status = $('#d-status').value;
    const changed = p.digits !== d.phone || msg !== d.message || name !== d.name || status !== d.status;
    const snap = () => JSON.stringify([d.phone, d.message, d.name, d.status, d.sentAt, d.error, p.valid ? '' : d.phoneRaw]);
    const before = snap();
    d.phoneRaw = $('#d-phone').value.trim();
    d.phone = p.digits;
    d.message = msg;
    d.name = name;
    if (status !== d.status) {
      d.status = status;
      d.sentAt = status === 'envoye' ? (d.sentAt || Date.now()) : (status === 'ouvert' ? d.sentAt : null);
    }
    if (d.status === 'echec' && p.valid && msg.trim() && changed) { d.status = 'en_attente'; }
    d.error = !p.valid ? 'Numéro invalide' : (!msg.trim() ? 'Message vide' : null);
    if (d.error && d.status === 'en_attente') d.status = 'echec';
    // La date de modification ne change que si le brouillon a vraiment changé (évite d'écraser
    // une modification faite sur un autre appareil en parcourant simplement les brouillons).
    if (snap() !== before) {
      d.updatedAt = Date.now();
      if (changed) log('modif', 'Brouillon modifié : ' + (d.name || fmtPhone(d.phone)) + '.');
      save();
    }
    if (!silent) toast('Brouillon enregistré.', 'success');
    return d;
  }

  /* ---------- Modales et notifications ---------- */
  let lastFocus = null;
  function openModal(html, cls) {
    const root = $('#modal-root');
    if (!root.firstChild) lastFocus = document.activeElement;
    root.innerHTML = '<div class="overlay" data-action="overlay"><div class="modal ' + (cls || '') + '" role="dialog" aria-modal="true" aria-labelledby="modal-title">' + html + '</div></div>';
    document.body.classList.add('no-scroll');
    const f = $('.modal input, .modal textarea, .modal .btn-wa, .modal .btn-primary', root);
    if (f && window.matchMedia('(pointer:fine)').matches) f.focus();
  }
  function closeModal() {
    $('#modal-root').innerHTML = '';
    document.body.classList.remove('no-scroll');
    ui.modalDraft = null;
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
  }

  function dialog({ title, text = '', input = null, okLabel = 'Confirmer', danger = false }) {
    return new Promise((resolve) => {
      openModal('<div class="modal-head"><h2 id="modal-title">' + title + '</h2><button class="icon-btn" data-action="dlg-cancel" aria-label="Fermer">' + icon('close') + '</button></div>' +
        '<form class="modal-body" id="dlg-form">' + (text ? '<p>' + text + '</p>' : '') +
        (input ? '<div class="field"><label for="dlg-input">' + esc(input.label || '') + '</label><input id="dlg-input" type="' + (input.type || 'text') + '" ' + (input.attrs || '') + ' value="' + esc(input.value || '') + '" placeholder="' + esc(input.placeholder || '') + '" autocomplete="off"></div><p class="hint bad" id="dlg-err"></p>' : '') +
        '</form><div class="modal-foot"><span></span><div class="mf-right"><button class="btn btn-ghost" data-action="dlg-cancel">Annuler</button>' +
        '<button class="btn ' + (danger ? 'btn-danger' : 'btn-primary') + '" data-action="dlg-ok">' + okLabel + '</button></div></div>', 'modal-small');
      const inp = $('#dlg-input');
      if (inp) { inp.focus(); inp.select && inp.select(); }
      dialog.resolve = (v) => { dialog.resolve = null; closeModal(); resolve(v); };
      $('#dlg-form').addEventListener('submit', (e) => { e.preventDefault(); dialog.resolve(inp ? inp.value : true); });
    });
  }
  const confirmBox = (title, text, okLabel, danger) => dialog({ title, text, okLabel, danger });

  function toast(text, type = 'info', action) {
    const root = $('#toast-root');
    const el = document.createElement('div');
    el.className = 'toast t-' + type;
    el.innerHTML = '<span>' + esc(text) + '</span>' + (action ? '<button class="toast-btn">' + icon('undo') + esc(action.label) + '</button>' : '');
    if (action) $('.toast-btn', el).addEventListener('click', () => { action.fn(); el.remove(); });
    root.appendChild(el);
    while (root.children.length > 3) root.firstChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, action ? 7000 : 4000);
  }

  function moreMenu() {
    openModal('<div class="modal-head"><h2 id="modal-title">Plus</h2><button class="icon-btn" data-action="close-modal" aria-label="Fermer">' + icon('close') + '</button></div>' +
      '<div class="modal-body sheet">' +
      '<a class="sheet-link" href="#/historique" data-action="close-modal">' + icon('history') + 'Historique</a>' +
      '<a class="sheet-link" href="#/parametres" data-action="close-modal">' + icon('settings') + 'Paramètres</a>' +
      (S.settings.pinHash ? '<button class="sheet-link" data-action="lock">' + icon('lock') + 'Verrouiller</button>' : '') +
      '</div>', 'modal-sheet');
  }

  /* ---------- Code PIN ---------- */
  let pinUnlocked = false;
  async function sha256(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('web4all:' + text));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  function showLock() {
    pinUnlocked = false;
    closeModal();
    let el = $('#lock');
    if (!el) { el = document.createElement('div'); el.id = 'lock'; document.body.appendChild(el); }
    el.innerHTML = '<form class="lock-box" id="lock-form"><div class="brand">' + LOGO + '</div><span class="lock-ic">' + icon('lock') + '</span>' +
      '<h1>Accès protégé</h1><p class="muted">Entrez votre code PIN pour ouvrir la plateforme.</p>' +
      '<input id="lock-pin" type="password" inputmode="numeric" maxlength="8" autocomplete="current-password" aria-label="Code PIN">' +
      '<p class="hint bad" id="lock-err"></p><button class="btn btn-primary btn-block" type="submit">Déverrouiller</button></form>';
    document.body.classList.add('locked');
    $('#lock-pin').focus();
    $('#lock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = $('#lock-pin').value;
      if (await sha256(v) === S.settings.pinHash) {
        pinUnlocked = true;
        el.remove();
        document.body.classList.remove('locked');
      } else {
        $('#lock-err').textContent = 'Code incorrect.';
        $('#lock-pin').value = '';
        el.querySelector('.lock-box').classList.remove('shake');
        void el.offsetWidth;
        el.querySelector('.lock-box').classList.add('shake');
      }
    });
  }

  async function pinSet() {
    const v = await dialog({ title: S.settings.pinHash ? 'Changer le code PIN' : 'Définir un code PIN', text: 'De 4 à 8 chiffres. Notez-le : sans lui, il faudra vider les données du navigateur.', input: { label: 'Nouveau code', type: 'password', attrs: 'inputmode="numeric" maxlength="8"' }, okLabel: 'Continuer' });
    if (v == null) return;
    if (!/^\d{4,8}$/.test(v)) { toast('Le code doit contenir 4 à 8 chiffres.', 'error'); return; }
    const v2 = await dialog({ title: 'Confirmer le code PIN', input: { label: 'Saisissez-le à nouveau', type: 'password', attrs: 'inputmode="numeric" maxlength="8"' }, okLabel: 'Enregistrer' });
    if (v2 == null) return;
    if (v2 !== v) { toast('Les deux codes ne correspondent pas.', 'error'); return; }
    S.settings.pinHash = await sha256(v);
    log('systeme', 'Code PIN défini.');
    save(); refresh();
    toast('Code PIN enregistré.', 'success');
  }

  async function pinRemove() {
    const v = await dialog({ title: 'Retirer le code PIN', input: { label: 'Code actuel', type: 'password', attrs: 'inputmode="numeric" maxlength="8"' }, okLabel: 'Retirer', danger: true });
    if (v == null) return;
    if (await sha256(v) !== S.settings.pinHash) { toast('Code incorrect.', 'error'); return; }
    S.settings.pinHash = null;
    log('systeme', 'Code PIN retiré.');
    save(); refresh();
    toast('Code PIN retiré.', 'success');
  }

  /* ---------- Compte et synchronisation ----------
     Session et propriétaire propres à cet appareil, jamais inclus dans S ni dans les sauvegardes. */
  const SESSION_KEY = 'web4all.session';
  const OWNER_KEY = 'web4all.owner';
  const SYNC_EVERY = 60000;
  const USER_RE = /^[a-z0-9._-]{3,30}$/;
  const AUTH_ERRORS = {
    identifiants: 'Nom d\'utilisateur ou mot de passe incorrect.',
    utilisateur_existe: 'Ce nom d\'utilisateur est déjà pris.',
    utilisateur_invalide: 'Nom d\'utilisateur : 3 à 30 caractères, lettres, chiffres, point, tiret ou tiret bas.',
    mot_de_passe_court: 'Le mot de passe doit contenir au moins 6 caractères.',
    confirmation: 'Les deux mots de passe ne correspondent pas.',
    trop_essais: 'Trop d\'essais. Réessayez dans 15 minutes.',
    inscriptions_fermees: 'La création de comptes est fermée.',
    network: 'Connexion impossible. Vérifiez votre accès à internet.',
    no_api: 'Le service de connexion n\'est pas encore configuré.'
  };

  let session = loadSession();
  const sync = { state: 'idle', busy: false, action: null, again: null, timer: null, lastSync: 0, lastError: '', promise: null };

  function loadSession() {
    try {
      const raw = JSON.parse(localStorage.getItem(SESSION_KEY));
      if (isObj(raw) && typeof raw.token === 'string' && raw.token && typeof raw.username === 'string' && raw.username) {
        return { token: raw.token, username: raw.username };
      }
    } catch (e) { /* session illisible */ }
    return null;
  }
  function saveSession(sess) {
    try {
      if (sess) localStorage.setItem(SESSION_KEY, JSON.stringify({ token: sess.token, username: sess.username }));
      else localStorage.removeItem(SESSION_KEY);
    } catch (e) { /* stockage plein : la session reste en mémoire */ }
  }
  function loadOwner() {
    try { return localStorage.getItem(OWNER_KEY) || ''; } catch (e) { return ''; }
  }
  function saveOwner(username) {
    try {
      if (username) localStorage.setItem(OWNER_KEY, username);
      else localStorage.removeItem(OWNER_KEY);
    } catch (e) { /* stockage plein */ }
  }
  const syncOn = () => !!(session && session.token && session.username);
  // Seules ces données sont partagées : les réglages (code PIN, etc.) restent propres à chaque appareil.
  const sharedState = () => ({ campaigns: S.campaigns, drafts: S.drafts, history: S.history, deleted: S.deleted });
  // Empreinte du contenu (identifiants et dates de modification), indépendante de l'ordre.
  const syncSig = (st) => {
    const ids = (l, f) => (Array.isArray(l) ? l : []).filter((x) => x && x.id != null).map(f).sort();
    const ver = (x) => x.id + ':' + (x.updatedAt || x.createdAt || 0);
    return JSON.stringify([ids(st.campaigns, ver), ids(st.drafts, ver), ids(st.history, (h) => String(h.id))]);
  };
  const fmtClock = (t) => {
    const d = new Date(t);
    const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? hm : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  };
  const syncWhen = (t) => {
    const d = new Date(t);
    const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? 'à ' + hm : 'le ' + d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' à ' + hm;
  };

  // Petit indicateur de la barre du haut (et du menu latéral sur ordinateur).
  function syncIndicator() {
    if (!syncOn()) return '';
    const last = sync.lastSync;
    const labels = { busy: 'Synchronisation…', offline: 'Hors ligne', error: 'Erreur de synchronisation' };
    const st = labels[sync.state] ? sync.state : (last ? 'ok' : 'busy');
    const text = labels[st] || 'Synchronisé · ' + fmtClock(last);
    return '<span class="sync-ind sync-' + st + '" data-sync-ind title="' + esc(text) + '"><i class="sync-dot"></i><span>' + esc(text) + '</span></span>';
  }

  function syncStatusLine() {
    let cls = '';
    let title = sync.lastSync ? 'Synchronisé · dernière synchronisation ' + syncWhen(sync.lastSync) : 'Synchronisé';
    let sub = 'Vos modifications sont enregistrées automatiquement dans votre compte.';
    if (sync.state === 'busy') sub = 'Synchronisation en cours…';
    if (sync.state === 'offline') { cls = 'off'; sub = 'Hors ligne : vos modifications seront envoyées au retour de la connexion.'; }
    if (sync.state === 'error') { cls = 'bad'; sub = 'Erreur de synchronisation' + (sync.lastError ? ' : ' + sync.lastError : '') + '. Nouvel essai automatique.'; }
    return '<div class="status-line' + (cls ? ' ' + cls : '') + '" id="sync-status"><span class="pulse"></span><div><b>' + esc(title) + '</b><p class="muted small">' + esc(sub) + '</p></div></div>';
  }

  function setSyncState(st) {
    sync.state = st;
    $$('[data-sync-ind]').forEach((el) => { el.outerHTML = syncIndicator(); });
    const line = $('#sync-status');
    if (line) line.outerHTML = syncStatusLine();
  }

  // Requête vers le script. text/plain évite la requête préalable CORS ; fetch suit la redirection d'Apps Script.
  async function apiRequest(payload) {
    if (!API_URL) return { ok: false, error: 'no_api' };
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 25000) : null;
    let res;
    try {
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: ctrl ? ctrl.signal : undefined,
        redirect: 'follow'
      });
    } catch (e) {
      clearTimeout(timer);
      return { ok: false, error: 'network' };
    }
    try {
      const j = await res.json();
      if (j && j.ok) return j;
      if (j && j.error) return { ok: false, error: String(j.error) };
      return { ok: false, error: 'server', message: 'réponse inattendue' };
    } catch (e) {
      return e && e.name === 'AbortError' ? { ok: false, error: 'network' } : { ok: false, error: 'server', message: 'réponse inattendue' };
    } finally {
      clearTimeout(timer);
    }
  }

  // Fusionne l'état du serveur avec l'état local ACTUEL (une modification faite pendant la requête est gardée).
  // Renvoie true si l'appareil a des données que le serveur n'a pas encore.
  function applyRemote(remote, skipRefresh) {
    const local = sharedState();
    const merged = mergeStates(local, remote);
    const sig = syncSig(merged);
    if (sig !== syncSig(local)) {
      S = { campaigns: merged.campaigns, drafts: merged.drafts, history: merged.history, deleted: merged.deleted, settings: S.settings };
      save(true);
      if (!skipRefresh) refreshAfterSync();
    }
    return sig !== syncSig(remote);
  }

  // Rafraîchit l'affichage sans fermer la modale ni effacer une saisie en cours.
  function refreshAfterSync() {
    ui.selected.forEach((id) => { if (!getDraft(id)) ui.selected.delete(id); });
    const r = route().id;
    const a = document.activeElement;
    const typing = !!a && $('#app').contains(a) && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|file)$/.test(a.type)));
    if (r === 'nouvelle' || (r === 'parametres' && typing)) { renderChrome(r); return; }
    if ($('#modal-root').firstChild) { const y = window.scrollY; render(); window.scrollTo(0, y); return; }
    refresh();
  }

  // Envoi différé de 2 s après chaque enregistrement.
  function schedulePush() {
    if (!syncOn() || !API_URL) return;
    clearTimeout(sync.timer);
    sync.timer = setTimeout(() => syncRun('push'), 2000);
  }

  // Une seule requête à la fois ; ce qui arrive pendant une requête est rejoué ensuite.
  async function syncRun(action) {
    if (!syncOn() || !API_URL) return 'off';
    if (sync.busy) { if (action === 'push' || !sync.again) sync.again = action; return 'busy'; }
    if (action === 'push') clearTimeout(sync.timer);
    if (navigator.onLine === false) { setSyncState('offline'); return 'offline'; }
    const token = session.token;
    sync.busy = true;
    sync.action = action;
    sync.again = null;
    setSyncState('busy');
    const req = apiRequest({ action, token, state: action === 'push' ? sharedState() : undefined });
    sync.promise = req;
    const res = await req;
    sync.busy = false;
    sync.action = null;
    sync.promise = null;
    if (!syncOn() || session.token !== token) { setSyncState('idle'); return 'off'; } // déconnecté entre-temps
    let result;
    if (res.ok && isObj(res.state)) {
      const needPush = applyRemote(res.state);
      sync.lastSync = Date.now();
      sync.lastError = '';
      result = 'ok';
      if (action === 'pull' && needPush && !sync.again) sync.again = 'push';
    } else if (res.error === 'session') {
      handleSessionExpired();
      return 'session';
    } else {
      sync.lastError = res.message || (res.error !== 'network' ? res.error : '');
      result = res.error === 'network' ? 'offline' : 'error';
    }
    setSyncState(result);
    if (sync.again && syncOn()) { const next = sync.again; sync.again = null; syncRun(next); }
    return result;
  }

  function handleSessionExpired() {
    clearTimeout(sync.timer);
    sync.again = null;
    session = null;
    saveSession(null);
    sync.lastSync = 0;
    sync.state = 'idle';
    // Les données locales et web4all.owner restent intactes.
    closeModal();
    const lock = $('#lock');
    if (lock) { lock.remove(); document.body.classList.remove('locked'); }
    showAuth('login', 'Votre session a expiré. Reconnectez-vous.');
  }

  function pwField(id, label, autocomplete) {
    return '<div class="field"><label for="' + id + '">' + label + '</label>' +
      '<div class="pw-wrap"><input id="' + id + '" type="password" autocomplete="' + autocomplete + '">' +
      '<button class="pw-eye" type="button" data-pw-toggle="' + id + '" aria-label="Afficher le mot de passe">' + icon('eye') + '</button>' +
      '</div></div>';
  }

  function closeAuth() {
    const el = $('#auth');
    if (el) el.remove();
    document.body.classList.remove('auth-open');
  }

  function showAuth(mode = 'login', initialError = '', prefillUser = '') {
    const signup = mode === 'signup';
    let el = $('#auth');
    if (!el) { el = document.createElement('div'); el.id = 'auth'; document.body.appendChild(el); }
    el.innerHTML =
      '<div class="auth-box"><div class="brand">' + LOGO + '</div>' +
      '<h1>' + (signup ? 'Créer un compte' : 'Connexion') + '</h1>' +
      '<form id="auth-form" novalidate>' +
      '<div class="field"><label for="auth-user">Nom d\'utilisateur</label>' +
      '<input id="auth-user" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" value="' + esc(prefillUser) + '"></div>' +
      pwField('auth-pass', 'Mot de passe', signup ? 'new-password' : 'current-password') +
      (signup ? pwField('auth-pass2', 'Confirmer le mot de passe', 'new-password') : '') +
      '<button class="btn btn-primary btn-block" id="auth-submit" type="submit">' + (signup ? 'Créer mon compte' : 'Se connecter') + '</button>' +
      '<p class="hint bad auth-err" id="auth-err" role="alert">' + esc(initialError) + '</p>' +
      '</form>' +
      '<div class="auth-switch"><button class="btn btn-link" id="auth-switch" type="button">' +
      (signup ? 'J\'ai déjà un compte' : 'Créer un compte') + '</button></div>' +
      '<p class="muted small auth-foot">Vos données sont enregistrées dans votre compte et accessibles sur tous vos appareils.</p>' +
      '</div>';
    document.body.classList.add('auth-open');

    const userInput = $('#auth-user', el);
    const errEl = $('#auth-err', el);
    const btn = $('#auth-submit', el);
    const sw = $('#auth-switch', el);
    userInput.focus();

    $$('[data-pw-toggle]', el).forEach((toggle) => {
      toggle.addEventListener('click', () => {
        const inp = $('#' + toggle.dataset.pwToggle, el);
        if (!inp) return;
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        toggle.innerHTML = icon(show ? 'eyeOff' : 'eye');
        toggle.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
      });
    });

    sw.addEventListener('click', () => {
      showAuth(signup ? 'login' : 'signup', '', userInput.value.trim());
    });

    const showErr = (msg) => {
      errEl.textContent = msg;
      const box = $('.auth-box', el);
      box.classList.remove('shake');
      void box.offsetWidth;
      box.classList.add('shake');
    };

    let busy = false;
    $('#auth-form', el).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (busy) return;
      errEl.textContent = '';
      if (!API_URL) { showErr(AUTH_ERRORS.no_api); return; }
      const username = (userInput.value || '').trim().toLowerCase();
      const password = $('#auth-pass', el).value || '';
      if (signup) {
        if (!USER_RE.test(username)) { showErr(AUTH_ERRORS.utilisateur_invalide); return; }
        if (password.length < 6) { showErr(AUTH_ERRORS.mot_de_passe_court); return; }
        if (password !== ($('#auth-pass2', el).value || '')) { showErr(AUTH_ERRORS.confirmation); return; }
      } else {
        if (!username || !password) { showErr(AUTH_ERRORS.identifiants); return; }
      }
      busy = true;
      btn.disabled = true;
      btn.textContent = 'Connexion…';
      sw.disabled = true;
      const res = await apiRequest({ action: signup ? 'signup' : 'login', username, password });
      if (!res.ok) {
        busy = false;
        btn.disabled = false;
        btn.textContent = signup ? 'Créer mon compte' : 'Se connecter';
        sw.disabled = false;
        showErr(AUTH_ERRORS[res.error] || 'Connexion impossible' + (res.message ? ' : ' + res.message : '.'));
        return;
      }
      await completeAuth({ token: res.token, username: res.username });
    });
  }

  async function completeAuth(sess) {
    session = { token: sess.token, username: sess.username };
    saveSession(session);
    const prevOwner = loadOwner();
    const sameOrNew = !prevOwner || prevOwner === session.username;
    const pullRes = await apiRequest({ action: 'pull', token: session.token });
    let needPush = false;
    if (sameOrNew) {
      if (pullRes.ok && isObj(pullRes.state)) {
        needPush = applyRemote(pullRes.state, true);
        sync.lastSync = Date.now();
        sync.state = 'ok';
        sync.lastError = '';
      } else {
        sync.state = pullRes.error === 'network' ? 'offline' : 'error';
        sync.lastError = pullRes.message || '';
      }
    } else {
      // Autre utilisateur : on remplace totalement les données locales (ne jamais mélanger deux comptes).
      const settings = S.settings;
      if (pullRes.ok && isObj(pullRes.state)) {
        const r = pullRes.state;
        S = {
          campaigns: Array.isArray(r.campaigns) ? r.campaigns : [],
          drafts: Array.isArray(r.drafts) ? r.drafts : [],
          history: Array.isArray(r.history) ? r.history : [],
          deleted: isObj(r.deleted) ? r.deleted : {},
          settings
        };
        sync.lastSync = Date.now();
        sync.state = 'ok';
        sync.lastError = '';
      } else {
        S = emptyState();
        S.settings = settings;
        sync.lastSync = 0;
        sync.state = pullRes.error === 'network' ? 'offline' : 'error';
        sync.lastError = pullRes.message || '';
      }
      save(true);
      ui.selected.clear();
      ui.campaign = 'all';
      ui.pending = null;
    }
    saveOwner(session.username);
    closeAuth();
    render();
    if (!pinUnlocked && S.settings.pinHash && window.crypto && crypto.subtle) showLock();
    if (sameOrNew && needPush) syncRun('push');
    else if (!pullRes.ok) syncRun('pull');
  }

  async function syncNow() {
    const r = await syncRun('push');
    if (r === 'ok') toast('Synchronisation terminée.', 'success');
    else if (r === 'busy') toast('Synchronisation déjà en cours.', 'info');
    else if (r === 'offline') toast('Hors ligne : impossible de synchroniser votre compte.', 'error');
    else if (r === 'error') toast('Erreur de synchronisation' + (sync.lastError ? ' : ' + sync.lastError : '') + '.', 'error');
    else if (r === 'off' && !API_URL) toast('Le service de connexion n\'est pas encore configuré.', 'error');
  }

  async function logout() {
    if (!await confirmBox('Se déconnecter ?', 'Vos données restent enregistrées dans votre compte.', 'Se déconnecter')) return;
    const token = session ? session.token : '';
    clearTimeout(sync.timer);
    sync.again = null;
    if (navigator.onLine !== false && sync.busy && sync.action === 'push' && sync.promise) {
      try { await Promise.race([sync.promise, new Promise((r) => setTimeout(r, 5000))]); } catch (e) { /* on continue */ }
    }
    if (token && API_URL && navigator.onLine !== false) {
      apiRequest({ action: 'logout', token }).catch(() => {});
    }
    session = null;
    saveSession(null);
    saveOwner('');
    sync.lastSync = 0;
    sync.lastError = '';
    sync.state = 'idle';
    const settings = S.settings;
    S = emptyState();
    S.settings = settings;
    save(true);
    ui.selected.clear();
    ui.campaign = 'all';
    ui.pending = null;
    closeModal();
    render();
    showAuth('login');
  }

  /* ---------- Actions ---------- */
  const actions = {
    'sample': () => download('exemple-web4all.csv', SAMPLE_CSV, 'text/csv;charset=utf-8'),
    'analyze-paste': () => { const t = $('#paste-csv').value; if (!t.trim()) { toast('Collez d\'abord le contenu CSV.', 'error'); return; } runAnalysis(t, 'Texte collé'); },
    'cancel-import': () => { ui.pending = null; refresh(); },
    'create-drafts': createDrafts,
    'filter-status': (el) => { ui.status = el.dataset.v; ui.limit = 60; refresh(); },
    'reset-filters': () => { ui.status = 'all'; ui.q = ''; ui.campaign = 'all'; refresh(); },
    'more': () => { ui.limit += 60; refresh(); },
    'toggle-select': (el) => { const id = el.dataset.id; el.checked ? ui.selected.add(id) : ui.selected.delete(id); refresh(); },
    'select-all': (el) => { if (el.checked) filteredDrafts().forEach((d) => ui.selected.add(d.id)); else ui.selected.clear(); refresh(); },
    'sel-clear': () => { ui.selected.clear(); refresh(); },
    'sel-status': (el) => {
      const v = el.dataset.v; let n = 0;
      ui.selected.forEach((id) => { const d = getDraft(id); if (d && !(v !== 'ignore' && d.status === 'echec' && d.error)) { d.status = v; d.sentAt = v === 'envoye' ? (d.sentAt || Date.now()) : null; d.updatedAt = Date.now(); n++; } });
      log('modif', plural(n, 'brouillon marqué', 'brouillons marqués') + ' « ' + STATUS[v] + ' ».');
      ui.selected.clear(); save(); refresh(); toast(plural(n, 'brouillon mis à jour', 'brouillons mis à jour') + '.', 'success');
    },
    'sel-delete': async () => {
      const n = ui.selected.size;
      if (!await confirmBox('Supprimer ' + plural(n, 'brouillon', 'brouillons') + ' ?', 'Cette action est définitive.', 'Supprimer', true)) return;
      markDeleted(S.drafts.filter((d) => ui.selected.has(d.id)).map((d) => d.id));
      S.drafts = S.drafts.filter((d) => !ui.selected.has(d.id));
      log('suppression', plural(n, 'brouillon supprimé', 'brouillons supprimés') + '.');
      ui.selected.clear(); save(); refresh(); toast(plural(n, 'brouillon supprimé', 'brouillons supprimés') + '.', 'success');
    },
    'open-draft': (el) => openDraft(el.dataset.id),
    'send-one': (el) => sendOne(el.dataset.id),
    'draft-prev': () => { saveDraftFromModal(true); const i = ui.modalList.indexOf(ui.modalDraft); if (i > 0) { openDraft(ui.modalList[i - 1], true); refreshBehind(); } },
    'draft-next': () => { saveDraftFromModal(true); const i = ui.modalList.indexOf(ui.modalDraft); if (i < ui.modalList.length - 1) { openDraft(ui.modalList[i + 1], true); refreshBehind(); } },
    'draft-save': () => { const d = saveDraftFromModal(); if (d) refreshKeepModal(); },
    'draft-send': () => { const d = saveDraftFromModal(true); if (d) sendOne(d.id); },
    'draft-delete': async () => {
      const id = ui.modalDraft; const d = getDraft(id);
      if (!d) { dismissModal(); return; }
      if (!await confirmBox('Supprimer ce brouillon ?', esc(d.name || fmtPhone(d.phone)) + ' sera retiré de la campagne.', 'Supprimer', true)) { openDraft(id, true); return; }
      markDeleted([id]);
      S.drafts = S.drafts.filter((x) => x.id !== id); ui.selected.delete(id);
      log('suppression', 'Brouillon supprimé : ' + (d.name || fmtPhone(d.phone)) + '.');
      save(); refresh(); toast('Brouillon supprimé.', 'success');
    },
    'close-modal': () => dismissModal(),
    'overlay': (el, ev) => { if (ev.target === el) dismissModal(); },
    'dlg-ok': () => { const inp = $('#dlg-input'); dialog.resolve && dialog.resolve(inp ? inp.value : true); },
    'dlg-cancel': () => dialog.resolve && dialog.resolve(null),
    'camp-export': (el) => {
      const c = getCampaign(el.dataset.id); if (!c) return;
      const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const rows = campaignDrafts(c.id).map((d) => [fmtPhone(d.phone) || d.phoneRaw, d.name, d.message, STATUS[d.status], d.sentAt ? new Date(d.sentAt).toLocaleString('fr-FR') : ''].map(q).join(';'));
      download(c.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') + '.csv', '﻿' + ['Numéro', 'Nom', 'Message', 'Statut', 'Date d\'envoi'].map(q).join(';') + '\n' + rows.join('\n'), 'text/csv;charset=utf-8');
    },
    'camp-rename': async (el) => {
      const id = el.dataset.id; const c0 = getCampaign(id); if (!c0) return;
      const v = await dialog({ title: 'Renommer la campagne', input: { label: 'Nouveau nom', value: c0.name, attrs: 'maxlength="80"' }, okLabel: 'Renommer' });
      if (v == null || !v.trim()) return;
      // On relit la campagne : une synchronisation a pu la remplacer pendant la saisie.
      const c = getCampaign(id); if (!c) { toast('Cette campagne n\'existe plus.', 'error'); return; }
      if (v.trim() === c.name) return;
      log('modif', 'Campagne « ' + c.name + ' » renommée en « ' + v.trim() + ' ».');
      c.name = v.trim(); c.updatedAt = Date.now(); save(); refresh();
    },
    'camp-delete': async (el) => {
      const c = getCampaign(el.dataset.id); if (!c) return;
      const n = campaignDrafts(c.id).length;
      if (!await confirmBox('Supprimer la campagne ?', '« ' + esc(c.name) + ' » et ses ' + plural(n, 'brouillon', 'brouillons') + ' seront supprimés définitivement.', 'Supprimer', true)) return;
      markDeleted([c.id].concat(campaignDrafts(c.id).map((d) => d.id)));
      S.drafts = S.drafts.filter((d) => d.campaignId !== c.id);
      S.campaigns = S.campaigns.filter((x) => x.id !== c.id);
      if (ui.campaign === c.id) ui.campaign = 'all';
      log('suppression', 'Campagne supprimée : « ' + c.name + ' » (' + plural(n, 'brouillon', 'brouillons') + ').');
      save(); refresh(); toast('Campagne supprimée.', 'success');
    },
    'hist-filter': (el) => { ui.histType = el.dataset.v; refresh(); },
    'clear-history': async () => {
      if (!await confirmBox('Vider l\'historique ?', 'Les brouillons et campagnes sont conservés. L\'historique sera aussi vidé dans votre compte et sur vos autres appareils.', 'Vider', true)) return;
      markDeleted(S.history.map((h) => h.id));
      S.history = []; save(); refresh();
    },
    'save-settings': () => {
      const cc = ($('#set-cc').value || '').replace(/\D/g, '');
      if (!/^\d{1,4}$/.test(cc)) { toast('Indicatif pays invalide.', 'error'); return; }
      S.settings.autoConfirm = $('#set-auto').checked; S.settings.defaultCountry = cc;
      log('systeme', 'Paramètres mis à jour.');
      save(); refresh(); toast('Paramètres enregistrés.', 'success');
    },
    'test-send': async () => {
      const v = await dialog({ title: 'Envoyer un message test', text: 'Entrez votre propre numéro WhatsApp pour vérifier que tout fonctionne.', input: { label: 'Numéro', type: 'tel', placeholder: '+229 01 97 00 00 00' }, okLabel: 'Ouvrir WhatsApp' });
      if (v == null) return;
      const p = normPhone(v, S.settings.defaultCountry);
      if (!p.valid) { toast('Numéro invalide.', 'error'); return; }
      const w = window.open(waUrl(p.digits, 'Test Web4All Messagerie : la plateforme fonctionne.'), WIN_NAME);
      if (!w) toast('Autorisez les fenêtres pop-up pour ce site.', 'error');
    },
    'pin-set': pinSet,
    'pin-remove': pinRemove,
    'lock': () => showLock(),
    'backup': () => {
      const d = new Date();
      download('web4all-sauvegarde-' + d.toISOString().slice(0, 10) + '.json', JSON.stringify({ app: 'web4all', version: 1, exportedAt: d.toISOString(), data: { ...S, settings: { ...S.settings } } }, null, 2), 'application/json');
      toast('Sauvegarde téléchargée.', 'success');
    },
    'restore': () => $('#file-json').click(),
    'wipe': async () => {
      const text = 'Campagnes, brouillons et historique seront supprimés de cet appareil, <b>mais aussi de votre compte et de vos autres appareils</b>. Les paramètres de cet appareil seront réinitialisés.';
      if (!await confirmBox('Tout effacer ?', text, 'Continuer', true)) return;
      const v = await dialog({ title: 'Confirmation finale', text: 'Tapez <b>EFFACER</b> pour confirmer.', input: { label: 'Confirmation' }, okLabel: 'Tout effacer', danger: true });
      if (v == null || v.trim().toUpperCase() !== 'EFFACER') { toast('Rien n\'a été effacé.', 'info'); return; }
      // Les suppressions sont mémorisées pour effacer aussi les données du compte et des autres appareils.
      markDeleted(S.campaigns.concat(S.drafts, S.history).map((x) => x.id));
      const deleted = S.deleted;
      S = emptyState(); S.deleted = deleted;
      ui.selected.clear(); ui.campaign = 'all'; save(); refresh(); toast('Toutes les données ont été effacées.', 'success');
    },
    'sync-now': () => syncNow(),
    'logout': () => logout(),
    'more-menu': moreMenu
  };

  // Fermeture : un brouillon modifié est enregistré automatiquement.
  function dismissModal() {
    if (dialog.resolve) { dialog.resolve(null); return; }
    if (ui.modalDraft && $('.modal-draft')) { saveDraftFromModal(true); closeModal(); refresh(); return; }
    closeModal();
  }

  // Met à jour la page derrière la modale sans la fermer.
  function refreshBehind() {
    const html = $('#modal-root').innerHTML;
    const keep = ui.modalDraft;
    refresh();
    if (keep && !$('#modal-root').innerHTML) $('#modal-root').innerHTML = html;
  }

  document.addEventListener('click', (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el) return;
    const name = el.dataset.action;
    // La case à cocher d'une carte ne doit pas ouvrir la modale.
    if (name === 'open-draft' && ev.target.closest('[data-stop]')) return;
    if (name === 'toggle-select' || name === 'select-all') return; // géré par 'change'
    if (el.tagName === 'A' && name === 'close-modal') { closeModal(); return; }
    if (actions[name]) { if (el.tagName === 'BUTTON' || el.tagName === 'A') ev.preventDefault(); actions[name](el, ev); }
  });

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (el.dataset.action === 'toggle-select' || el.dataset.action === 'select-all') { actions[el.dataset.action](el); return; }
    if (el.id === 'f-campaign') { ui.campaign = el.value; ui.selected.clear(); ui.limit = 60; refresh(); }
    if (el.id === 'd-status') { const b = $('.status-pick .badge'); if (b) b.outerHTML = badge(el.value); }
  });

  let searchTimer;
  document.addEventListener('input', (ev) => {
    if (ev.target.id === 'f-search') {
      clearTimeout(searchTimer);
      const v = ev.target.value;
      searchTimer = setTimeout(() => { ui.q = v; ui.limit = 60; refresh(); }, 180);
    }
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && $('#modal-root').firstChild) {
      dismissModal();
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList && ev.target.classList.contains('draft-card')) {
      ev.preventDefault(); openDraft(ev.target.dataset.id);
    }
    if ($('.modal-draft') && ev.altKey && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) {
      actions[ev.key === 'ArrowRight' ? 'draft-next' : 'draft-prev']();
    }
  });

  $('#file-json').addEventListener('change', (ev) => {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    const fr = new FileReader();
    fr.onload = async () => {
      let data;
      try { const j = JSON.parse(fr.result); data = j.data || j; } catch (e) { data = null; }
      if (!data || !Array.isArray(data.drafts) || !Array.isArray(data.campaigns)) { toast('Ce fichier n\'est pas une sauvegarde Web4All.', 'error'); return; }
      const on = syncOn();
      if (!await confirmBox('Restaurer cette sauvegarde ?', plural(data.campaigns.length, 'campagne', 'campagnes') + ' et ' + plural(data.drafts.length, 'brouillon', 'brouillons') + '. Les données actuelles seront remplacées dans votre compte et sur vos autres appareils.', 'Restaurer', true)) return;
      const restored = {
        campaigns: data.campaigns, drafts: data.drafts, history: Array.isArray(data.history) ? data.history : [],
        deleted: isObj(data.deleted) ? { ...data.deleted } : {}
      };
      if (on) {
        // La sauvegarde doit l'emporter sur les données du compte : les éléments
        // restaurés deviennent les plus récents et ceux qui n'y figurent pas sont supprimés.
        const now = Date.now();
        const keep = new Set(restored.campaigns.concat(restored.drafts).map((x) => x.id));
        S.campaigns.concat(S.drafts).forEach((x) => { if (!keep.has(x.id)) restored.deleted[x.id] = now; });
        keep.forEach((id) => { delete restored.deleted[id]; });
        restored.campaigns = restored.campaigns.map((x) => ({ ...x, updatedAt: now }));
        restored.drafts = restored.drafts.map((x) => ({ ...x, updatedAt: now }));
      }
      S = { ...restored, settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) } };
      log('systeme', 'Sauvegarde restaurée.');
      save(); ui.selected.clear(); ui.campaign = 'all'; refresh(); toast('Sauvegarde restaurée.', 'success');
    };
    fr.readAsText(f, 'UTF-8');
  });

  window.addEventListener('hashchange', () => { if (!syncOn()) return; closeModal(); render(); $('#app').focus({ preventScroll: true }); window.scrollTo(0, 0); });
  window.addEventListener('storage', (ev) => {
    if (ev.key === KEY) { S = load(); if (syncOn()) refresh(); }
    if (ev.key === SESSION_KEY) {
      // Session modifiée dans un autre onglet.
      session = loadSession();
      if (!syncOn()) {
        closeModal();
        const lock = $('#lock');
        if (lock) { lock.remove(); document.body.classList.remove('locked'); }
        showAuth('login');
      } else {
        closeAuth();
        S = load();
        render();
      }
    }
  });

  // Synchronisation : au retour sur l'onglet, au retour du réseau et toutes les 60 s tant que l'onglet est visible.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncRun('pull'); });
  window.addEventListener('online', () => syncRun('pull'));
  window.addEventListener('offline', () => { if (syncOn()) setSyncState('offline'); });
  setInterval(() => { if (document.visibilityState === 'visible') syncRun('pull'); }, SYNC_EVERY);

  if (syncOn()) {
    render();
    if (S.settings.pinHash && window.crypto && crypto.subtle) showLock();
    // Première récupération après l'affichage initial, sans le bloquer.
    setTimeout(() => syncRun('pull'), 300);
  } else {
    showAuth('login');
  }
})();
