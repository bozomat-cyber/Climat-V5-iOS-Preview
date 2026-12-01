import { getDictionary } from './catalog.js';
import { getDictionaryEntry, getDictionarySources, getOutgoingRelations, isPersonalUuid } from './sqlite-adapters.js';

function personalRows(db, tableExists) {
  if (!tableExists) return [];
  return db.selectObjects('SELECT p.entry_id AS id,p.uuid,e.title FROM climat_personal_entries p JOIN entries e ON e.id=p.entry_id ORDER BY p.entry_id');
}

export function planPersonalAdditions(local, incoming, dictionary, localTables, incomingTables) {
  const personal = personalRows(local, localTables.has('climat_personal_entries'));
  const allIncoming = personalRows(incoming, incomingTables.has('climat_personal_entries'));
  const localIdsByUuid = new Map(personal.map(entry => [entry.uuid, entry.id]));
  const incomingUuidById = new Map(allIncoming.map(entry => [String(entry.id), entry.uuid]));
  const localSourceUuids = new Set(localTables.has('climat_personal_sources')
    ? local.selectValues('SELECT uuid FROM climat_personal_sources') : []);
  const additions = [];
  let blocked = 0;
  for (const candidate of allIncoming) {
    if (localIdsByUuid.has(candidate.uuid)) continue;
    const entry = getDictionaryEntry(incoming, dictionary, candidate.id);
    if (!entry) continue;
    const sourceRows = getDictionarySources(incoming, dictionary, candidate.id, incomingTables);
    // Fiches créées par le contrat personnel, avec textes et associations
    // personnelles. Un contenu hors de ce contrat reste dans l’aperçu.
    const relationRows = getOutgoingRelations(incoming, dictionary, candidate.id, {tables: incomingTables});
    const filled = entry.fields.filter(field => field.hasRow);
    const badSource = sourceRows.some(row => row.source_kind !== 'Source personnelle' || !isPersonalUuid(row.source_id) ||
      localSourceUuids.has(row.source_id) || !row.name || (row.url && !/^https?:\/\//i.test(row.url)));
    const metadata = entry.entry;
    const customEntryMetadata = metadata.category || metadata.entry_type || metadata.imported_from ||
      metadata.original_title || (metadata.payload_json && metadata.payload_json !== '{}') ||
      metadata.source_entry_json || (metadata.status && metadata.status !== 'personnel') ||
      (metadata.audit_status && metadata.audit_status !== 'Non audité');
    const customFieldMetadata = filled.some(field => field.notes || field.research_status ||
      (field.source_refs_json && field.source_refs_json !== '[]'));
    if (!Number.isSafeInteger(candidate.id) || candidate.id < 2 ** 52 || !isPersonalUuid(candidate.uuid) ||
        typeof candidate.title !== 'string' || !candidate.title.trim() || candidate.title.trim() !== candidate.title ||
        local.selectValue('SELECT 1 FROM entries WHERE id=?', [candidate.id]) ||
        filled.some(field => typeof field.content !== 'string') || badSource || customEntryMetadata || customFieldMetadata) {
      blocked++;
      continue;
    }
    const relations = [];
    let ambiguousRelation = false;
    for (const row of relationRows) {
      let target = String(row.targetId);
      if (!getDictionary(row.targetDictionary) || !/^[1-9]\d{0,15}$/.test(target) ||
          !Number.isSafeInteger(Number(target)) || !row.relation_type || row.sourceTable !== 'climat_personal_relations') {
        ambiguousRelation = true;
        break;
      }
      if (row.targetDictionary === dictionary.id) {
        const targetUuid = incomingUuidById.get(target);
        if (targetUuid === candidate.uuid) target = String(candidate.id);
        else if (targetUuid) {
          const knownId = localIdsByUuid.get(targetUuid);
          if (!knownId) { ambiguousRelation = true; break; }
          target = String(knownId);
        } else if (Number(target) >= 2 ** 52 || !local.selectValue('SELECT 1 FROM entries WHERE id=?', [Number(target)])) {
          ambiguousRelation = true;
          break;
        }
      } else if (Number(target) >= 2 ** 52) {
        ambiguousRelation = true;
        break;
      }
      relations.push({targetDictionary:row.targetDictionary, targetId:target, type:row.relation_type, note:row.note});
    }
    if (ambiguousRelation) { blocked++; continue; }
    additions.push({
      ...candidate, values: Object.fromEntries(filled.map(field => [String(field.field_key), field.content])),
      sources: sourceRows.map(row => ({uuid: row.source_id, fieldKey: row.field_key, name: row.name,
        url: row.url, reference: row.bibliographic_reference, excerpt: row.excerpt})),
      relations
    });
  }
  return {additions, blocked};
}
