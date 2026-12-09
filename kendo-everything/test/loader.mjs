// Node stand-in for wrangler's Text rule: .html, .css and client/*.js import as a string.
import { readFile } from 'node:fs/promises';
export async function load(url, context, next) {
  if (/\.(html|css)$/.test(url) || /\/client\/[^/]+\.js$/.test(url)) {
    const src = await readFile(new URL(url), 'utf8');
    return { format: 'module', source: 'export default ' + JSON.stringify(src) + ';', shortCircuit: true };
  }
  return next(url, context);
}
