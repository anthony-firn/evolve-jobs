import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {mkdir, copyFile, rm, readFile, writeFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
await rm('dist',{recursive:true,force:true});
await mkdir('dist/site',{recursive:true});
await mkdir('dist/extension',{recursive:true});
// Every npm package esbuild bundles into each target, from its metafile: its licence ships beside the code.
const bundled={site:new Map(),extension:new Map()};
const bundle=async(target,options)=>{
  const {metafile}=await build({bundle:true,format:'esm',metafile:true,...options});
  for(const input of Object.keys(metafile.inputs)){const m=input.match(/^(?:.*\/)?node_modules\/((?:@[^/]+\/)?[^/]+)\//);if(m)bundled[target].set(m[1],m[0].slice(0,-1));}
};
await bundle('site',{entryPoints:['web/app.js'],outfile:'dist/site/app.js'});
for(const name of ['_headers','index.html','style.css','service-worker.js','manifest.webmanifest'])await copyFile(`web/${name}`,`dist/site/${name}`);
await copyFile('wasm/target/wasm32-unknown-unknown/release/evolve_jobs_match.wasm','dist/site/matcher.wasm');
for(const name of ['manifest.json','panel.html'])await copyFile(`extension/${name}`,`dist/extension/${name}`);
await copyFile('web/style.css','dist/extension/style.css');
await copyFile('dist/site/matcher.wasm','dist/extension/matcher.wasm');
for(const name of ['background','panel'])await bundle('extension',{entryPoints:[`extension/${name}.js`],outfile:`dist/extension/${name}.js`});
await bundle('extension',{entryPoints:['extension/content.js'],format:'iife',outfile:'dist/extension/content.js'}); // a classic script cannot import
// esbuild keeps only one-line licence comments, so the full text of each bundled package's licence is shipped here.
for(const [target,packages] of Object.entries(bundled)){
  const sections=await Promise.all([...packages].sort().map(async([name,dir])=>{
    const {version,license}=JSON.parse(await readFile(`${dir}/package.json`,'utf8'));
    const file=(await readdir(dir)).find(f=>/^(licen[cs]e|copying|unlicense)(\.(md|txt))?$/i.test(f));
    if(!file)throw new Error(`${name} is bundled into dist/${target} but has no licence file`);
    return `\n=== ${name} ${version} (${license}) ===\n\n${(await readFile(`${dir}/${file}`,'utf8')).trim()}\n`;
  }));
  await writeFile(`dist/${target}/THIRD-PARTY-LICENSES.txt`,`Evolve Jobs is licensed under the Apache License 2.0; see LICENSE in its source repository.\n${sections.length?'These files also contain the third-party packages below, each under its own licence.\n':'These files contain no third-party packages.\n'}${sections.join('')}`);
}

execFileSync('python3',['-m','zipfile','-c','dist/site/evolve-jobs-extension.zip','dist/extension']);
// Anyone can check the downloaded extension against this hash.
await writeFile('dist/site/BUILD.json',JSON.stringify({'evolve-jobs-extension.zip':{sha256:createHash('sha256').update(await readFile('dist/site/evolve-jobs-extension.zip')).digest('hex')}},null,2)+'\n');
