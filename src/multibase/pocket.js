import './pocket.css';
import { BlobReader, TextReader, ZipWriter } from '@zip.js/zip.js/index-native.js';
import { DICTIONARIES, TOTAL_ARCHIVE_BYTES, TOTAL_SQLITE_BYTES, formatBytes, installedDistribution } from './catalog.js';
import { BACKUP_FORMAT } from './personal-backup.js';
import { openOfficialPackage } from './official-package.js';
import { discardRejectedNewInstall } from './install-safety.js';
import { insertInstallRecord, installRecordsDb } from './install-records.js';
import { OpfsSyncWriter } from '../opfs-sync-writer.js';
import { pumpZstdFile } from '../zstd-file-pump.js';
import { createSQLiteHeaderValidator } from '../sqlite-header.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const $ = (selector) => document.querySelector(selector);
const screens = ['home-screen', 'dictionary-screen', 'entry-screen', 'manage-screen'];
const worker = new Worker(new URL('./multibase.worker.js', import.meta.url), { type: 'module', name: 'climat-multibase' });
let sequence = 0;
const pending = new Map();
let installTarget = null;
let installationBusy = false;
let stopGroupInstallation = false;
let installed = [];
let partialInstallations = new Set();
let currentDictionary = null;
let currentEntry = null;
let currentFields = [];
let currentOutgoing = [];
let entryLoad = 0;
let editMode = false;
let pageOffset = 0;
let hasMore = false;
let routeStack = [];
let globalTimer;
let dictionaryTimer;
const PAGE_SIZE = 40;

function rpc(type, payload = {}, onProgress) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    worker.postMessage({ id, type, payload });
  });
}
worker.addEventListener('message', (event) => {
  const message = event.data || {};
  const item = pending.get(message.id);
  if (!item) return;
  if (message.progress) { item.onProgress?.(message.progress); return; }
  pending.delete(message.id);
  if (message.error) item.reject(Object.assign(new Error(message.error), { name: message.errorName || 'Error' }));
  else item.resolve(message.result);
});
worker.addEventListener('error', (event) => {
  for (const item of pending.values()) item.reject(new Error(event.message || 'Worker multibase arrêté.'));
  pending.clear();
});

function labelFor(id) { return DICTIONARIES.find((d) => d.id === id)?.label || id; }
function showScreen(screenId) {
  for (const id of screens) $('#' + id).hidden = id !== screenId;
  $('#back-button').hidden = screenId === 'home-screen' && !currentEntry;
}
function statusMessage(node, text, error = false) {
  node.textContent = text || '';
  node.classList.toggle('error', Boolean(error));
}
function pushRoute() {
  const view = screens.find((id) => !$('#' + id).hidden) || 'home-screen';
  routeStack.push({
    view, dictionaryId: currentDictionary?.id || null, entryId: currentEntry?.id || null,
    globalTerm: $('#global-search').value, dictionaryTerm: $('#dictionary-search').value, offset: pageOffset
  });
  history.pushState({ pocket: true, depth: routeStack.length }, '', location.href);
}
async function restorePrevious() {
  ++entryLoad;
  const previous = routeStack.pop();
  if (!previous) { showScreen('home-screen'); return; }
  currentEntry = null; editMode = false;
  if (previous.view === 'entry-screen' && previous.dictionaryId && previous.entryId) {
    currentDictionary = DICTIONARIES.find((d) => d.id === previous.dictionaryId) || null;
    showScreen('entry-screen');
    await loadEntry(previous.dictionaryId, previous.entryId, false);
  } else if (previous.view === 'dictionary-screen' && previous.dictionaryId) {
    currentDictionary = DICTIONARIES.find((d) => d.id === previous.dictionaryId) || null;
    $('#dictionary-search').value = previous.dictionaryTerm || '';
    pageOffset = previous.offset || 0;
    showScreen('dictionary-screen');
    await searchDictionaryPage(false);
  } else if (previous.view === 'manage-screen') {
    showScreen('manage-screen');
  } else {
    $('#global-search').value = previous.globalTerm || '';
    currentDictionary = null;
    currentEntry = null;
    showScreen('home-screen');
    if ($('#global-search').value) await searchGlobal(false);
  }
}
function back() {
  if (history.state?.pocket && routeStack.length) history.back();
  else void restorePrevious();
}
window.addEventListener('popstate', () => { void restorePrevious(); });
$('#back-button').addEventListener('click', back);
$('#manage-button').addEventListener('click', () => { pushRoute(); showManage(); });

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function formatValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join('\n');
  return JSON.stringify(value, null, 2);
}
function displayTitle(value) {
  const name = String(value || '(intitulé absent)');
  return name.charAt(0).toLocaleUpperCase('fr') + name.slice(1);
}
function resultButton(row, onClick) {
  const button = el('button', 'pocket-result');
  const main = el('span', 'pocket-result-main');
  main.append(el('strong', '', displayTitle(row.title)));
  main.append(el('small', '', row.dictionaryName || labelFor(row.dictionaryCode)));
  button.append(main, el('span', 'result-arrow', '›'));
  button.addEventListener('click', onClick);
  return button;
}
const dictionaryIconShapes = {
  anatomie: '<path d="M12 3a8 8 0 0 0-4 14.9V21h8v-3.1A8 8 0 0 0 12 3Z M10 18v3m4-3v3"/><circle cx="9" cy="11" r="1.5"/><circle cx="15" cy="11" r="1.5"/><path d="M11 15h2"/>',
  pathologies: '<path d="m15 3 6 6m-3-3-3 3m-2-2 4 4-7 7H6v-4l7-7ZM6 18l-3 3m6-10 2 2m1-5 2 2"/>',
  conflits: '<path d="m12 2 2.3 5.8 5-2.6-1.6 5.4 4.3 2.2-5.3 1.8.8 5.5-4.9-3L9 22l-.8-5.2-5.7.7 3.4-4.2L2 9.5l5.8-.5.9-5.5 2.3 4.2L12 2Z"/>',
  prenoms: '<circle cx="12" cy="7" r="3.5"/><path d="M4.5 21v-2a7.5 7.5 0 0 1 15 0v2Z"/>',
  manifestes: '<path d="m5 10 2-5h10l2 5m-15 0h16l1 3v5H3v-5l1-3Zm1 8v2m14-2v2M6 14h2m8 0h2"/>'
};

const homeSections = new Map([
  ['anatomie', ''], ['pathologies', ''], ['conflits', ''], ['emotions', '♡'],
  ['memoires-transgenerationnelles', '⌘'], ['prenoms', ''], ['lettres', 'Abc'],
  ['resolutions', '✓'], ['manifestes', '']
]);

function renderDictionarySections() {
  const list = $('#dictionary-grid');
  list.replaceChildren();
  for (const [id, glyph] of homeSections) {
    const dictionary = DICTIONARIES.find((item) => item.id === id);
    const record = installed.find((item) => item.id === id);
    const interrupted = partialInstallations.has(id);
    const button = el('button', 'dictionary-section');
    button.type = 'button';
    const icon = el('span', 'dictionary-section-icon', glyph);
    const shape = dictionaryIconShapes[id];
    if (shape) icon.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" focusable="false">' + shape + '</svg>';
    if (id === 'lettres') icon.classList.add('dictionary-section-icon-letters');
    const arrow = el('span', 'result-arrow', '›');
    icon.setAttribute('aria-hidden', 'true');
    arrow.setAttribute('aria-hidden', 'true');
    const state = record ? 'Disponible' : interrupted ? 'Interrompue' : 'Non installé';
    button.append(icon, el('strong', '', dictionary.label), el('small', 'dictionary-state', state), arrow);
    button.addEventListener('click', () => {
      pushRoute();
      if (record) void openDictionary(id);
      else void showManage(id);
    });
    list.append(button);
  }
}
async function refreshInstalled() {
  try { installed = await listVerifiedInstalled(); }
  catch { installed = []; }
  renderDictionarySections();
}
async function searchGlobal(push = true) {
  clearTimeout(globalTimer);
  const term = $('#global-search').value.trim();
  const results = $('#global-results');
  if (!term) { results.replaceChildren(); $('#global-search-hint').textContent = installed.length ? 'Recherche dans les dictionnaires installés.' : 'Installez un dictionnaire pour commencer la consultation hors ligne.'; return; }
  globalTimer = setTimeout(async () => {
    try {
      const response = await rpc('searchAll', { term, limit: 50 });
      results.replaceChildren();
      if (response.rows.length) {
        for (const row of response.rows) results.append(resultButton(row, () => { if (push) pushRoute(); void loadEntry(row.dictionaryCode, row.id, false); }));
        $('#global-search-hint').textContent = response.rows.length.toLocaleString('fr-FR') + ' résultat(s) dans les dictionnaires installés.';
      } else {
        $('#global-search-hint').textContent = installed.length ? 'Aucune fiche trouvée dans les dictionnaires installés.' : 'Aucun dictionnaire installé.';
      }
    } catch (error) { $('#global-search-hint').textContent = 'Recherche indisponible : ' + error.message; }
  }, 220);
}
$('#global-search').addEventListener('input', () => searchGlobal());

async function openDictionary(dictionaryId) {
  const dictionary = DICTIONARIES.find((d) => d.id === dictionaryId);
  if (!dictionary) return;
  currentDictionary = dictionary; currentEntry = null; pageOffset = 0; hasMore = false;
  $('#dictionary-title').textContent = dictionary.label;
  $('#dictionary-search').value = '';
  const installedInfo = await rpc('open', { dictionaryId }).catch(() => null);
  if (!installedInfo) {
    statusMessage($('#dictionary-message'), 'Ce dictionnaire ne peut pas être ouvert.', true);
    showScreen('dictionary-screen');
    return;
  }
  $('#dictionary-summary').textContent = installedInfo.entryCount.toLocaleString('fr-FR') + ' entrées · ' + formatBytes(installedInfo.bytes) + ' installés sur cet appareil.';
  showScreen('dictionary-screen');
  await searchDictionaryPage(false);
}
async function searchDictionaryPage(append = false) {
  if (!currentDictionary) return;
  const term = $('#dictionary-search').value.trim();
  if (!append) pageOffset = 0;
  statusMessage($('#dictionary-message'), 'Recherche locale…');
  try {
    const response = await rpc('search', { dictionaryId: currentDictionary.id, term, limit: PAGE_SIZE, offset: pageOffset });
    const list = $('#dictionary-results');
    if (!append) list.replaceChildren();
    for (const row of response.rows) list.append(resultButton(row, () => { pushRoute(); void loadEntry(currentDictionary.id, row.id, false); }));
    hasMore = response.more;
    pageOffset += response.rows.length;
    $('#more-results').hidden = !hasMore;
    statusMessage($('#dictionary-message'), response.rows.length ? (append ? 'Résultats supplémentaires chargés.' : '') : 'Aucune fiche trouvée.');
  } catch (error) {
    statusMessage($('#dictionary-message'), 'Lecture impossible : ' + error.message, true);
  }
}
$('#dictionary-search').addEventListener('input', () => {
  clearTimeout(dictionaryTimer);
  dictionaryTimer = setTimeout(() => { pageOffset = 0; void searchDictionaryPage(false); }, 220);
});
$('#more-results').addEventListener('click', () => searchDictionaryPage(true));

