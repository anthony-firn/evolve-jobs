import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {mkdtempSync, writeFileSync, readFileSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {build} from 'esbuild';
import {packageDirs, packageNotice} from '../tools/licences.mjs';
// The bundles each shipped folder holds, as tools/build.mjs makes them. esbuild's metafile says which npm packages went in.
const targets={site:[['web/app.js','esm']],extension:[['extension/background.js','esm'],['extension/panel.js','esm'],['extension/content.js','iife']]};
// matcher.wasm comes from the pinned toolchain, whose own notice files must ship with it.
const pinned=readFileSync('rust-toolchain.toml','utf8').match(/^channel\s*=\s*"([^"]+)"/m)[1];
const rustDoc=`${execFileSync('rustc',['--print','sysroot'],{env:{...process.env,RUSTUP_TOOLCHAIN:pinned},encoding:'utf8'}).trim()}/share/doc/rust`;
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
      const name=dir.replace(/^.*node_modules\//,''),files=(await readdir(dir)).filter(f=>/^(licen[cs]e|copying|unlicense|notice)(-[\w.-]+)?(\.(md|txt))?$/i.test(f));
      assert.ok(notice.includes(`=== ${name} `),`dist/${target} names ${name}`);
      assert.ok(files.length,`${name} has a licence file`);
      for(const file of files)assert.ok(notice.includes((await readFile(`${dir}/${file}`,'utf8')).trim()),`dist/${target} has ${name}'s ${file} in full`);
    }
    assert.ok(notice.includes(`=== Rust standard library, from rustc ${pinned} `),`dist/${target} names the pinned Rust toolchain`);
    for(const id of ['MIT','Apache-2.0'])assert.ok(notice.includes((await readFile(`${rustDoc}/licenses/${id}.txt`,'utf8')).trim()),`dist/${target} has the toolchain's ${id} text`);
    assert.ok((await readFile(`dist/${target}/RUST-COPYRIGHT-library.html`)).equals(await readFile(`${rustDoc}/COPYRIGHT-library.html`)),`dist/${target} ships the toolchain's COPYRIGHT-library.html unchanged`);
  }
  const zip=execFileSync('python3',['-m','zipfile','-l','dist/site/evolve-jobs-extension.zip'],{encoding:'utf8'});
  assert.match(zip,/THIRD-PARTY-LICENSES\.txt/,'the extension download includes it');
  assert.match(zip,/RUST-COPYRIGHT-library\.html/,'and the Rust notice file');
});

test('every copy of a bundled package keeps its own notice, with each licence and NOTICE file, and a package must name its licence',async()=>{
  assert.deepEqual([...packageDirs({inputs:{'node_modules/a/index.js':{},'node_modules/b/node_modules/a/index.js':{},'node_modules/@s/c/x/y.js':{},'src/z.js':{}}})],
    ['node_modules/a','node_modules/b/node_modules/a','node_modules/@s/c']);
  const pkg=(files,json)=>{const dir=mkdtempSync(join(tmpdir(),'ej-licence-'));writeFileSync(join(dir,'package.json'),JSON.stringify(json));for(const [f,text] of Object.entries(files))writeFileSync(join(dir,f),text);return dir;};
  const notice=await packageNotice(pkg({'LICENSE-MIT':'fixture text one','LICENSE-APACHE':'fixture text two','NOTICE':'fixture notice','index.js':'not a licence'},{name:'two',version:'1.0.0',license:'MIT OR Apache-2.0'}));
  assert.match(notice,/^\n=== two 1\.0\.0 \(MIT OR Apache-2\.0\) ===/);
  for(const text of ['fixture text one','fixture text two','fixture notice'])assert.ok(notice.includes(text),text);
  assert.ok(!notice.includes('not a licence'));
  await assert.rejects(packageNotice(pkg({LICENSE:'fixture text'},{name:'unnamed',version:'1.0.0'})),/has no license field/);
  await assert.rejects(packageNotice(pkg({},{name:'bare',version:'1.0.0',license:'MIT'})),/has no licence file/);
});

test('the build stops before touching dist when rustc is not the pinned version or its notice files are missing',()=>{
  const bin=mkdtempSync(join(tmpdir(),'ej-rustc-'));
  writeFileSync(join(bin,'rustc'),'#!/bin/sh\nif [ "$1" = -vV ]; then echo "release: $FAKE_RELEASE"; else echo "$FAKE_SYSROOT"; fi\n',{mode:0o755});
  const built=statSync('dist/site/BUILD.json').mtimeMs;
  const run=release=>spawnSync(process.execPath,['tools/build.mjs'],{env:{...process.env,PATH:`${bin}:${process.env.PATH}`,FAKE_RELEASE:release,FAKE_SYSROOT:bin},encoding:'utf8'});
  let r=run('1.0.0');
  assert.notEqual(r.status,0);assert.match(r.stderr,/rustc is not .* rust-toolchain\.toml pins/);
  r=run(pinned);
  assert.notEqual(r.status,0);assert.match(r.stderr,/COPYRIGHT-library\.html/);
  assert.equal(statSync('dist/site/BUILD.json').mtimeMs,built,'dist is as it was');
});
