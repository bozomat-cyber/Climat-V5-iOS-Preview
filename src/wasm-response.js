export async function inspectWasmResponse(response) {
  const contentType = response.headers.get('content-type') || '';
  const bytes = new Uint8Array(await response.arrayBuffer());
  const signature = Array.from(bytes.slice(0, 4), (value) => value.toString(16).padStart(2, '0')).join(' ');
  const info = {
    status: response.status,
    finalUrl: response.url || null,
    contentType,
    byteLength: bytes.byteLength,
    signature,
    expectedSignature: '00 61 73 6d'
  };
  let error = null;
  if (!response.ok) error = 'HTTP ' + response.status + ' pour la ressource WebAssembly.';
  else if (!/^application\/wasm(?:\s*;|$)/i.test(contentType)) error = 'Type MIME WebAssembly inattendu : ' + (contentType || 'absent') + '.';
  else if (signature !== '00 61 73 6d') error = 'Signature WebAssembly invalide; la réponse reçue n’est pas un module WASM.';
  return { bytes, info, valid: !error, error };
}
