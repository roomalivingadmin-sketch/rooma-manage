import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
// 打包成一個檔案；第三方套件由 Supabase 以固定版本的 npm: 載入
const v = n => JSON.parse(readFileSync(`node_modules/${n}/package.json`)).version;
await build({ entryPoints: ['server/src/edge.ts'], bundle: true, minify: true, charset: 'utf8', format: 'esm', platform: 'neutral', target: 'es2022', outfile: 'supabase/functions/api/index.js',
  plugins: [{ name: 'npm', setup(b) { b.onResolve({ filter: /^(postgres|hono|aws4fetch)$/ }, a => ({ path: `npm:${a.path}@${v(a.path)}`, external: true })); } }] });
