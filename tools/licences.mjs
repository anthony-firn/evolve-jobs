// Licence notices for the code each build target ships. Everything here is read from files; nothing is written from memory.
import {readFile, readdir} from 'node:fs/promises';
export const LICENCE_FILE=/^(licen[cs]e|copying|unlicense|notice)(-[\w.-]+)?(\.(md|txt))?$/i;

// The folder of every npm package esbuild bundled, from its metafile. A second copy of a package is its own folder.
export const packageDirs=metafile=>new Set(Object.keys(metafile.inputs).map(input=>input.match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0]).filter(Boolean));

// One bundled package: its name, version and licence field, then every licence and NOTICE file it has, in full.
export const packageNotice=async dir=>{
  const {name,version,license}=JSON.parse(await readFile(`${dir}/package.json`,'utf8'));
  if(typeof license!=='string'||!license.trim())throw new Error(`${dir}/package.json has no license field`);
  const files=(await readdir(dir)).filter(f=>LICENCE_FILE.test(f)).sort();
  if(!files.length)throw new Error(`${dir} has no licence file`);
  const texts=await Promise.all(files.map(async f=>`\n--- ${f} ---\n\n${(await readFile(`${dir}/${f}`,'utf8')).trim()}\n`));
  return `\n=== ${name} ${version} (${license}) ===\n${texts.join('')}`;
};

// The Rust toolchain's own notices for the standard library and the crates it pulls in (dlmalloc on wasm32): its
// COPYRIGHT-library.html, shipped unchanged, and the licence texts that file names for the library's in-tree source.
export const rustNotices=async sysroot=>{
  const doc=`${sysroot}/share/doc/rust`,html=await readFile(`${doc}/COPYRIGHT-library.html`);
  const [inTree,outOfTree]=html.toString('utf8').split('id="out-of-tree-dependencies"');
  const ids=[...new Set([...inTree.matchAll(/<b>License:<\/b>([^<]*)/g)].flatMap(m=>m[1].match(/[\w.+-]+/g)||[]))].filter(id=>!['AND','OR','WITH'].includes(id)).sort();
  if(outOfTree===undefined||!ids.includes('MIT')||!ids.includes('Apache-2.0'))throw new Error(`${doc}/COPYRIGHT-library.html is not in the expected format`);
  const texts=await Promise.all(ids.map(async id=>`\n--- ${id} ---\n\n${(await readFile(`${doc}/licenses/${id}.txt`,'utf8')).trim()}\n`));
  return {html,licences:texts.join('')};
};
