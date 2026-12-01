import { planPersonalAdditions } from './personal-additions.js';
import { compareComponent } from './comparison.js';
import { dictionaryEntries } from './dictionary-diff.js';
import { createPersonalEntry, editEntryTitle, editFieldValue, getDictionarySources, getEntryFields, getOutgoingRelations, setEntryTrashState, validateDictionaryDatabase } from './sqlite-adapters.js';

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

// A verified reference enables compatible changes. Without it, every
// changed text must be resolved explicitly.
export function planTextMerge(local, incoming, reference, dictionary, progress = () => {}) {
  const sources = reference ? [local, incoming, reference] : [local, incoming];
  const validations = sources.map(db => validateDictionaryDatabase(db, dictionary, { allowDifferentCount: true }));
  const [ours, theirs, base] = sources.map((db, i) => dictionaryEntries(db, validations[i]));
  const labels = new Map(getEntryFields(local, dictionary).map(field => [String(field.field_key), field.label]));
  const json = validations[0].kind === 'pathologies';
  const actions = [];
  const trashChanges = [];
  let preserved = 0;
  let unsupported = 0;
  let l = reference ? ours.next().value : null;
  let r = theirs.next().value;
  let examined = 0;
  const total = (validations[2] ?? validations[0]).entryCount;
  for (const anchor of base ?? ours) {
    if (reference) {
      while (l && l.id < anchor.id) l = ours.next().value;
    } else l = anchor;
    while (r && r.id < anchor.id) r = theirs.next().value;
    if (++examined % 200 === 0) progress(examined, total);
    if (l?.id !== anchor.id || r?.id !== anchor.id || l.uuid !== r.uuid ||
        (reference && l.uuid !== anchor.uuid)) continue;
    if (l.deleted || r.deleted) {
      if ((reference || l.uuid) && l.deleted !== r.deleted && (r.deleted || r.state === 'restored')) {
        trashChanges.push({entryId: String(l.id), title: l.title, trashed: r.deleted});
      }
      continue;
    }

    const first = actions.length;
    const add = (field, localValue, incomingValue, baseline) => {
      if (localValue.fingerprint === incomingValue.fingerprint) return;
      if (baseline && incomingValue.fingerprint === baseline.fingerprint) { preserved++; return; }
      // A missing component can be an intentional deletion. Structured
      // Pathologies values are outside the text editor's lossless write path.
      if (incomingValue.kind === 'absent' || typeof incomingValue.value !== 'string' ||
          (localValue.kind !== 'absent' && localValue.value !== null && typeof localValue.value !== 'string')) {
        unsupported++;
        return;
      }
      const disposition = compareComponent({
        local: localValue, incoming: incomingValue, reference: baseline, verifiedReference: Boolean(reference)
      });
      const automatic = (disposition === 'update' || disposition === 'enrich') &&
        Boolean(incomingValue.value.trim()) && (field !== null || incomingValue.value.trim() === incomingValue.value) &&
        localValue.fingerprint === baseline?.fingerprint &&
        // An explicitly empty row is kept for review, even when it matches the baseline.
        localValue.kind !== 'empty';
      actions.push({
        id: actions.length, entryId: String(anchor.id), title: l.title, field,
        label: field === null ? 'Intitulé' : labels.get(field),
        kind: automatic ? 'automatic' : 'conflict',
        local: localValue.value, incoming: incomingValue.value, reference: baseline?.value
      });
    };
    add(null, titleValue(l.title), titleValue(r.title), reference ? titleValue(anchor.title) : null);
    for (const key of new Set([...l.fields.keys(), ...r.fields.keys()])) {
      if (!labels.has(key)) continue;
      add(key, textValue(l.fields.get(key), json), textValue(r.fields.get(key), json),
        reference ? textValue(anchor.fields.get(key), json) : null);
    }
    const proposed = actions.slice(first).filter(action => action.kind === 'automatic');
    if (proposed.length) {
      const metadata = db => JSON.stringify([getDictionarySources(db, dictionary, anchor.id), getOutgoingRelations(db, dictionary, anchor.id)]);
      const originalMetadata = metadata(reference);
      if (metadata(local) !== originalMetadata || metadata(incoming) !== originalMetadata) {
        for (const action of proposed) {
          action.kind = 'conflict';
          action.associationsDiffer = true;
        }
      }
    }
  }
  progress(examined, total);
  const {additions, blocked} = planPersonalAdditions(local, incoming, dictionary,
    new Set(validations[0].tables), new Set(validations[1].tables));
  return { actions, preserved, unsupported, verifiedReference: Boolean(reference), additions, blocked, trashChanges };
}

export function resolveTextMerge(plan, selections, acceptCompatible, { additions = [], additionsOnly = false, trashEntries = [] } = {}) {
  const choices = new Map(selections.map(({id, choice, value}) => [id, { choice, value }]));
  const writes = [];
  let deferred = additionsOnly ? plan.actions.length : 0;
  let kept = 0;
  for (const action of additionsOnly ? [] : plan.actions) {
    const selected = choices.get(action.id) ?? {choice: action.kind === 'automatic' && acceptCompatible ? 'incoming' : 'defer'};
    if (selected.choice === 'defer') { deferred++; continue; }
    if (selected.choice === 'local') { kept++; continue; }
    if (selected.choice !== 'manual' && selected.choice !== 'incoming') throw new Error('Choix de fusion inconnu.');
    const value = selected.choice === 'manual' ? selected.value : action.incoming;
    if (typeof value !== 'string' || (action.field === null && !value.trim())) throw new Error('Une valeur sélectionnée est invalide.');
    if (value !== action.local) writes.push({ ...action, value });
  }
  const accepted = new Set(additions);
  const creations = plan.additions.filter(entry => accepted.has(entry.uuid));
  const acceptedTrash = new Set(additionsOnly ? [] : trashEntries);
  const trashChanges = plan.trashChanges.filter(entry => acceptedTrash.has(entry.entryId));
  return { writes, deferred, kept, creations, trashChanges, refused: plan.additions.length - creations.length,
    blocked: plan.blocked, mode: additionsOnly ? 'additions-only' : 'text-and-personal-entries' };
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
    for (const entry of selection.creations ?? []) {
      createPersonalEntry(db, dictionary, entry.title, entry.values, entry.sources, entry.relations, {
        identity: {id: entry.id, uuid: entry.uuid}, inTransaction: true
      });
    }
    for (const change of selection.trashChanges ?? []) {
      setEntryTrashState(db, dictionary, change.entryId, change.trashed, { inTransaction: true });
    }
    const result = {
      fields: selection.writes.filter(patch => patch.field !== null).length,
      titles: selection.writes.filter(patch => patch.field === null).length,
      deferred: selection.deferred,
      created: selection.creations?.length ?? 0,
      trashed: (selection.trashChanges ?? []).filter(change => change.trashed).length,
      restored: (selection.trashChanges ?? []).filter(change => !change.trashed).length,
      sourcesAdded: (selection.creations ?? []).reduce((count, entry) => count + entry.sources.length, 0),
      relationsAdded: (selection.creations ?? []).reduce((count, entry) => count + entry.relations.length, 0),
      mode: selection.mode ?? 'text-and-personal-entries',
      refused: selection.refused ?? 0,
      blocked: selection.blocked ?? 0,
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