function renderField(field) {
  const details = el('details', 'field-card');
  const summary = el('summary', '', field.label || field.field_key || 'Rubrique');
  const content = el('div', 'field-content');
  const raw = field.content;
  if (!field.hasRow) content.append(el('span', 'field-absence', 'Rubrique absente dans cette fiche.'));
  else if (raw === null || raw === undefined) content.append(el('span', 'field-absence', 'Non renseigné.'));
  else if (formatValue(raw) === '') content.append(el('span', 'field-absence', 'Non renseigné.'));
  else {
    const value = formatValue(raw);
    if (currentDictionary?.id === 'anatomie' && !editMode) {
      const headings = new Set(['Définition anatomique','Fonction biologique','Localisation / latéralité','Décodage symbolique / Explication du décodage']);
      const documentary = [];
      for (const line of value.split(/\n/)) {
        if (!line.trim()) continue;
        if (line.trim() === 'Reprise historique CliMat V4 — sources primaires non revalidées dans cette intégration.') {
          const provenance = el('details', 'source-details');
          provenance.append(el('summary', '', 'Provenance et statut documentaire'), el('p', '', line.trim()));
          documentary.push(provenance);
        } else if (headings.has(line.trim().replace(/:$/, ''))) {
          const heading = el('h4', '', line.trim().replace(/:$/, ''));
          heading.style.margin = '1em 0 .35em';
          content.append(heading);
        } else if (/^\[Source historique V3\.46\.3\s*:.*\]$/.test(line.trim())) {
          const ref = el('details', 'source-details');
          ref.append(el('summary', '', 'Référence historique V3.46.3'), el('p', '', line));
          documentary.push(ref);
        } else {
          content.append(el('p', '', line));
        }
      }
      content.append(...documentary);
    } else if (currentDictionary?.id === 'prenoms' && !editMode) {
      for (const paragraph of value.split(/\n\s*\n/)) {
        const lines = paragraph.split('\n');
        const heading = /^\*\*(.+?)\*\*$/.exec(lines[0].trim());
        if (heading) {
          content.append(el('h4', '', heading[1]));
          if (lines.length > 1) content.append(el('p', '', lines.slice(1).join('\n')));
        } else if (paragraph.trim()) {
          content.append(el('p', '', paragraph));
        }
      }
    } else {
      for (const paragraph of value.split(/\n\s*\n/)) content.append(el('p', '', paragraph));
    }
  }
  if (!editMode && currentDictionary?.id === 'pathologies') {
    const links = currentOutgoing.filter((row) => row.fieldId === Number(field.field_key));
    if (links.length) {
      const list = el('div', 'field-relations');
      for (const relation of links) appendRelation(list, relation);
      content.append(list);
    }
  }
  details.append(summary, content);
  details.dataset.fieldKey = field.field_key;
  details.dataset.originalValue = JSON.stringify(raw ?? null);
  details.dataset.hasRow = String(Boolean(field.hasRow));
  return details;
}
const prenomsSourceSections = [
  ['Origine et étymologie', key => key === 'origine_etymologie'],
  ['Anagrammes', key => key === 'anagrammes'],
  ['Décodage symbolique', key => key === 'decodage_symbolique'],
  ['Personnages', key => key === 'personnages'],
  ['Statistiques INSEE', key => key.startsWith('insee_')],
  ['Archives documentaires', () => true]
];

function renderPrenomsSources(root, rows) {
  const sections = new Map();
  function sectionFor(label) {
    if (!sections.has(label)) {
      const section = el('details', 'source-category');
      section.append(el('summary', '', label));
      sections.set(label, section);
    }
    return sections.get(label);
  }
  for (const row of rows) {
    const [label] = prenomsSourceSections.find(([, matches]) => matches(String(row.field_key || '')));
    const source = el('details', 'source-item');
    source.append(el('summary', '', row.name || 'Source documentaire'));
    if (row.url && /^https?:\/\//i.test(row.url)) {
      const link = el('a', '', 'Consulter la source');
      link.href = row.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      source.append(link);
    }
    for (const value of [row.excerpt, row.bibliographic_reference]) {
      if (value) source.append(el('p', 'field-content', value));
    }
    sectionFor(label).append(source);
  }
  const extract = currentFields.find(field => field.field_key === 'extraits_sources');
  if (extract?.content) {
    const full = el('details', 'source-item');
    full.append(el('summary', '', 'Extraits originaux'), el('p', 'field-content', extract.content));
    sectionFor('Archives documentaires').append(full);
  }
  for (const [label] of prenomsSourceSections) {
    if (sections.has(label)) root.append(sections.get(label));
  }
  if (!sections.size) root.append(el('p', 'pocket-muted', 'Aucune source associée à cette fiche.'));
}

function renderBirthStatistics(fields) {
  const labels = { insee_total: 'Total', insee_hommes: 'Hommes', insee_femmes: 'Femmes', insee_pic_annee: 'Année du pic' };
  const rows = fields.filter(field => /\S/.test(String(field.content ?? '')));
  if (!rows.length) return null;
  const section = el('details', 'field-card');
  section.open = true;
  section.append(el('summary', '', 'Statistiques de naissance'));
  section.dataset.birthStatistics = '';
  const body = el('dl', 'field-content birth-statistics');
  for (const field of rows) {
    const text = String(field.content);
    const value = field.field_key !== 'insee_pic_annee' && /^\d+$/.test(text)
      ? new Intl.NumberFormat('fr-FR').format(Number(text))
      : text;
    body.append(el('dt', '', labels[field.field_key]), el('dd', '', value));
  }
  section.append(body);
  return section;
}

