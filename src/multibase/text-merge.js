import { compareComponent } from './comparison.js';
import { dictionaryEntries } from './dictionary-diff.js';
import { editEntryTitle, editFieldValue, getEntryFields, validateDictionaryDatabase } from './sqlite-adapters.js';

export function writeExchangeOrigin(db, dictionaryId, sha256) {
  db.exec('DROP TABLE IF EXISTS climat_exchange_origin');
  db.exec('CREATE TABLE climat_exchange_origin (dictionary_id TEXT PRIMARY KEY, sha256 TEXT NOT NULL)');
  db.exec({sql: 'INSERT INTO climat_exchange_origin VALUES (?,?)', bind: [dictionaryId, sha256]});
}

export function readExchangeOrigin(db, dictionaryId) {
  if (!db.selectValue("SELECT 1 FROM sqlite_schema WHERE name='climat_exchange_origin' AND type='table'")) return null;
  const rows = db.selectArrays('SELECT dictionary_id,sha256 FROM climat_exchange_origin LIMIT 2');
  return rows.length === 1 && rows[0][0] === dictionaryId && /^[a-f0-9]{64}$/.test(rows[0][1]) ? rows[0][1] : null;
}

function textValue(row, json) {
  if (!row) return {kind: 'absent', fingerprint: 'absent'};
  if (!json) {
    const value = row.content;
    return { kind: value === null || value === '' ? 'empty' : 'present', fingerprint: 'text:' + JSON.stringify(value), value };
  }
  let value;
  try { value = JSON.parse(row.content_json); } catch { value = row.content_json; }
  return { kind: value === null || value === '' ? 'empty' : 'present', fingerprint: 'json:' + JSON.stringify(value), value };
}

function titleValue(title) {
  return { kind: 'present', fingerprint: 'title:' + title, value: title };
}

// The local installation and the incoming export must both identify the supplied,
// hash-verified documentary distribution before this planner is called.
export function planTextMerge(local, incoming, reference, dictionary, progress = () => {}) {
  const validations = [local, incoming, reference].map(db =>
    validateDictionaryDatabase(db, dictionary, { allowDifferentCount: true }));
  const [ours, theirs, base] = [local, incoming, reference].map((db, i) => dictionaryEntries(db, validations[i]));
  const labels = new Map(getEntryFields(local, dictionary).map(field => [String(field.field_key), field.label]));
  const json = validations[0].kind === 'pathologies';
  const actions = [];
  let preserved = 0;
  let unsupported = 0;
  let l = ours.next().value;
  let r = theirs.next().value;
  let examined = 0;
  for (const ancestor of base) {
    while (l && l.id < ancestor.id) l = ours.next().value;
    while (r && r.id < ancestor.id) r = theirs.next().value;
    if (++examined % 200 === 0) progress(examined, validations[2].entryCount);
    if (l?.id !== ancestor.id || r?.id !== ancestor.id || l.uuid || r.uuid || l.deleted || r.deleted) continue;

    const add = (field, localValue, incomingValue, baseline) => {
      if (localValue.fingerprint === incomingValue.fingerprint) return;
      if (incomingValue.fingerprint === baseline.fingerprint) { preserved++; return; }
      // A missing component can be an intentional deletion. Structured
      // Pathologies values are outside the text editor's lossless write path.
      if (incomingValue.kind === 'absent' || typeof incomingValue.value !== 'string' ||
          (localValue.kind !== 'absent' && localValue.value !== null && typeof localValue.value !== 'string')) {
        unsupported++;
        return;
      }
      const disposition = compareComponent({ local: localValue, incoming: incomingValue, reference: baseline, verifiedReference: true });
      const automatic = (disposition === 'update' || disposition === 'enrich') &&
        Boolean(incomingValue.value.trim()) && (field !== null || incomingValue.value.trim() === incomingValue.value) && localValue.fingerprint === baseline.fingerprint &&
        // An explicitly empty row is kept for review, even when it matches the baseline.
        localValue.kind !== 'empty';
      actions.push({
        id: actions.length, entryId: String(ancestor.id), title: l.title, field,
        label: field === null ? 'Intitulé' : labels.get(field),
        kind: automatic ? 'automatic' : 'conflict',
        local: localValue.value, incoming: incomingValue.value, reference: baseline.value
      });
    };
    add(null, titleValue(l.title), titleValue(r.title), titleValue(ancestor.title));
    for (const key of new Set([...l.fields.keys(), ...r.fields.keys()])) {
      if (!labels.has(key)) continue;
      add(key, textValue(l.fields.get(key), json), textValue(r.fields.get(key), json), textValue(ancestor.fields.get(key), json));
    }
  }
  progress(examined, validations[2].entryCount);
  return { actions, preserved, unsupported };
}

export function resolveTextMerge(plan, selections, acceptCompatible) {
  const choices = new Map(selections.map(({id, choice, value}) => [id, { choice, value }]));
  const writes = [];
  let deferred = 0;
  let kept = 0;
  for (const action of plan.actions) {
    const selected = choices.get(action.id) ?? {choice: action.kind === 'automatic' && acceptCompatible ? 'incoming' : 'defer'};
    if (selected.choice === 'defer') { deferred++; continue; }
    if (selected.choice === 'local') { kept++; continue; }
    if (selected.choice !== 'manual' && selected.choice !== 'incoming') throw new Error('Choix de fusion inconnu.');
    const value = selected.choice === 'manual' ? selected.value : action.incoming;
    if (typeof value !== 'string' || (action.field === null && !value.trim())) throw new Error('Une valeur sélectionnée est invalide.');
    if (value !== action.local) writes.push({ ...action, value });
  }
  return { writes, deferred, kept };
}

export function applyTextMerge(db, dictionary, selection, audit, checkRevision = () => {}) {
  db.exec('BEGIN IMMEDIATE');
  try {
    checkRevision();
    for (const patch of selection.writes) {
      const options = { inTransaction: true };
      if (patch.field === null) editEntryTitle(db, dictionary, patch.entryId, patch.value, options);
      else editFieldValue(db, dictionary, patch.entryId, patch.field, patch.value, options);
    }
    const result = {
      fields: selection.writes.filter(patch => patch.field !== null).length,
      titles: selection.writes.filter(patch => patch.field === null).length,
      deferred: selection.deferred,
      kept: selection.kept
    };
    db.exec(`CREATE TABLE IF NOT EXISTS climat_merge_history
      (id INTEGER PRIMARY KEY, merged_at TEXT NOT NULL, incoming_sha256 TEXT NOT NULL, backup_sha256 TEXT NOT NULL, origin_sha256 TEXT NOT NULL, stats TEXT NOT NULL)`);
    db.exec({ sql: 'INSERT INTO climat_merge_history(merged_at,incoming_sha256,backup_sha256,origin_sha256,stats) VALUES (?,?,?,?,?)',
      bind: [new Date().toISOString(), audit.incomingSha256, audit.backupSha256, audit.originSha256, JSON.stringify(result)] });
    db.exec('DELETE FROM climat_merge_history WHERE id NOT IN (SELECT id FROM climat_merge_history ORDER BY id DESC LIMIT 50)');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
