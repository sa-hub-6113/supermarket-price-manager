// デモ版（public/demo.html）を Claude の artifact などに置くためのファイル一覧を出す。
//   node scripts/demo-files.mjs              … 必要なファイル（public/ からの相対パス）を表示
//   node scripts/demo-files.mjs --out <dir>  … <dir> にコピーする（demo.html は index.html として置く）
// artifact で画像読み取り（Claude の sample 機能）を使うには、公開後にページの capability として
// SAMPLE_CAPABILITY（{"sample":{"images":true}}）を宣言する必要がある（宣言がないと claude.use("sample") は null）。
// demo.html から辿れる ES Modules（静的 import と import('./…')）と CSS だけを集める。
import { readFileSync, mkdirSync, copyFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');

/** artifact で宣言する capability（画像付きの sample 機能） */
export const SAMPLE_CAPABILITY = { sample: { images: true } };

const CAPABILITY_NOTE = [
  'artifact で画像読み取りを使うには、公開後にページの capability として次を宣言してください',
  '（宣言がないと claude.use("sample") が null になり、「サンプルの読み取り結果で試す」だけになります）:',
  `  ${JSON.stringify(SAMPLE_CAPABILITY)}`,
].join('\n');

/** demo.html から辿れるファイル（public/ からの相対パス、昇順） */
export function demoFiles() {
  const html = readFileSync(join(pub, 'demo.html'), 'utf8');
  const out = new Set(['demo.html']);
  const queue = [];
  for (const m of html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g)) {
    const p = m[1];
    if (/^[a-z]+:|^\/\/|^#/.test(p)) throw new Error(`demo.html に外部・絶対 URL があります: ${p}`);
    if (p.startsWith('/')) throw new Error(`demo.html はルート相対パスを使えません: ${p}`);
    out.add(posix.normalize(p));
    if (p.endsWith('.js')) queue.push(posix.normalize(p));
  }
  while (queue.length) {
    const f = queue.shift();
    const src = readFileSync(join(pub, f), 'utf8');
    const specs = [
      ...src.matchAll(/\bimport\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g),
      ...src.matchAll(/\bimport\s*['"]([^'"]+)['"]/g),
      ...src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
      ...src.matchAll(/\bexport\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g),
    ].map((m) => m[1]);
    for (const s of specs) {
      if (!s.startsWith('.')) throw new Error(`${f}: 相対パス以外の import: ${s}`);
      const p = posix.normalize(posix.join(posix.dirname(f), s));
      if (!existsSync(join(pub, p))) throw new Error(`${f}: 見つからない import: ${s}`);
      if (!out.has(p)) {
        out.add(p);
        queue.push(p);
      }
    }
  }
  return [...out].sort();
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const files = demoFiles();
  const i = process.argv.indexOf('--out');
  if (i > 0) {
    const dir = resolve(process.argv[i + 1] || 'demo-dist');
    for (const f of files) {
      const to = join(dir, f === 'demo.html' ? 'index.html' : f);
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(pub, f), to);
    }
    writeFileSync(join(dir, 'FILES.txt'), `${files.map((f) => (f === 'demo.html' ? 'index.html  (= public/demo.html)' : f)).join('\n')}\n\n${CAPABILITY_NOTE}\n`);
    console.log(`${files.length} files → ${relative(process.cwd(), dir) || dir}`);
    console.log(CAPABILITY_NOTE);
  } else {
    for (const f of files) console.log(f);
    console.log(`\n${CAPABILITY_NOTE}`);
  }
}