function renderSources(rows) {
  const root = $('#entry-sources');
  root.replaceChildren();
  if (currentDictionary?.id === 'prenoms') {
    renderPrenomsSources(root, rows);
    const period = rows.find(row => String(row.field_key).startsWith('insee_') && /INSEE/.test(row.name || ''))?.name.match(/\b\d{4}[–-]\d{4}\b/)?.[0];
    const statistics = $('#entry-content [data-birth-statistics]');
    if (period && statistics && !statistics.querySelector('.birth-period')) {
      statistics.append(el('p', 'field-content birth-period', 'Période INSEE ' + period));
    }
    return;
  }
  const extracts = currentDictionary?.id === 'anatomie' ? currentFields.filter(f => /extraits sources/i.test(f.label || '') && f.content) : [];
  if (!rows.length) root.append(el('p', 'pocket-muted', 'Aucune source associée à cette fiche dans cette base.'));
  const groups = new Map();
  for (const row of rows) {
    const json = row.source_json || row.source_ref_json;
    let source = {};
    if (typeof json === 'string') { try { source = JSON.parse(json) || {}; } catch {} }
    const name = row.name || row.source_name || source.name || source.title || source.label || 'Source documentaire';
    const url = row.url || row.source_url || source.url || source.source_url || '';
    const kind = row.source_kind || source.source_kind || source.kind || '';
    const key = JSON.stringify([name, url, kind, row.source_id || source.source_id || '']);
    if (!groups.has(key)) groups.set(key, {name, url, kind, rows: []});
    groups.get(key).rows.push(row);
  }
  const categories = ['Sources médicales et anatomiques', 'Sources étymologiques', 'Sources d’interprétation symbolique', 'Archives historiques CliMat', 'Autres sources documentaires'];
  const categoryFor = group => {
    const identity = [group.name, group.url, group.kind].join(' ').toLocaleLowerCase('fr');
    if (/climat.*(?:archive|v3\.|v4)|archive_historique/.test(identity)) return 3;
    if (/wiktionnaire|étymolog|etymolog/.test(identity)) return 1;
    if (/charruyer|hamer|christian flèche|décodage|symbolique/.test(identity)) return 2;
    if (/wikimed|uberon|cleveland clinic|academie-medecine|académie.*médecine|référence anatomique|référence médicale/.test(identity)) return 0;
    return 4;
  };
  const sections = new Map();
  for (const group of [...groups.values()].sort((a,b) => categoryFor(a)-categoryFor(b))) {
    const category = categoryFor(group);
    if (!sections.has(category)) {
      const section = el('div', 'source-category');
      const heading = el('h4', '', categories[category]);
      heading.style.margin = '1em 0 .35em';
      section.append(heading);
      root.append(section);
      sections.set(category, section);
    }
    const wrapper = el('details', 'source-item');
    const summary = el('summary');
    const name = el('em', '', group.name);
    summary.append(name);
    wrapper.append(summary);
    wrapper.style.overflowWrap = 'anywhere';
    sections.get(category).append(wrapper);
    for (const row of group.rows) {
    const item = el('div', 'source-item');
    const field = currentFields.find(f => f.field_key === row.field_key);
    if (row.field_key) item.append(el('small', '', field?.label || row.field_key));
    const json = row.source_json || row.source_ref_json;
    let source = {};
    if (typeof json === 'string') { try { source = JSON.parse(json); } catch { source = { description: json }; } }
    const name = row.name || row.source_name || source.name || source.title || source.label || 'Source documentaire';
    if (name !== group.name) item.append(el('em', '', name));
    const kind = row.source_kind || source.source_kind || source.kind;
    if (kind) item.append(el('div', '', kind));
    const excerpt = row.excerpt || source.excerpt || source.quote;
    if (excerpt) {
      let structured;
      try { structured = typeof excerpt === 'string' ? JSON.parse(excerpt) : excerpt; } catch {}
      if (structured && typeof structured === 'object') {
        const details = el('details', 'source-details');
        details.append(el('summary', '', 'Informations documentaires détaillées'));
        function appendData(parent, data) {
          const labels = {corpus_source_id:'Identifiant du corpus', references:'Références', passage_id:'Passage', titre:'Titre', localisation:'Localisation', metadata:'Métadonnées', page_source:'Page source', localisation_originale:'Localisation originale', transcription_status:'État de transcription', scope:'Périmètre', decision:'Décision documentaire'};
          for (const [key, value] of Object.entries(data)) {
            const block = el('div', 'source-detail');
            if (!Array.isArray(data)) block.append(el('strong', '', labels[key] || key.replace(/_/g,' ')));
            let nested = value;
            if (typeof value === 'string') { try { const parsed = JSON.parse(value); if (parsed && typeof parsed === 'object') nested = parsed; } catch {} }
            if (nested && typeof nested === 'object') appendData(block, nested);
            else block.append(el('div', '', nested === null ? 'NULL' : String(nested)));
            parent.append(block);
          }
        }
        appendData(details, structured);
        item.append(details);
      } else item.append(el('p', 'source-excerpt', excerpt));
    }
    const url = row.url || row.source_url || source.url || source.source_url;
    if (url && /^https?:\/\//i.test(url)) {
      const link = el('a', '', 'Consulter la source'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; item.append(link);
    } else if (url) item.append(el('div', '', url));
    const ref = row.bibliographic_reference || source.bibliographic_reference || source.reference;
    if (ref) {
      const details = el('details', 'source-details');
      details.append(el('summary', '', 'Référence bibliographique et métadonnées'), el('p', '', ref));
      item.append(details);
    }
    item.style.overflowWrap = 'anywhere';
    wrapper.append(item);
    }
  }
  for (const field of extracts) {
    const details = renderField(field);
    details.open = false;
    root.append(details);
  }
}
function renderRelations(node, rows, target = 'target') {
  const panel = node.closest('.relation-panel');
  if (panel) {
    let details = panel.querySelector('details.relation-fold');
    if (!details) {
      const heading = panel.querySelector('h2');
      details = el('details', 'relation-fold');
      details.append(el('summary', '', heading?.textContent || 'Relations'));
      heading?.remove();
      panel.append(details); details.append(node);
    }
    details.querySelector('summary').textContent = (node.id === 'outgoing-relations' ? 'Relations sortantes' : 'Relations entrantes') + ' (' + rows.length + ')';
    details.open = rows.length > 0;
  }
  node.replaceChildren();
  if (!rows.length) { node.append(el('p', 'pocket-muted', 'Aucune relation enregistrée dans les dictionnaires installés.')); return; }
  for (const relation of rows) appendRelation(node, relation, target === 'source');
}

function appendRelation(node, relation, incoming = false) {
  const dictId = incoming ? (relation.sourceDictionary || relation.source_dictionary_code || relation.source_dictionary) : (relation.targetDictionary || relation.target_dictionary_code || relation.target_dictionary || currentDictionary.id);
  const entryId = incoming ? (relation.sourceId || relation.source_entry_id || relation.entry_id) : (relation.targetId || relation.target_entry_id || relation.related_entry_id);
  const endpointTitle = incoming ? (relation.sourceTitle || relation.source_title) : (relation.targetTitle || relation.target_title);
  const row = el('button', 'relation-row');
  row.type = 'button';
  const available = installed.some((item) => item.id === dictId);
  const left = el('span');
  const heading = el('strong', '', endpointTitle || labelFor(dictId) + ' · ' + String(entryId || 'cible absente'));
  left.append(heading);
  if (available && entryId) {
    if (!endpointTitle) {
      if (dictId === currentDictionary.id && String(entryId) === String(currentEntry?.id)) heading.textContent = currentEntry.title;
      else void rpc('entry', {dictionaryId:dictId, entryId}).then(data => { if (data?.entry?.title) heading.textContent = data.entry.title; }).catch(() => {});
    }
    void rpc('entryTrashed', { dictionaryId: dictId, entryId }).then((trashed) => {
      if (!trashed) return;
      row.disabled = true;
      row.title = 'Fiche dans la corbeille';
      left.append(el('small', 'relation-note', 'Fiche dans la corbeille'));
    }).catch(() => {});
  }
  if (endpointTitle || available) left.append(el('small', 'relation-note', labelFor(dictId)));
  if (relation.relation_type && !node.classList.contains('field-relations')) left.append(el('span', 'relation-note', ' · ' + relation.relation_type));
  left.style.minWidth = '0';
  left.style.overflowWrap = 'anywhere';
  if (!available) left.append(el('small', 'relation-note', 'Dictionnaire non installé'));
  row.append(left, el('span', 'result-arrow', available ? '›' : '…'));
  row.disabled = !available || !entryId;
  row.title = available ? (incoming ? 'Ouvrir la fiche source' : 'Ouvrir la fiche cible') : 'Dictionnaire non installé';
  if (available && entryId) row.addEventListener('click', () => { pushRoute(); void loadEntry(dictId, entryId, false); });
  node.append(row);
  if (relation.note) {
    const note = el('details', 'source-details');
    note.style.overflowWrap = 'anywhere';
    note.append(el('summary', '', 'Justification documentaire'), el('p', '', relation.note));
    node.append(note);
  }
}
async function loadEntry(dictionaryId, entryId, preserveHistory = true) {
  const request = ++entryLoad;
  const dictionary = DICTIONARIES.find((d) => d.id === dictionaryId);
  if (!dictionary) { statusMessage($('#entry-message'), 'Dictionnaire cible inconnu.', true); return; }
  try {
    const [data, outgoing] = await Promise.all([
      rpc('entry', { dictionaryId, entryId }),
      rpc('outgoing', { dictionaryId, entryId })
    ]);
    if (request !== entryLoad) return;
    if (!data?.entry) throw new Error('Fiche absente.');
    currentDictionary = dictionary;
    currentEntry = data.entry;
    currentFields = data.fields || [];
    currentOutgoing = outgoing || [];
    editMode = false;
    showScreen('entry-screen');
    renderEntry();
    for (const selector of ['#entry-sources', '#outgoing-relations', '#incoming-relations']) $(selector).replaceChildren();
    $('#pathology-notice').hidden = !['pathologies', 'prenoms'].includes(dictionaryId);
    const [sources, incoming] = await Promise.all([
      rpc('sources', { dictionaryId, entryId }),
      rpc('incoming', { dictionaryId, entryId })
    ]);
    if (request !== entryLoad || $('#entry-screen').hidden) return;
    renderSources(sources || []);
    renderRelations($('#outgoing-relations'), outgoing || []);
    renderRelations($('#incoming-relations'), incoming || [], 'source');
    statusMessage($('#entry-message'), '');
  } catch (error) { if (request === entryLoad) statusMessage($('#entry-message'), 'Ouverture impossible : ' + error.message, true); }
}
function addPersonalInputs(container) {
  const panel = el('details', 'pocket-panel');
  panel.append(el('summary', '', 'Sources et relations'));
  const addGroup = (legend, fields) => {
    const group = el('fieldset', 'personal-inputs');
    group.dataset.attachment = legend;
    group.append(el('legend', '', legend));
    for (const [name, label, options] of fields) {
      const field = el('label', '', label);
      const input = el(options ? 'select' : 'input');
      input.name = name;
      for (const [value, text] of options ?? []) {
        const option = el('option', '', text);
        option.value = value;
        input.append(option);
      }
      field.append(input);
      group.append(field);
    }
    const button = el('button', 'pocket-secondary', 'Ajouter une autre ' + legend.toLocaleLowerCase('fr-FR'));
    button.type = 'button';
    button.addEventListener('click', () => { addGroup(legend, fields); button.remove(); });
    group.append(button);
    panel.append(group);
  };
  addGroup('Source', [
    ['name', 'Nom de la source'],
    ['fieldKey', 'Rubrique', [['', 'Fiche entière'], ...currentFields.map((field) => [field.field_key, field.label])]],
    ['url', 'URL'],
    ['reference', 'Référence bibliographique et page'],
    ['excerpt', 'Extrait']
  ]);
  addGroup('Relation', [
    ['targetDictionary', 'Dictionnaire cible', [['', 'Choisir un dictionnaire'], ...DICTIONARIES.map((item) => [item.id, item.label])]],
    ['targetId', 'Identifiant de la fiche cible'],
    ['type', 'Type de relation'],
    ['note', 'Note']
  ]);
  container.append(panel);
}

function collectPersonalInputs(kind) {
  return [...document.querySelectorAll('[data-attachment="' + kind + '"]')].map((group) =>
    Object.fromEntries([...group.querySelectorAll('input,select')].map((input) => [input.name, input.value.trim()]))
  ).filter((values) => Object.values(values).some(Boolean));
}

function renderEntry() {
  $('#entry-dictionary').textContent = currentDictionary?.label || '';
  const title = $('#entry-title');
  title.replaceChildren();
  if (editMode) {
    const input = el('input', 'edit-title');
    input.value = currentEntry.title || '';
    input.dataset.editTitle = 'true';
    title.append(input);
  } else { title.textContent = displayTitle(currentEntry.title); }
  const container = $('#entry-content');
  container.replaceChildren();
  const emptyFields = [];
  const readingPrenoms = currentDictionary?.id === 'prenoms' && !editMode;
  const prenomsOrder = ['origine_etymologie', 'anagrammes', 'decodage_symbolique', 'personnages'];
  const readingFields = readingPrenoms
    ? prenomsOrder.map(key => currentFields.find(field => field.field_key === key)).filter(Boolean)
    : currentFields;
  for (const field of readingFields) {
    if (!editMode && currentDictionary?.id === 'anatomie' && /extraits sources/i.test(field.label || '') && field.content) continue;
    const hasLinks = currentDictionary?.id === 'pathologies' && currentOutgoing.some((row) => row.fieldId === Number(field.field_key));
    if (!editMode && !hasLinks && (!field.hasRow || field.content == null || formatValue(field.content).trim() === '')) { emptyFields.push(field); continue; }
    const details = renderField(field);
    details.open = true;
    if (editMode) {
      const textarea = el('textarea', 'edit-field');
      textarea.value = typeof field.content === 'string' ? field.content : formatValue(field.content);
      textarea.placeholder = !field.hasRow ? 'Rubrique absente — saisir une valeur pour la renseigner.' : field.content === null ? 'Valeur NULL — modifier seulement si nécessaire.' : 'Non renseigné.';
      textarea.dataset.fieldKey = field.field_key;
      details.querySelector('.field-content').replaceChildren(textarea);
      details.open = true;
    }
    container.append(details);
  }
  if (readingPrenoms) {
    const statistics = currentFields.filter(field => field.field_key.startsWith('insee_'));
    const block = renderBirthStatistics(statistics);
    if (block) container.append(block);
    else if (statistics.length) emptyFields.push({ label: 'Statistiques de naissance' });
  }
  if (emptyFields.length) {
    const group = el('details', 'field-card empty-fields');
    group.append(el('summary', '', 'Rubriques non renseignées (' + emptyFields.length + ')'));
    const list = el('ul', 'pocket-muted');
    list.style.margin = '0 12px 12px';
    list.style.paddingLeft = '20px';
    for (const field of emptyFields) list.append(el('li', '', field.label || field.field_key || 'Rubrique'));
    group.append(list);
    container.append(group);
  }
  const newEntry = currentEntry.id == null;
  if (newEntry) addPersonalInputs(container);
  $('#edit-entry').hidden = editMode;
  $('#edit-actions').hidden = !editMode;
  $('#trash-entry').hidden = newEntry;
  for (const selector of ['#sources-details', '#pathology-notice', '.relation-panel']) {
    document.querySelectorAll(selector).forEach((panel) => { panel.hidden = newEntry ||
      (panel.id === 'pathology-notice' && !['pathologies', 'prenoms'].includes(currentDictionary.id)); });
  }
}
$('#edit-entry').addEventListener('click', () => { editMode = true; renderEntry(); });
$('#add-entry').addEventListener('click', async () => {
  const dictionaryId = currentDictionary.id;
  const button = $('#add-entry');
  button.disabled = true;
  try {
    const fields = await rpc('newEntryFields', { dictionaryId });
    if (currentDictionary?.id !== dictionaryId || $('#dictionary-screen').hidden) return;
    pushRoute();
    ++entryLoad;
    currentEntry = { id: null, title: '' };
    currentFields = fields;
    currentOutgoing = [];
    editMode = true;
    showScreen('entry-screen');
    renderEntry();
    statusMessage($('#entry-message'), '');
    document.querySelector('[data-edit-title]').focus();
  } catch (error) {
    statusMessage($('#dictionary-message'), error.message, true);
  } finally { button.disabled = false; }
});
$('#cancel-edit').addEventListener('click', async () => {
  if (currentEntry?.id == null) { back(); return; }
  editMode = false;
  const data = await rpc('entry', { dictionaryId: currentDictionary.id, entryId: currentEntry.id });
  currentEntry = data.entry;
  currentFields = data.fields;
  renderEntry();
});
$('#save-edit').addEventListener('click', async () => {
  const button = $('#save-edit'); button.disabled = true;
  try {
    let changed = false;
    const titleInput = document.querySelector('[data-edit-title]');
    if (currentEntry.id == null) {
      const dictionaryId = currentDictionary.id;
      const title = titleInput.value.trim();
      if (!title) throw new Error('L’intitulé ne peut pas être vide.');
      const values = Object.fromEntries([...document.querySelectorAll('.edit-field')]
        .filter((input) => input.value !== '').map((input) => [input.dataset.fieldKey, input.value]));
      await markDictionaryModified(dictionaryId);
      const entry = await rpc('createEntry', { dictionaryId, title, values,
        sources: collectPersonalInputs('Source'), relations: collectPersonalInputs('Relation') });
      await loadEntry(dictionaryId, entry.id, false);
      statusMessage($('#entry-message'), 'Fiche enregistrée dans ce dictionnaire.');
      return;
    }
    if (titleInput && titleInput.value !== String(currentEntry.title || '')) { await markDictionaryModified(currentDictionary.id); await rpc('editTitle', { dictionaryId: currentDictionary.id, entryId: currentEntry.id, title: titleInput.value }); changed = true; }
    for (const input of document.querySelectorAll('.edit-field')) {
      const field = currentFields.find((item) => String(item.field_key) === input.dataset.fieldKey);
      if (!field) continue;
      const original = typeof field.content === 'string' ? field.content : formatValue(field.content);
      if (input.value !== original) { await markDictionaryModified(currentDictionary.id); await rpc('editField', { dictionaryId: currentDictionary.id, entryId: currentEntry.id, fieldKey: input.dataset.fieldKey, value: input.value }); changed = true; }
    }
    const data = await rpc('entry', { dictionaryId: currentDictionary.id, entryId: currentEntry.id });
    if (changed) await markDictionaryModified(currentDictionary.id);
    currentEntry=data.entry; currentFields=data.fields; editMode=false; renderEntry();
    statusMessage($('#entry-message'), 'Modifications enregistrées dans cette SQLite locale.');
  } catch (error) { statusMessage($('#entry-message'), 'Enregistrement incomplet ou refusé : ' + error.message, true); }
  finally { button.disabled = false; }
});

$('#trash-entry').addEventListener('click', async () => {
  const button = $('#trash-entry');
  const dictionaryId = currentDictionary.id;
  const entryId = currentEntry.id;
  const title = currentEntry.title;
  button.disabled = true;
  try {
    const [outgoing, incoming] = await Promise.all([
      rpc('outgoing', { dictionaryId, entryId }),
      rpc('incoming', { dictionaryId, entryId })
    ]);
    if (currentEntry?.id !== entryId || currentDictionary?.id !== dictionaryId || !editMode) return;
    const incomplete = installed.length < DICTIONARIES.length
      ? ' Des relations entrantes peuvent aussi se trouver dans les dictionnaires absents.' : '';
    const confirmed = confirm('Placer « ' + title + ' » dans la corbeille ? ' +
      outgoing.length + ' relation(s) sortante(s) et ' + incoming.length +
      ' relation(s) entrante(s) détectée(s). Les références seront conservées et la fiche pourra être restaurée.' + incomplete);
    if (!confirmed) return;
    await markDictionaryModified(dictionaryId);
    await rpc('trashEntry', { dictionaryId, entryId });
    editMode = false;
    back();
  } catch (error) {
    statusMessage($('#entry-message'), error.message, true);
  } finally { button.disabled = false; }
});

function renderTrash(dictionary) {
  const details = el('details', 'pocket-panel');
  const body = el('div');
  details.append(el('summary', '', 'Corbeille'), body);
  details.addEventListener('toggle', async () => {
    if (!details.open) return;
    const refresh = async () => {
      const rows = await rpc('trashList', { dictionaryId: dictionary.id });
      body.replaceChildren();
      if (!rows.length) body.append(el('p', 'pocket-muted', 'Corbeille vide.'));
      for (const row of rows) {
        const item = el('div', 'trash-row');
        const restore = el('button', 'pocket-secondary', 'Restaurer');
        restore.type = 'button';
        restore.addEventListener('click', async () => {
          restore.disabled = true;
          try {
            await markDictionaryModified(dictionary.id);
            await rpc('restoreEntry', { dictionaryId: dictionary.id, entryId: row.id });
            await refresh();
          } catch (error) {
            statusMessage($('#install-message'), error.message, true);
            restore.disabled = false;
          }
        });
        item.append(el('span', '', row.title), restore);
        body.append(item);
      }
    };
    try { await refresh(); }
    catch (error) { body.replaceChildren(el('p', 'pocket-message error', error.message)); }
  });
  return details;
}

async function showManage(targetId = null) {
  currentDictionary = targetId ? DICTIONARIES.find((d) => d.id === targetId) : currentDictionary;
  showScreen('manage-screen');
  await renderInstallList();
}
function renderMergeHistory(dictionaryId) {
  const panel = el('details', 'pocket-panel');
  const body = el('div', 'pocket-muted');
  panel.append(el('summary', '', 'Historique des fusions'), body);
  panel.addEventListener('toggle', async () => {
    if (!panel.open) return;
    try {
      const rows = await rpc('mergeHistory', {dictionaryId});
      body.replaceChildren();
      if (!rows.length) body.append(el('p', '', 'Aucune fusion enregistrée.'));
      for (const row of rows) {
        const stats = JSON.parse(row.stats);
        const item = el('details');
        item.append(el('summary', '', new Date(row.merged_at).toLocaleString('fr-FR') + ' · ' +
          stats.titles + ' intitulé(s), ' + stats.fields + ' rubrique(s)'),
          el('p', 'merge-value', 'SHA-256 sauvegarde · ' + row.backup_sha256),
          el('p', 'merge-value', 'SHA-256 import · ' + row.incoming_sha256),
          el('p', 'merge-value', 'SHA-256 référence · ' + (row.origin_sha256 || 'indisponible')),
          el('p', '', stats.kept + ' choix local(aux) · ' + stats.deferred + ' décision(s) reportée(s).'),
        el('p', '', stats.trashed + ' fiche(s) mise(s) à la corbeille · ' + stats.restored + ' fiche(s) restaurée(s).'));
        body.append(item);
      }
    } catch (error) { body.textContent = error.message; }
  });
  return panel;
}

async function restoreIndividualBackup(dictionaryId, file) {
  if (installationBusy || exportBusy || comparisonBusy) return;
  installationBusy = true;
  const message = $('#restore-message');
  try {
    statusMessage(message, 'Validation de la sauvegarde SQLite…');
    const status = await rpc('restoreIndividualBackup', {dictionaryId, file},
      ({done, total}) => statusMessage(message, 'Restauration · ' + (total ? Math.floor(100 * done / total) + ' %' : formatBytes(done))));
    const labels = {restored: 'sauvegarde restaurée', installed: 'dictionnaire déjà installé', interrupted: 'installation partielle existante'};
    statusMessage(message, labelFor(dictionaryId) + ' · ' + labels[status]);
  } catch (error) { statusMessage(message, error.message, true); }
  finally { installationBusy = false; await renderInstallList(); }
}

function renderInstallRow(dictionary, record) {
  const row = el('div', 'install-row');
  const details = el('div');
  details.append(el('strong', '', dictionary.label));
  details.append(el('small', '', dictionary.entries.toLocaleString('fr-FR') + ' entrées · archive ' + formatBytes(dictionary.archiveBytes) + ' · SQLite ' + formatBytes(dictionary.sqliteBytes)));
  if (dictionary.downloadUrl) {
    const downloadLabel = dictionary.releaseUrl ? 'Ouvrir la release de ' : 'Télécharger ';
    const download = el('a', 'pocket-link', downloadLabel + dictionary.label);
    download.href = dictionary.releaseUrl || dictionary.downloadUrl;
    download.target = '_blank';
    download.rel = 'noopener noreferrer';
    details.append(download);
  }
  details.append(el('small', '', record ? (record.modified ? 'Disponible · modifié localement' : 'Disponible') + ' • ' + formatBytes(record.bytes) : (partialInstallations.has(dictionary.id) ? 'Installation interrompue · reprenable' : 'Non installé')));
  if (record && record.sqliteSha256 !== dictionary.sqliteSha256) {
    details.append(el('small', '', 'Version précédente conservée sur cet appareil.'));
  }
  const button = el('button', record ? 'pocket-secondary' : 'pocket-primary', record ? 'Ouvrir' : (partialInstallations.has(dictionary.id) ? 'Reprendre' : 'Installer'));
  button.type = 'button';
  button.addEventListener('click', () => {
    if (record) { pushRoute(); void openDictionary(dictionary.id); return; }
    if (installationBusy) return;
    installTarget = dictionary.id;
    $('#dictionary-file').value = '';
    $('#dictionary-file').click();
  });
  if (dictionary.id === 'resolutions' && record) {
    const audit = el('button', 'pocket-secondary', 'Analyser la taille SQLite');
    audit.type = 'button';
    audit.addEventListener('click', async () => {
      audit.disabled = true;
      try {
        const report = await rpc('sizeReport', {dictionaryId: dictionary.id});
        const lines = ['Taille SQLite : ' + formatBytes(report.pageSize * report.pageCount),
          'Pages libres : ' + formatBytes(report.pageSize * report.freePages),
          ...report.objects.map(x => x.name + ' : ' + formatBytes(x.bytes))];
        if (report.metadata?.length) lines.push('Métadonnées les plus lourdes :', ...report.metadata.map(x=>x.key+' : '+formatBytes(x.bytes)));
        if (report.metadataError) lines.push(report.metadataError);
        if (report.error) lines.push('Détail des tables indisponible : ' + report.error);
        statusMessage($('#install-message'), lines.join(' | '));
      } catch(e) { statusMessage($('#install-message'), e.message, true); }
      finally { audit.disabled = false; }
    });
    details.append(audit);
  }
  if (record) details.append(renderTrash(dictionary), renderMergeHistory(dictionary.id));
  const actions = el('div', 'install-actions');
  actions.append(button);
  if (record) {
    const exportButton = el('button', 'pocket-secondary', 'Exporter ce dictionnaire');
    exportButton.type = 'button';
    exportButton.addEventListener('click', () => void prepareExport(dictionary.id));
    const rawExportButton = el('button', 'pocket-secondary', 'Exporter la SQLite brute');
    rawExportButton.type = 'button';
    rawExportButton.addEventListener('click', () => void prepareExport(dictionary.id, { raw: true }));
    const compareButton = el('button', 'pocket-secondary', 'Comparer une SQLite');
    compareButton.type = 'button';
    compareButton.addEventListener('click', () => {
      if (comparisonBusy || installationBusy || exportBusy) return;
      comparisonTarget = dictionary.id;
      const input = $('#comparison-file');
      input.value = '';
      input.click();
    });
    actions.append(exportButton, rawExportButton, compareButton);
  } else if (!partialInstallations.has(dictionary.id)) {
    const restore = el('button', 'pocket-secondary', 'Restaurer une SQLite ou Zstandard');
    restore.type = 'button';
    restore.addEventListener('click', () => chooseLocalSQLite(file => restoreIndividualBackup(dictionary.id, file), {compressed: true}));
    actions.append(restore);
  }
  if (record || partialInstallations.has(dictionary.id)) {
    const remove = el('button', 'pocket-secondary delete-dictionary', 'Désinstaller ce dictionnaire');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (editMode || installationBusy || exportBusy || comparisonBusy || document.querySelector('.install-row button:disabled')) return;
      if (!confirm('Supprimer les données locales de « ' + dictionary.label + ' » ? Les modifications personnelles de ce dictionnaire seront perdues. Les autres dictionnaires et les originaux GitHub seront conservés.')) return;
      const buttons = [...document.querySelectorAll('.install-row button')];
      buttons.forEach(b => b.disabled = true);
      try {
        const deletion = await rpc('deleteDictionary', {dictionaryId:dictionary.id});
        const db = await idb;
        await new Promise((resolve,reject) => {
          const tx = db.transaction('dictionaries','readwrite');
          tx.objectStore('dictionaries').delete(dictionary.id);
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error || new Error('Suppression du registre interrompue.'));
        });
        if (currentDictionary?.id === dictionary.id) { currentDictionary = null; currentEntry = null; currentFields = []; routeStack = []; }
        statusMessage($('#install-message'), dictionary.label + ' : données locales supprimées. Fichiers OPFS supprimés : ' + formatBytes(deletion.removedBytes) + ' (volume logique, hors surcoût du navigateur).');
      } catch(error) {
        statusMessage($('#install-message'), 'Suppression incomplète : ' + error.message, true);
      } finally {
        buttons.forEach(b => b.disabled = false);
        await renderInstallList();
      }
    });
    actions.append(remove);
  }
  row.append(details, actions);
  return row;
}
async function renderInstallList() {
  try { installed = await listVerifiedInstalled(); } catch { installed = []; }
  $('#install-list').replaceChildren(...DICTIONARIES.map((d) => renderInstallRow(d, installed.find((r) => r.id === d.id))));
  try {
    const estimate = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    $('#storage-estimate').textContent = 'Volume décompressé total : ' + formatBytes(TOTAL_SQLITE_BYTES) + ' • archives : ' + formatBytes(TOTAL_ARCHIVE_BYTES) + '. Espace utilisé estimé : ' + formatBytes(estimate?.usage || 0) + ' / ' + formatBytes(estimate?.quota || 0) + '. Stockage persistant accordé : ' + (persisted ? 'oui' : 'non confirmé') + '.';
  } catch { $('#storage-estimate').textContent = 'Volume total estimé : ' + formatBytes(TOTAL_SQLITE_BYTES) + ' décompressés.'; }
  renderDictionarySections();
}

