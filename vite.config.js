import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

function builtAssets(outputDir, directory = outputDir) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) return builtAssets(outputDir, path);
    if (!/\.(js|css|wasm|svg|webmanifest|png|html|json|gz)$/.test(entry.name)) return [];
    return [relative(outputDir, path).replaceAll('\\', '/')];
  });
}

function finalizeServiceWorkerCache() {
  return {
    name: 'climat-finalize-service-worker-cache',
    writeBundle(outputOptions) {
      const outputDir = outputOptions.dir;
      if (!outputDir) throw new Error('Vite did not provide an output directory for the service worker.');
      const manifestPath = resolve(outputDir, 'precache-manifest.json');
      // Vite can remove intermediate chunks after generateBundle.
      const assets = [...new Set([...builtAssets(outputDir), 'precache-manifest.json'])].sort();
      const manifest = JSON.stringify(assets);
      writeFileSync(manifestPath, manifest);
      const workerPath = resolve(outputDir, 'sw.js');
      const worker = readFileSync(workerPath, 'utf8');
      const normalizedWorker = worker.replace(/const CACHE_NAME = ['\"]climat-v5-ios-pocket-[^'\"]+['\"];?/, "const CACHE_NAME = 'climat-v5-ios-pocket';");
      if (normalizedWorker === worker && !/const CACHE_NAME = ['\"]climat-v5-ios-pocket['\"];?/.test(worker)) {
        throw new Error('The expected CliMat service-worker cache declaration was not found.');
      }
      const version = createHash('sha256').update(manifest).update(normalizedWorker).digest('hex').slice(0, 12);
      const declaration = `const CACHE_NAME = 'climat-v5-ios-pocket-${version}';`;
      const updated = worker.replace(/const CACHE_NAME = ['\"]climat-v5-ios-pocket(?:-[^'\"]+)?['\"];?/, declaration);
      if (updated === worker && !worker.includes(declaration)) {
        throw new Error('The service-worker cache version could not be updated.');
      }
      writeFileSync(workerPath, updated);
    }
  };
}
export default defineConfig({
  base: process.env.CLIMAT_BASE_URL || '/Climat-PWA/',
  root: '.',
  publicDir: 'public',
  define: {
    __CLIMAT_BUILD_COMMIT__: JSON.stringify((process.env.COMMIT_REF || process.env.GITHUB_SHA || 'local').slice(0, 12)),
    __CLIMAT_BUILD_DATE__: JSON.stringify(new Date().toISOString())
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsDir: 'assets',
    sourcemap: false,
    rollupOptions: {
      input: {
        index: resolve(dirname(fileURLToPath(import.meta.url)), 'index.html'),
        pocket: resolve(dirname(fileURLToPath(import.meta.url)), 'pocket.html')
      }
    }
  },
  plugins: [finalizeServiceWorkerCache()],
  worker: { format: 'es' }
});
