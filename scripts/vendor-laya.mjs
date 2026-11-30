import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
const root = new URL('../vendor/laya-ts/', import.meta.url);
mkdirSync(new URL('runtime/', root), { recursive: true });
for (const name of readdirSync(new URL('upstream/', root))) {
  if (!name.endsWith('.ts')) continue;
  let source = readFileSync(new URL(`upstream/${name}`, root), 'utf8');
  if (name === 'tokenizer.ts') {
    const start = source.indexOf('export async function loadTokenizerJson(');
    if (start < 0) throw new Error('Pinned tokenizer loader not found.');
    source = source.slice(0, start) + `export async function loadTokenizerJson() { throw new Error('Use the verified extension model store.'); }`;
  }
  const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  writeFileSync(new URL(`runtime/${name.replace(/\.ts$/, '.js')}`, root), result.outputText);
}
// Our provider owns cache integrity, AbortSignals, ORT assets, GPU fallback and
// disposal. Disable upstream's generic loaders (including Node-only imports).
writeFileSync(new URL('runtime/providers.js', root), `
const unsupported = () => { throw new Error('Use the extension-owned ONNX provider.'); };
export const loadNodeBundle = unsupported, createNodeProvider = unsupported;
export const loadWebBundle = unsupported, createWebProvider = unsupported;
`);
console.log('Generated pinned upstream runtime; generic loaders replaced by extension provider shim.');