function getRoot() {
  if (!navigator.storage?.getDirectory) throw new Error('OPFS non pris en charge ici.');
  return navigator.storage.getDirectory();
}
async function prefixMatches(sourceFile, targetFile, count) {
  const chunk = 1024 * 1024;
  for (let offset = 0; offset < count; offset += chunk) {
    const end = Math.min(count, offset + chunk);
    const [a, b] = await Promise.all([sourceFile.slice(offset, end).arrayBuffer(), targetFile.slice(offset, end).arrayBuffer()]);
    const aa = new Uint8Array(a), bb = new Uint8Array(b);
    if (aa.length !== bb.length || aa.some((byte, i) => byte !== bb[i])) return false;
  }
  return true;
}
function updateProgress(done, total, label) {
  const progress = $('#install-progress'); progress.hidden = false;
  progress.value = total ? Math.min(100, Math.floor(done / total * 100)) : 0;
  statusMessage($('#install-message'), label + ' · ' + formatBytes(done) + ' / ' + formatBytes(total));
}
async function installSelectedFile(file, dictionaryId) {
  const dictionary = DICTIONARIES.find((d) => d.id === dictionaryId);
  if (!dictionary) throw new Error('Sélectionnez d’abord le dictionnaire cible.');
  const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const compressed = signature.length === 4 && signature[0] === 0x28 && signature[1] === 0xb5 && signature[2] === 0x2f && signature[3] === 0xfd;
  const expectedSourceBytes = compressed ? dictionary.archiveBytes : dictionary.sqliteBytes;
  const expectedSourceSha = compressed ? dictionary.archiveSha256 : dictionary.sqliteSha256;
  if (file.size !== expectedSourceBytes) throw new Error('Taille du fichier non conforme au manifeste de ' + dictionary.label + ' : ' + file.size + ' octets reçus, ' + expectedSourceBytes + ' attendus (' + (compressed ? 'Zstandard' : 'SQLite') + ').');
  const fileName = 'climat-v5-ios-preview-dict-' + (dictionaryId === 'resolutions' ? 'resolutions-pocket-v1' : dictionaryId) + '.sqlite';
  const root = await getRoot();
  if (installed.some((x) => x.id === dictionaryId)) throw new Error('Ce dictionnaire est déjà disponible et ne sera pas remplacé.');
  let existing = null, resumeBytes = 0;
  try {
    const handle = await root.getFileHandle(fileName);
    existing = await handle.getFile();
    resumeBytes = existing.size;
    if (resumeBytes > dictionary.sqliteBytes) throw new Error('Le fichier local dépasse la taille SQLite attendue; il est conservé pour inspection.');
    if (resumeBytes && !compressed && !(await prefixMatches(file, existing, resumeBytes))) {
      throw new Error('Le fichier choisi diffère du début de l’installation interrompue. Le fichier local est conservé.');
    }
  } catch (error) { if (error.name !== 'NotFoundError') throw error; }
  if (resumeBytes && !compressed && !(await prefixMatches(file, existing, resumeBytes))) throw new Error('La reprise ne correspond pas au fichier local déjà écrit.');
  const writer = new OpfsSyncWriter();
  // Count bytes in the decoded input stream from zero. The writer itself starts
  // at resumeBytes; mixing the file position with the stream offset duplicates
  // the prior partial output in the final size (e.g. exactly 2x after retry).
  let outputBytes = 0;
  let inputBytes = 0;
  let inputHash = sha256.create();
  let sqliteHash = sha256.create();
  const header = createSQLiteHeaderValidator();
  let opened = false;
  let validatedOutput = false;
  let phase = 'Ouverture de l’espace de stockage';
  let lastUi = 0;
  const compareAndWrite = async (chunk) => {
    sqliteHash.update(chunk);
    header.push(chunk);
    const start = outputBytes;
    const end = start + chunk.byteLength;
    if (start < resumeBytes) {
      const prefixEnd = Math.min(end, resumeBytes);
      const expectedPrefix = new Uint8Array(await existing.slice(start, prefixEnd).arrayBuffer());
      const fromChunk = chunk.subarray(0, prefixEnd - start);
      if (expectedPrefix.length !== fromChunk.length || expectedPrefix.some((byte, i) => byte !== fromChunk[i])) throw new Error('La reprise ne correspond plus au contenu partiellement installé.');
    }
    if (end > dictionary.sqliteBytes) throw new Error('La décompression dépasse la taille attendue.');
    if (end > resumeBytes) {
      const skip = Math.max(0, resumeBytes - start);
      await writer.write(chunk.subarray(skip));
    }
    outputBytes = end;
    if (Date.now() - lastUi > 250) {
      updateProgress(outputBytes, dictionary.sqliteBytes, compressed ? 'Décompression et installation' : 'Installation du fichier SQLite');
      lastUi = Date.now();
    }
  };
  try {
    const openedInfo = await writer.open(fileName, { resume: resumeBytes > 0 });
    opened = true;
    if (Number(openedInfo.positionBytes) !== resumeBytes) throw new Error('La position OPFS de reprise ne correspond pas à la taille du fichier.');
    phase = 'Écriture de la SQLite';
    if (compressed) {
      await pumpZstdFile(file, {
        onInputChunk(bytes) {
          inputHash.update(bytes); inputBytes += bytes.byteLength;
          if (inputBytes === bytes.byteLength && !(bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd)) throw new Error('Signature Zstandard invalide.');
        },
        onOutputChunk: compareAndWrite
      });
    } else {
      const block = 4 * 1024 * 1024;
      for (let offset = 0; offset < file.size; offset += block) {
        const bytes = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + block)).arrayBuffer());
        inputHash.update(bytes); inputBytes += bytes.byteLength;
        await compareAndWrite(bytes);
      }
    }
    const inputHashActual = bytesToHex(inputHash.digest());
    if (inputBytes !== expectedSourceBytes || inputHashActual !== expectedSourceSha) {
      throw new Error(dictionary.label + ' · étape archive : taille attendue ' + expectedSourceBytes + ' octets, obtenue ' + inputBytes +
        ' ; SHA-256 attendue ' + expectedSourceSha + ', calculée ' + inputHashActual + '.');
    }
    const sqliteHashActual = bytesToHex(sqliteHash.digest());
    if (outputBytes !== dictionary.sqliteBytes || sqliteHashActual !== dictionary.sqliteSha256) {
      throw new Error(dictionary.label + ' · étape SQLite décompressée : taille attendue ' + dictionary.sqliteBytes + ' octets, obtenue ' + outputBytes +
        ' ; SHA-256 attendue ' + dictionary.sqliteSha256 + ', calculée ' + sqliteHashActual + '.');
    }
    if (!header.valid) throw new Error(dictionary.label + ' · étape signature SQLite : en-tête SQLite invalide.');
    validatedOutput = true;
    await writer.close(); opened = false;
    phase = 'Validation SQLite';
    const validation = await rpc('verifyInstall', { dictionaryId });
    if (validation.entryCount !== dictionary.entries) throw new Error('Effectif SQLite inattendu.');
    await rpc('close');
    phase = 'Enregistrement de l’installation';
    await insertInstallRecord({ id: dictionaryId, fileName, bytes: dictionary.sqliteBytes, sqliteSha256: dictionary.sqliteSha256, installedAt: new Date().toISOString(), modified: false });
    await rpc('releaseStagingCopy', { dictionaryId }).catch(error => console.warn('Copie temporaire conservée', error));
    installed = await listVerifiedInstalled();
    renderDictionarySections(); await renderInstallList();
    statusMessage($('#install-message'), dictionary.label + ' est installé et vérifié.');
  } catch (error) {
    if (opened) { try { await writer.abort(); } catch { /* preserve an interrupted write for safe recovery */ } }
    // Remove only a newly-created, uninstalled file rejected by validation.
    // Existing OPFS files and any hash-validated SQLite are never removed here.
    await discardRejectedNewInstall(root, fileName, {
      existedBefore: Boolean(existing),
      verifiedOutput: validatedOutput,
      installedRecord: installed.some((x) => x.id === dictionaryId),
      onCleanupError: (cleanupError) => console.warn('Nettoyage du SQLite temporaire impossible', cleanupError)
    });
    $('#install-progress').hidden = true;
    throw new Error(dictionary.label + ' · ' + phase + ' · ' + error.message, { cause: error });
  }
}
$('#dictionary-file').addEventListener('change', async () => {
  const file = $('#dictionary-file').files?.[0];
  if (!file || !installTarget || installationBusy || exportBusy || comparisonBusy) return;
  installationBusy = true;
  $('#install-all').disabled = true;
  const target = installTarget; installTarget = null;
  const buttons = document.querySelectorAll('.install-row button'); buttons.forEach((button) => { button.disabled = true; });
  try {
    await rpc('releaseStagingCopy').catch(error => console.warn('Copie temporaire conservée', error));
    await installSelectedFile(file, target);
  } catch (error) {
    statusMessage($('#install-message'), 'Installation interrompue ou refusée : ' + error.message, true);
  } finally {
    installationBusy = false;
    $('#install-all').disabled = false;
    buttons.forEach((button) => { button.disabled = false; });
    await renderInstallList();
  }
});

