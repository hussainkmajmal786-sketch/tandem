import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
mkdirSync('dist/ui', { recursive: true });
mkdirSync('dist/extension', { recursive: true });
const node = { bundle: true, metafile: true, platform: 'node', target: 'node22', format: 'cjs', external: ['electron', 'sherpa-onnx-node'], logLevel: 'warning' };
const results = await Promise.all([
  build({ ...node, entryPoints: ['src/app/main.ts'], outfile: 'dist/main.cjs' }),
  build({ ...node, entryPoints: ['src/app/preload.ts'], outfile: 'dist/preload.cjs' }),
  build({ ...node, target: 'node18', entryPoints: ['src/bridge/index.ts'], outfile: 'dist/extension/server/index.cjs' }),
  build({ bundle: true, format: 'iife', target: 'chrome130', entryPoints: ['src/app/ui/ui.ts'], outfile: 'dist/ui/ui.js', logLevel: 'warning' }),
]);
for (const f of ['index.html', 'style.css']) cpSync(`src/app/ui/${f}`, `dist/ui/${f}`);
cpSync('extension/manifest.json', 'dist/extension/manifest.json');

// The licences of the libraries inside the app and the extension.
const roots = new Set(['node_modules/sherpa-onnx-node']);
for (const r of results) for (const f of Object.keys(r.metafile?.inputs ?? {})) {
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(f.replaceAll('\\', '/'));
  if (m) roots.add(m[1]);
}
const notices = [...roots].sort().map((dir) => {
  const p = JSON.parse(readFileSync(`${dir}/package.json`, 'utf8'));
  const file = readdirSync(dir).find((f) => /^licen[cs]e(\.|$)/i.test(f));
  return `${p.name} ${p.version} (${p.license})\n\n${file ? readFileSync(`${dir}/${file}`, 'utf8').trim() : `Licence: ${p.license}. Source: ${p.repository?.url ?? p.homepage ?? 'npm'}`}`;
});
const text = `Tandem contains the software below. Electron's own notices are in LICENSE.electron.txt and LICENSES.chromium.html.\nThe speech files, downloaded on first use, are Whisper base by OpenAI (MIT) in the sherpa-onnx format (Apache-2.0).\n\n${notices.join(`\n\n${'-'.repeat(72)}\n\n`)}\n`;
for (const f of ['dist/THIRD-PARTY-NOTICES.txt', 'dist/extension/THIRD-PARTY-NOTICES.txt']) writeFileSync(f, text);
cpSync('LICENSE', 'dist/extension/LICENSE');
execFileSync(process.execPath, ['node_modules/@anthropic-ai/mcpb/dist/cli/cli.js', 'pack', 'dist/extension', 'dist/tandem.mcpb'], { stdio: ['ignore', 'ignore', 'inherit'] });
