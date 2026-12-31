import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { transformAsync } from '@babel/core';
import presetEnv from '@babel/preset-env';
import { writeFile } from 'node:fs/promises';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

export async function buildCompatibility({ outfile, desktop = false }) {
  const entry = desktop ? './src/js/platform/boot-windows.js' : './src/js/app.js';
  const bundle = await build({
    stdin: {
      contents: `
        import 'core-js/modules/es.global-this.js';
        import 'core-js/modules/es.array.flat.js';
        import 'core-js/modules/es.array.flat-map.js';
        import 'core-js/modules/es.object.entries.js';
        import 'core-js/modules/es.object.from-entries.js';
        import 'core-js/modules/es.promise.all-settled.js';
        import 'core-js/modules/es.promise.finally.js';
        import 'core-js/modules/es.string.match-all.js';
        import 'core-js/modules/es.string.pad-end.js';
        import 'core-js/modules/es.string.pad-start.js';
        import 'core-js/modules/web.dom-collections.iterator.js';
        import 'core-js/modules/web.url-search-params.js';
        import 'abortcontroller-polyfill/dist/polyfill-patch-fetch.js';
        import clone from '@ungap/structured-clone';
        if (typeof window.structuredClone !== 'function') window.structuredClone = clone;
        if (!Element.prototype.replaceChildren) {
          Element.prototype.replaceChildren = function (...children) {
            this.textContent = '';
            for (const child of children) {
              this.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
            }
          };
        }
        import(${JSON.stringify(entry)});
      `,
      resolveDir: root,
      sourcefile: 'compat-entry.js',
    },
    absWorkingDir: root,
    nodePaths: [path.resolve(here, '../node_modules')],
    outfile,
    bundle: true,
    format: 'iife',
    target: 'es2019',
    write: false,
    legalComments: 'eof',
  });
  const output = await transformAsync(bundle.outputFiles[0].text, {
    babelrc: false,
    configFile: false,
    presets: [[presetEnv, { targets: { chrome: '49' }, modules: false }]],
  });
  await writeFile(outfile, output.code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Expected output path');
  await buildCompatibility({ outfile: path.resolve(process.argv[2]) });
}