async function verifyArchiveDigest(file, dictionary) {
  const digest = sha256.create();
  const reader = file.stream().getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      digest.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (bytesToHex(digest.digest()) !== dictionary.archiveSha256) {
    throw new Error('SHA-256 incorrecte pour ' + dictionary.label + '.');
  }
}

async function installOfficialGroup(file) {
  const progress = $('#group-progress');
  const message = $('#group-message');
  const cancel = $('#cancel-install-all');
  installationBusy = true;
  stopGroupInstallation = false;
  $('#install-all').disabled = true;
  cancel.hidden = false;
  progress.hidden = false;
  progress.value = 0;
  let bundle;
  let done = 0;
  try {
    statusMessage(message, 'Lecture du manifeste du paquet officiel…');
    bundle = await openOfficialPackage(file);
    installed = await listVerifiedInstalled();
    const available = new Set(installed.map((record) => record.id));
    const remaining = DICTIONARIES.filter((dictionary) => !available.has(dictionary.id));
    done = available.size;
    progress.value = done;
    // A verified, previously installed dictionary counts toward progress.
    for (const dictionary of remaining) {
      if (stopGroupInstallation) break;
      statusMessage(message, 'Vérification de l’archive ' + dictionary.label + '…');
      await verifyArchiveDigest(await bundle.readMember(dictionary), dictionary);
    }
    const estimate = await navigator.storage?.estimate?.();
    const required = remaining.reduce((total, dictionary) => total + dictionary.sqliteBytes, 0)
      + Math.max(0, ...remaining.map((dictionary) => dictionary.sqliteBytes));
    if (!stopGroupInstallation && estimate?.quota && required > estimate.quota - estimate.usage) {
      throw new Error('Espace disponible estimé insuffisant pour l’installation et la copie de travail SQLite.');
    }
    for (const dictionary of remaining) {
      if (stopGroupInstallation) break;
      statusMessage(message, done + ' / ' + DICTIONARIES.length + ' disponibles · ' + dictionary.label);
      const archive = await bundle.readMember(dictionary);
      await installSelectedFile(archive, dictionary.id);
      done++;
      progress.value = done;
    }
    statusMessage(message, done === DICTIONARIES.length ? 'Les neuf dictionnaires sont disponibles.' :
      'Installation interrompue · ' + done + ' / ' + DICTIONARIES.length + ' disponibles. Rouvrez ce paquet pour reprendre.');
  } catch (error) {
    statusMessage(message, done + ' / ' + DICTIONARIES.length + ' disponibles · ' + error.message, true);
  } finally {
    try {
      await bundle?.close();
    } finally {
      installationBusy = false;
      $('#install-all').disabled = false;
      cancel.hidden = true;
      $('#install-progress').hidden = true;
      await renderInstallList();
    }
  }
}

