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
