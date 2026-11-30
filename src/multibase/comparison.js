// Inputs are fingerprints of typed values. An absent value, an empty value and
// an explicit removal have distinct representations in the exchange contract.
export function compareComponent({ local, incoming, reference, verifiedReference = false }) {
  if (local.fingerprint === incoming.fingerprint) return 'identical';
  if (incoming.kind === 'removed') return 'propose-removal';
  if (local.kind === 'removed') return 'preserve-removal';
  if (incoming.kind === 'absent') return 'preserve-local';

  if (verifiedReference && reference) {
    if (incoming.fingerprint === reference.fingerprint) return 'preserve-local';
    if (local.fingerprint === reference.fingerprint && incoming.kind !== 'empty') {
      return local.kind === 'present' ? 'update' : 'enrich';
    }
  }
  if (local.kind === 'absent' && incoming.kind === 'present') return 'enrich';
  if (!verifiedReference && local.kind === 'empty' && incoming.kind === 'present') return 'conflict';
  return 'conflict';
}

export function compareEntryIdentity({ local, incoming, tombstone = false }) {
  if (tombstone && incoming) return 'requires-restoration';
  if (!incoming) return 'preserve-local';
  if (!local) return incoming.deleted ? 'propose-removal' : 'new';
  if (local.uuid !== incoming.uuid) return 'identity-conflict';
  if (incoming.deleted) return 'propose-removal';
  return 'compare-components';
}
