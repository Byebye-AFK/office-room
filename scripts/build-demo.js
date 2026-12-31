// Packs the simulated office into a folder that needs no server program:
// one page, plus the models it loads.
//   node scripts/build-demo.js [output folder]
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'vite';

const folder = process.argv[2] ?? 'demo';
const { output: files } = await build({ logLevel: 'warn', build: { write: false, modulePreload: false } });
const js = files.filter((f) => f.type === 'chunk').map((f) => f.code).join('\n').replaceAll('</script', '<\\/script');
const css = files.filter((f) => f.fileName.endsWith('.css')).map((f) => String(f.source)).join('\n');
const html = String(files.find((f) => f.fileName === 'index.html').source)
  .replace(/\s*<script[^>]*src=[^>]*><\/script>/, '')
  .replace(/<link[^>]*stylesheet[^>]*>/, () => `<style>${css}</style>`)
  .replace('</body>', () => `<script>window.AGENT_OFFICE_DEMO = true;</script>\n<script type="module">${js}</script>\n</body>`);
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'index.html'), html);
cpSync('public/models', join(folder, 'models'), { recursive: true });
console.log(`Wrote ${folder} (${Math.round(html.length / 1024)} KB page, plus models)`);