$('#install-all').addEventListener('click', () => {
  if (installationBusy) return;
  const input = $('#official-package');
  input.value = '';
  input.click();
});
$('#official-package').addEventListener('change', () => {
  const file = $('#official-package').files?.[0];
  if (file && !installationBusy && !exportBusy && !comparisonBusy) void installOfficialGroup(file);
});
$('#cancel-install-all').addEventListener('click', () => { stopGroupInstallation = true; });

$('#restore-backup').addEventListener('click', () => {
  if (installationBusy || exportBusy || comparisonBusy) return;
  const input = $('#backup-to-restore');
  input.value = '';
  input.click();
});
$('#backup-to-restore').addEventListener('change', async () => {
  const file = $('#backup-to-restore').files?.[0];
  if (!file || installationBusy || exportBusy || comparisonBusy) return;
  const message = $('#restore-message');
  installationBusy = true;
  try {
    statusMessage(message, 'Validation de la sauvegarde ZIP…');
    const results = await rpc('restorePersonalBackup', { file }, ({ label, done, total }) => {
      statusMessage(message, 'Restauration · ' + labelFor(label) + ' · ' + Math.floor(100 * done / total) + ' %');
    });
    const label = { restored: 'restauré', installed: 'déjà installé', interrupted: 'installation partielle existante', error: 'erreur' };
    statusMessage(message, results.map((item) =>
      labelFor(item.id) + ' · ' + label[item.status] + (item.message ? ' (' + item.message + ')' : '')
    ).join(' | '), results.some((item) => item.status === 'error'));
  } catch (error) {
    statusMessage(message, 'Restauration interrompue · ' + error.message, true);
  } finally {
    installationBusy = false;
    await renderInstallList();
  }
});

let comparisonTarget;
let comparisonBusy = false;
const comparisonLabels = {
  identical: 'Fiches identiques', newEntry: 'Nouvelles fiches', enriched: 'Fiches enrichies',
  different: 'Contenus différents à vérifier', localOnly: 'Fiches présentes sur cet appareil',
  incomingDeletion: 'Suppressions signalées par le fichier', localDeletion: 'Suppressions locales',
  identityConflict: 'Conflits d’identifiant'
};

const comparisonProgress = ({label, done, total}) =>
  statusMessage($('#comparison-message'), total ? label + ' · ' + Math.floor(100 * done / total) + ' %' : label);

function chooseLocalSQLite(onFile, { compressed = false } = {}) {
  const input = el('input');
  input.type = 'file';
  input.accept = '.sqlite,.sqlite3,.db,application/vnd.sqlite3' + (compressed ? ',.zst' : '');
  input.hidden = true;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.remove();
    if (file) void onFile(file);
  }, {once: true});
  input.addEventListener('cancel', () => input.remove(), {once: true});
  document.body.append(input);
  input.click();
}

function mergeActionList(actions, selections, verifiedReference) {
  const wrapper = el('div');
  const list = el('div');
  const pageSize = 25;
  let page = 0;
  const previous = el('button', 'pocket-secondary', 'Précédent');
  const next = el('button', 'pocket-secondary', 'Suivant');
  const index = el('span', 'pocket-muted');
  const showPage = () => {
    list.replaceChildren();
    for (const action of actions.slice(page * pageSize, (page + 1) * pageSize)) {
      const row = el('details', 'pocket-panel');
      row.append(el('summary', '', action.title + ' · ' + action.label));
      if (action.associationsDiffer) row.append(el('p', 'pocket-muted', 'Les sources ou relations diffèrent. Le choix applique uniquement le texte.'));
      const versions = [['Votre version', action.local], ['Version importée', action.incoming]];
      if (verifiedReference) versions.push(['Référence officielle', action.reference]);
      for (const [label, value] of versions) {
        const text = value === undefined ? 'Valeur absente' : value === null ? 'Valeur NULL' : value === '' ? 'Texte vide' : value;
        row.append(el('h3', '', label), el('p', 'merge-value', text));
      }
      const select = el('select');
      select.setAttribute('aria-label', 'Choix pour ' + action.title + ' · ' + action.label);
      const choices = [
        ['default', action.kind === 'automatic' ? 'Suivre la décision groupée' : 'Reporter la décision'],
        ['local', 'Conserver ma version'], ['incoming', 'Utiliser la version importée'],
        ['manual', 'Fusionner manuellement'], ['defer', 'Reporter explicitement']
      ];
      for (const [value, label] of choices) {
        const option = el('option', '', label);
        option.value = value;
        select.append(option);
      }
      const textarea = el('textarea', 'merge-edit');
      textarea.setAttribute('aria-label', 'Texte retenu après fusion manuelle');
      const selected = selections.get(action.id);
      select.value = selected?.choice ?? 'default';
      textarea.value = selected?.value ?? action.local ?? '';
      const remember = () => {
        textarea.hidden = select.value !== 'manual';
        if (select.value === 'default') selections.delete(action.id);
        else selections.set(action.id, {id: action.id, choice: select.value, value: textarea.value});
      };
      select.addEventListener('change', remember);
      textarea.addEventListener('input', remember);
      remember();
      row.append(select, textarea);
      list.append(row);
    }
    previous.disabled = page === 0;
    next.disabled = (page + 1) * pageSize >= actions.length;
    index.textContent = actions.length ? (page + 1) + ' / ' + Math.ceil(actions.length / pageSize) : '';
  };
  previous.type = next.type = 'button';
  previous.addEventListener('click', () => { page--; showPage(); });
  next.addEventListener('click', () => { page++; showPage(); });
  wrapper.append(list);
  if (actions.length > pageSize) wrapper.append(previous, index, next);
  showPage();
  return wrapper;
}

async function clearMergeBackup() {
  const backup = temporaryMergeBackup;
  if (!backup) return;
  await (await getRoot()).removeEntry(backup.fileName).catch(error => {
    if (error.name !== 'NotFoundError') throw error;
  });
  URL.revokeObjectURL(backup.url);
  temporaryMergeBackup = null;
}

let temporaryMergeBackup;

