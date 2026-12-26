import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
// The bundles each shipped folder holds, as tools/build.mjs makes them. esbuild's metafile says which npm packages went in.
const targets={site:[['web/app.js','esm']],extension:[['extension/background.js','esm'],['extension/panel.js','esm'],['extension/content.js','iife']]};
test('the site and the extension ship the full licence text of every bundled package',async()=>{
  for(const [target,entries] of Object.entries(targets)){
    const dirs=new Set();
    for(const [entry,format] of entries){
      const {metafile}=await build({entryPoints:[entry],bundle:true,format,write:false,metafile:true,logLevel:'silent'});
      for(const input of Object.keys(metafile.inputs))dirs.add(input.match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/)?.[0]);
    }
    dirs.delete(undefined);
    if(target==='site')assert.ok(dirs.size>0,'the site bundles npm packages');
    const notice=await readFile(`dist/${target}/THIRD-PARTY-LICENSES.txt`,'utf8');
    for(const dir of dirs){
      const name=dir.replace(/^.*node_modules\//,''),file=(await readdir(dir)).find(f=>/^(licen[cs]e|copying|unlicense)(\.(md|txt))?$/i.test(f));
      assert.ok(notice.includes(`=== ${name} `),`dist/${target} names ${name}`);
      assert.ok(file&&notice.includes((await readFile(`${dir}/${file}`,'utf8')).trim()),`dist/${target} has the full licence of ${name}`);
    }
  }
  assert.match(execFileSync('python3',['-m','zipfile','-l','dist/site/evolve-jobs-extension.zip'],{encoding:'utf8'}),/THIRD-PARTY-LICENSES\.txt/,'the extension download includes it');
});