const compareZipButton = el('button', 'pocket-secondary', 'Comparer une sauvegarde ZIP');
compareZipButton.type = 'button';
$('#restore-backup').after(compareZipButton);
compareZipButton.addEventListener('click', () => {
  if (comparisonBusy || installationBusy || exportBusy) return;
  const input = el('input');
  input.type = 'file';
  input.accept = '.zip,application/zip';
  input.hidden = true;
  input.addEventListener('cancel', () => input.remove(), {once: true});
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file || comparisonBusy || installationBusy || exportBusy) return;
    comparisonBusy = true;
    const message = $('#comparison-message');
    const panel = $('#comparison-result');
    panel.hidden = true;
    panel.replaceChildren();
    try {
      await clearMergeBackup();
      statusMessage(message, 'Validation du ZIP…');
      const results = await rpc('compareBackupZip', {file}, comparisonProgress);
      panel.append(el('h2', '', 'Comparaison de la sauvegarde ZIP'));
      const close = el('button', 'pocket-secondary', 'Fermer la comparaison');
      close.type = 'button';
      close.addEventListener('click', () => { panel.hidden = true; panel.replaceChildren(); statusMessage(message, ''); });
      panel.append(close);
      for (const row of results) {
        const details = el('details', 'pocket-panel');
        details.append(el('summary', '', labelFor(row.id)));
        if (row.status === 'absent') details.append(el('p', '', 'Dictionnaire absent sur cet appareil.'));
        else if (row.status === 'error') details.append(el('p', 'pocket-message error', row.message));
        else {
          const list = el('ul');
          for (const [key, label] of Object.entries(comparisonLabels)) {
            list.append(el('li', '', label + ' · ' + (row.counts[key] ?? 0)));
          }
          details.append(list);
        }
        panel.append(details);
      }
      panel.hidden = false;
      statusMessage(message, 'Comparaison groupée terminée.', results.some(row => row.status === 'error'));
    } catch (error) { statusMessage(message, error.message, true); }
    finally { comparisonBusy = false; }
  }, {once: true});
  document.body.append(input);
  input.click();
});

function renderPersonalAdditions(entries, accepted) {
  const panel = el('details', 'pocket-panel');
  panel.append(el('summary', '', 'Nouvelles fiches personnelles · ' + entries.length));
  const selectAll = el('button', 'pocket-secondary', 'Tout sélectionner');
  const deselectAll = el('button', 'pocket-secondary', 'Tout désélectionner');
  selectAll.type = deselectAll.type = 'button';
  panel.append(selectAll, deselectAll);
  const checkboxes = [];
  for (const entry of entries) {
    const row = el('details', 'pocket-panel');
    row.append(el('summary', '', entry.title + ' · ' + entry.id));
    const label = el('label');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    label.append(checkbox, document.createTextNode(' Ajouter cette fiche'));
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) accepted.add(entry.uuid);
      else accepted.delete(entry.uuid);
    });
    checkboxes.push({checkbox, uuid:entry.uuid});
    row.append(label);
    row.addEventListener('toggle', () => {
      if (!row.open || row.dataset.loaded) return;
      row.dataset.loaded = 'true';
      for (const [field, content] of Object.entries(entry.values)) {
        row.append(el('h3', '', field), el('p', 'merge-value', content));
      }
      for (const source of entry.sources) row.append(el('p', 'merge-value', 'Source · ' + source.name));
      for (const relation of entry.relations) {
        row.append(el('p', 'merge-value', 'Relation · ' + labelFor(relation.targetDictionary) + ' · ' + relation.targetId + ' · ' + relation.type));
      }
    });
    panel.append(row);
  }
  const select = checked => {
    for (const {checkbox, uuid} of checkboxes) {
      checkbox.checked = checked;
      if (checked) accepted.add(uuid);
      else accepted.delete(uuid);
    }
  };
  selectAll.addEventListener('click', () => select(true));
  deselectAll.addEventListener('click', () => select(false));
  return panel;
}

function renderTextMerge(panel, dictionaryId, plan) {
  const selections = new Map();
  const accepted = new Set(plan.additions.map(entry => entry.uuid));
  const trashEntries = new Set();
  const result = el('section', 'pocket-panel');
  const compatible = plan.actions.filter(action => action.kind === 'automatic');
  const conflicts = plan.actions.filter(action => action.kind === 'conflict');
  result.append(el('h2', '', 'Fusion des textes et ajouts personnels'),
    el('p', '', compatible.length + ' changement(s) compatible(s) · ' + conflicts.length + ' arbitrage(s) · ' +
      plan.preserved + ' changement(s) local(aux) préservé(s) · ' + plan.unsupported + ' élément(s) hors du format texte.'),
    el('p', '', plan.additions.length + ' nouvelle(s) fiche(s) personnelle(s) compatible(s) · ' +
      plan.blocked + ' fiche(s) personnelle(s) à vérifier dans l’aperçu.'));
  panel.append(result);
  if (!plan.actions.length && !plan.additions.length && !plan.trashChanges.length) return;
  const additionsOnly = el('input');
  additionsOnly.type = 'checkbox';
  if (plan.additions.length) {
    const mode = el('label', 'pocket-muted');
    mode.append(additionsOnly, document.createTextNode(' Ajout uniquement'));
    result.append(mode, renderPersonalAdditions(plan.additions, accepted));
  }
  const textControls = el('div');
  result.append(textControls);
  additionsOnly.addEventListener('change', () => { textControls.hidden = additionsOnly.checked; });
  const bulk = el('label', 'pocket-muted');
  const accept = el('input');
  accept.type = 'checkbox';
  accept.checked = true;
  bulk.append(accept, document.createTextNode(' Accepter les changements compatibles'));
  if (compatible.length) textControls.append(bulk);
  for (const [label, actions] of [['Arbitrages', conflicts], ['Changements compatibles', compatible]]) {
    if (!actions.length) continue;
    const details = el('details', 'pocket-panel');
    details.append(el('summary', '', label), mergeActionList(actions, selections, plan.verifiedReference));
    textControls.append(details);
  }
  if (plan.trashChanges.length) {
    const details = el('details', 'pocket-panel');
    details.append(el('summary', '', 'Corbeille · ' + plan.trashChanges.length + ' changement(s) proposé(s)'));
    for (const entry of plan.trashChanges) {
      const row = el('div');
      const label = el('label');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      label.append(checkbox, document.createTextNode(
        (entry.trashed ? ' Placer dans la corbeille · ' : ' Restaurer le contenu local · ') + entry.title + ' (' + entry.entryId + ')'
      ));
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) trashEntries.add(entry.entryId);
        else trashEntries.delete(entry.entryId);
      });
      row.append(label);
      details.append(row);
    }
    textControls.append(details);
  }
  const controls = el('div', 'entry-actions');
  const prepare = el('button', 'pocket-secondary', 'Préparer la sauvegarde préalable');
  prepare.type = 'button';
  controls.append(prepare);
  result.append(controls);
  const message = $('#comparison-message');
  const handle = async task => {
    if (comparisonBusy || installationBusy || exportBusy) return;
    comparisonBusy = true;
    try { await task(); }
    catch (error) { statusMessage(message, error.message, true); }
    finally { comparisonBusy = false; }
  };
  prepare.addEventListener('click', () => void handle(async () => {
    await clearMergeBackup();
    const snapshot = await rpc('backupTextMerge', {token: plan.token}, comparisonProgress);
    const file = await (await (await getRoot()).getFileHandle(snapshot.fileName)).getFile();
    const url = URL.createObjectURL(file);
    temporaryMergeBackup = {...snapshot, url};
    const save = el('a', 'pocket-secondary', 'Enregistrer la sauvegarde');
    save.href = url;
    save.download = 'climat-avant-fusion-' + dictionaryId + '.sqlite';
    const apply = el('button', 'pocket-primary', 'Choisir la sauvegarde et appliquer la fusion');
    apply.type = 'button';
    apply.addEventListener('click', () => chooseLocalSQLite(backup => handle(async () => {
      if (!confirm('Appliquer les choix de fusion au dictionnaire ' + labelFor(dictionaryId) + ' ?')) return;
      const stats = await rpc('commitTextMerge', {
        token: plan.token, backup, selections: [...selections.values()], acceptCompatible: accept.checked,
        additions: [...accepted], additionsOnly: additionsOnly.checked, trashEntries: [...trashEntries]
      }, comparisonProgress);
      let warning = '';
      try { await markDictionaryModified(dictionaryId); }
      catch (error) { warning = ' · Registre local à actualiser · ' + error.message; }
      await clearMergeBackup();
      result.replaceChildren(el('h2', '', 'Fusion enregistrée'),
        el('p', '', stats.created + ' fiche(s) ajoutée(s) · ' + stats.titles + ' intitulé(s) · ' + stats.fields + ' rubrique(s) · ' +
          stats.kept + ' choix local(aux) · ' + stats.deferred + ' décision(s) reportée(s).'),
        el('p', '', stats.trashed + ' fiche(s) mise(s) à la corbeille · ' + stats.restored + ' fiche(s) restaurée(s).'));
      const report = el('button', 'pocket-secondary', 'Exporter le rapport');
      report.type = 'button';
      report.addEventListener('click', () => {
        const download = el('a');
        const url = URL.createObjectURL(new Blob([JSON.stringify({dictionaryId, ...stats}, null, 2)], {type:'application/json'}));
        download.href = url;
        download.download = 'climat-rapport-fusion-' + dictionaryId + '.json';
        download.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      result.append(report);
      statusMessage(message, 'Fusion terminée' + warning, Boolean(warning));
    })));
    controls.replaceChildren(save, apply);
    statusMessage(message, 'Enregistrez la sauvegarde dans Fichiers, puis sélectionnez ce même fichier pour appliquer vos choix.');
  }));
}

$('#comparison-file').addEventListener('change', async () => {
  const file = $('#comparison-file').files?.[0];
  const dictionaryId = comparisonTarget;
  comparisonTarget = null;
  if (!file || !dictionaryId || comparisonBusy || installationBusy || exportBusy) return;
  comparisonBusy = true;
  const message = $('#comparison-message');
  const panel = $('#comparison-result');
  panel.replaceChildren();
  panel.hidden = true;
  try {
    await clearMergeBackup();
    const report = await rpc('compareSQLite', { dictionaryId, file }, comparisonProgress);
    const close = el('button', 'pocket-secondary', 'Fermer la comparaison');
    close.type = 'button';
    close.addEventListener('click', async () => {
      if (comparisonBusy) return;
      try {
        await rpc('cancelTextMerge');
        await clearMergeBackup();
        panel.hidden = true;
        panel.replaceChildren();
        statusMessage(message, '');
      } catch (error) { statusMessage(message, error.message, true); }
    });
    const merge = el('button', 'pocket-secondary', 'Préparer une fusion avec la référence officielle');
    const manual = el('button', 'pocket-secondary', 'Arbitrer des textes sans référence');
    merge.type = manual.type = 'button';
    const prepareMerge = async reference => {
      if (comparisonBusy || installationBusy || exportBusy) return;
      comparisonBusy = true;
      try {
        statusMessage(message, 'Vérification de la référence et de la filiation déclarée…');
        const plan = await rpc('prepareTextMerge', {dictionaryId, file, reference}, comparisonProgress);
        merge.remove();
        manual.remove();
        renderTextMerge(panel, dictionaryId, plan);
        statusMessage(message, 'Plan de fusion prêt. Les différences de sources et relations existantes restent visibles dans l’aperçu.');
      } catch (error) { statusMessage(message, error.message, true); }
      finally { comparisonBusy = false; }
    };
    merge.addEventListener('click', () => chooseLocalSQLite(prepareMerge, {compressed: true}));
    manual.addEventListener('click', () => void prepareMerge(null));
    panel.append(el('h2', '', 'Comparaison · ' + labelFor(dictionaryId)),
      el('p', 'pocket-muted', 'Une fiche peut figurer dans plusieurs catégories. Pour fusionner des textes, sélectionnez ensuite la distribution officielle d’origine au format SQLite ou Zstandard.'),
      close, merge, manual);
    for (const [category, label] of Object.entries(comparisonLabels)) {
      const count = report.counts[category] || 0;
      const summary = label + ' · ' + count.toLocaleString('fr-FR');
      if (!count || category === 'identical') { panel.append(el('p', '', summary)); continue; }
      const details = el('details', 'pocket-panel');
      const list = el('ul');
      for (const entry of report.details[category]) {
        const description = entry.components.length ? ' · ' + entry.components.join(', ') : '';
        list.append(el('li', '', entry.title + ' (' + entry.id + ')' + description));
      }
      details.append(el('summary', '', summary), list);
      if (count > report.detailLimit) details.append(el('p', 'pocket-muted', report.detailLimit + ' premières fiches affichées.'));
      panel.append(details);
    }
    panel.hidden = false;
    statusMessage(message, 'Comparaison terminée.');
  } catch (error) {
    statusMessage(message, 'Comparaison interrompue · ' + error.message, true);
  } finally { comparisonBusy = false; }
});

let currentExport;
let exportBusy = false;

async function closeExport() {
  if (!currentExport) return;
  URL.revokeObjectURL(currentExport.url);
  await (await getRoot()).removeEntry(currentExport.storageName);
  currentExport = null;
  $('#export-result').replaceChildren();
}

async function prepareExport(dictionaryId = null, { raw = false } = {}) {
  if (exportBusy || installationBusy || comparisonBusy) return;
  const message = $('#export-message');
  const result = $('#export-result');
  const temporary = new Set();
  exportBusy = true;
  let root, writer;
  try {
    await closeExport();
    root = await getRoot();
    const records = (await listVerifiedInstalled()).filter((row) => !dictionaryId || row.id === dictionaryId);
    if (!records.length) throw new Error('Aucun dictionnaire installé à exporter.');
    const ids = new Set(records.map((row) => row.id));
    const missing = DICTIONARIES.filter((dictionary) => !ids.has(dictionary.id)).map((dictionary) => dictionary.id);
    const manifest = {
      format: BACKUP_FORMAT,
      createdAt: new Date().toISOString(),
      partial: missing.length > 0,
      missing,
      dictionaries: []
    };
    const zstd = Boolean(dictionaryId && !raw);
    const storageName = dictionaryId || raw ? null : 'climat-export-' + crypto.randomUUID() + '.zip';
    let zip;
    if (storageName) {
      temporary.add(storageName);
      writer = new OpfsSyncWriter();
      await writer.open(storageName);
      zip = new ZipWriter(new WritableStream({ write: (chunk) => writer.write(chunk) }), { useWebWorkers: false });
    }
    let snapshot;
    for (const [index, record] of records.entries()) {
      const prefix = (index + 1) + ' / ' + records.length + ' · ' + labelFor(record.id);
      statusMessage(message, prefix + ' · Préparation');
      snapshot = await rpc('exportSnapshot', { dictionaryId: record.id, zstd }, ({ label, done, total }) => {
        statusMessage(message, prefix + ' · ' + label + (total ? ' ' + Math.floor(100 * done / total) + ' %' : ''));
      });
      temporary.add(snapshot.fileName);
      if (zip) {
        const name = record.id + '.sqlite';
        const source = await (await root.getFileHandle(snapshot.fileName)).getFile();
        statusMessage(message, prefix + ' · Compression ZIP');
        await zip.add(name, new BlobReader(source), { level: 6 });
        manifest.dictionaries.push({
          id: record.id, file: name, bytes: snapshot.bytes, sha256: snapshot.sha256, originSha256: snapshot.originSha256
        });
        await root.removeEntry(snapshot.fileName);
        temporary.delete(snapshot.fileName);
      }
    }
    if (zip) {
      await zip.add('manifest.json', new TextReader(JSON.stringify(manifest, null, 2)), { level: 0 });
      await zip.close();
      await writer.close();
      writer = null;
    }
    const finalName = storageName || snapshot.fileName;
    const file = await (await root.getFileHandle(finalName)).getFile();
    const name = dictionaryId ? dictionaryId + (raw ? '.sqlite' : '-sauvegarde.sqlite.zst') : manifest.partial ? 'CliMat_V5_Sauvegarde_partielle.zip' : 'CliMat_V5_Sauvegarde.zip';
    const url = URL.createObjectURL(file);
    currentExport = { url, storageName: finalName };
    temporary.delete(finalName);
    const download = el('a', 'pocket-secondary', 'Enregistrer la sauvegarde');
    download.href = url;
    download.download = name;
    result.append(download);
    const shareFile = new File([file], name, { type: zstd ? 'application/zstd' : raw ? 'application/vnd.sqlite3' : 'application/zip' });
    if (navigator.canShare?.({ files: [shareFile] })) {
      const share = el('button', 'pocket-secondary', 'Partager');
      share.addEventListener('click', () => navigator.share({ files: [shareFile] }).catch((error) => {
        if (error.name !== 'AbortError') statusMessage(message, error.message, true);
      }));
      result.append(share);
    }
    const discard = el('button', 'pocket-secondary', 'Fermer et effacer la copie temporaire');
    discard.addEventListener('click', () => closeExport().then(() => statusMessage(message, '')).catch((error) => statusMessage(message, error.message, true)));
    result.append(discard);
    statusMessage(message, !dictionaryId && manifest.partial
      ? 'Sauvegarde partielle prête. Dictionnaires absents · ' + missing.map(labelFor).join(', ')
      : 'Sauvegarde prête · ' + formatBytes(file.size));
  } catch (error) {
    await writer?.abort().catch(() => {});
    statusMessage(message, 'Export interrompu · ' + error.message, true);
  } finally {
    await Promise.all([...temporary].map((name) => root.removeEntry(name).catch(() => {})));
    exportBusy = false;
  }
}
$('#export-all').addEventListener('click', () => void prepareExport());

const idb = installRecordsDb();
async function saveInstallRecord(record) {
  const db = await idb;
  await new Promise((resolve, reject) => {
    const tx = db.transaction('dictionaries', 'readwrite');
    tx.objectStore('dictionaries').put(record);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
  });
}

async function readInstallRecords() {
  const db = await idb;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dictionaries', 'readonly');
    const request = tx.objectStore('dictionaries').getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}
async function listVerifiedInstalled() {
  const [files, records] = await Promise.all([rpc('listInstalled'), readInstallRecords()]);
  const recordById = new Map(records.map((record) => [record.id, record]));
  const fileById = new Map(files.map((file) => [file.id, file]));
  partialInstallations = new Set();
  for (const dictionary of DICTIONARIES) {
    const file = fileById.get(dictionary.id);
    const record = recordById.get(dictionary.id);
    const version = record && installedDistribution(dictionary, record.sqliteSha256);
    if (file && (!version || record.fileName !== file.fileName || (!record.importKey && file.bytes < version.sqliteBytes))) {
      partialInstallations.add(dictionary.id);
    }
  }
  installed = DICTIONARIES.flatMap((dictionary) => {
    const file = fileById.get(dictionary.id);
    const record = recordById.get(dictionary.id);
    const version = record && installedDistribution(dictionary, record.sqliteSha256);
    if (!file || !version || record.fileName !== file.fileName || (!record.importKey && file.bytes < version.sqliteBytes)) return [];
    return [{ ...file, ...record, bytes: file.bytes }];
  });
  return installed;
}
async function markDictionaryModified(dictionaryId) {
  const record = (await readInstallRecords()).find((item) => item.id === dictionaryId);
  if (!record) throw new Error('Le registre local d’installation est introuvable; la modification est conservée dans la base mais sa trace n’a pas pu être actualisée.');
  await saveInstallRecord({ ...record, modified: true, lastEditedAt: new Date().toISOString() });
}

async function reloadNewVersion(button) {
  if (!navigator.onLine) { alert('Connectez-vous à Internet pour actualiser CliMat.'); return; }
  if (editMode || document.querySelector('.install-row button:disabled')) { alert('Terminez la modification ou l’installation en cours.'); return; }
  button.disabled = true;
  button.textContent = 'Actualisation…';
  try {
    const base = import.meta.env.BASE_URL || './';
    const url = new URL('pocket.html', new URL(base, location.href));
    url.searchParams.set('refresh', String(Date.now()));
    const response = await fetch(url, {cache:'no-store'});
    if (!response.ok) throw new Error('Serveur indisponible.');
    const registration = await navigator.serviceWorker?.getRegistration(base);
    if (registration) await registration.unregister();
    // Only application-shell caches; never touch OPFS or IndexedDB.
    if (typeof caches !== 'undefined') {
      for (const key of await caches.keys()) {
        if (key.startsWith('climat-v5-ios-pocket-')) await caches.delete(key);
      }
    }
    location.replace(url.href);
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Recharger la nouvelle version';
    alert('Actualisation impossible : ' + error.message);
  }
}
async function init() {
  const refreshButton = el('button', 'pocket-secondary', 'Recharger la nouvelle version');
  refreshButton.type = 'button';
  refreshButton.addEventListener('click', () => void reloadNewVersion(refreshButton));
  $('#storage-estimate').before(refreshButton);
  $('#version-label').textContent = 'CliMat V5 iOS · 5.0.0-preview.6 · ' + __CLIMAT_BUILD_COMMIT__;
  $('#offline-label').textContent = navigator.onLine ? 'En ligne' : 'Hors ligne';
  window.addEventListener('online', () => { $('#offline-label').textContent = 'En ligne'; });
  window.addEventListener('offline', () => { $('#offline-label').textContent = 'Hors ligne'; });
  $('#global-search').addEventListener('input', () => searchGlobal());
  await refreshInstalled();
  try {
    const base = import.meta.env.BASE_URL || './';
    await navigator.serviceWorker?.register(new URL('sw.js', new URL(base, location.href)), { scope: base, updateViaCache: 'none' });
    // The first navigation happens before the new worker can add COOP/COEP headers.
    // Reload once after it controls this page so SQLite WASM can use the isolated context.
    if (!crossOriginIsolated && navigator.serviceWorker && sessionStorage.getItem('climat-v5-ios-isolation-reload') !== '1') {
      sessionStorage.setItem('climat-v5-ios-isolation-reload', '1');
      if (navigator.serviceWorker.controller) location.reload();
      else navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    }
  } catch (error) { console.warn('Service worker non disponible', error); }
  if (!crossOriginIsolated) $('#global-search-hint').textContent = 'Le navigateur n’a pas activé les fonctionnalités SQLite isolées requises.';
}
void init();
