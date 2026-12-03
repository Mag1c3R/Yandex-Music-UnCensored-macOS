// Independent ASAR fixture/readback tool. Uses Node only for developer tests.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function integrity(b, blockSize = 4) {
  const blocks = [];
  for (let i=0;i<b.length;i+=blockSize) blocks.push(sha(b.subarray(i,i+blockSize)));
  if (!blocks.length) blocks.push(sha(b));
  return { algorithm:'SHA256', hash:sha(b), blockSize, blocks };
}
function writeAsar(out, type='commonjs') {
  const files = Object.create(null);
  let offset = 0;
  const data = [];
  const put = (name, value, extra={}) => {
    const b = Buffer.from(value);
    const node = { size:b.length, offset:String(offset), integrity:integrity(b), ...extra};
    const keys = name.split('/'); let dest=files;
    for (const sub of keys.slice(0,-1)) dest=(dest[sub] ||= {files:{}}).files;
    dest[keys.at(-1)] = node;
    data.push(b); offset+=b.length;
  };
  put('package.json', JSON.stringify({name:'YandexMusic',main:'build/main.js',type,version:'1.0.0',other:['abc',false,1]}));
  put('build/main.js', type === 'module' ? "import fs from 'node:fs'; globalThis.originalEntry = true;" : "'use strict'; global.originalEntry = true;");
  put('keep.js','global.keep = 1;',{executable:true});
  files.alias = {...files['keep.js']};
  files.empty = {size:0,offset:String(offset),integrity:integrity(Buffer.alloc(0))};
  files['native.node'] = {size:9,unpacked:true};
  files['link.js'] = {link:'keep.js'};
  files['emptyDir'] = {files:{}};
  const h=Buffer.from(JSON.stringify({files}));
  const align=(n)=>Math.ceil(n/4)*4;
  const headerSize=8+align(h.length);
  const header=Buffer.alloc(8+headerSize);
  header.writeUInt32LE(4,0); header.writeUInt32LE(headerSize,4);
  header.writeUInt32LE(headerSize-4,8);header.writeInt32LE(h.length,12);h.copy(header,16);
  fs.writeFileSync(out,Buffer.concat([header,...data]));
  fs.mkdirSync(out+'.unpacked',{recursive:true});fs.writeFileSync(path.join(out+'.unpacked','native.node'),'nativebin');
}
function readAsar(file) {
  const data=fs.readFileSync(file);
  assert.equal(data.readUInt32LE(0),4);
  const headerSize=data.readUInt32LE(4);
  assert.equal(data.readUInt32LE(8),headerSize-4);
  const jsonLen=data.readUInt32LE(12);
  const header=JSON.parse(data.subarray(16,16+jsonLen));
  function get(name) {let node=header; for (const s of name.split('/')) node=node.files[s]; return node;}
  function read(name){const n=get(name); const o=8+headerSize+Number(n.offset); return data.subarray(o,o+n.size);}
  return {data,header,get,read};
}
function check(before,after,payloadDir){
  const a=readAsar(before), b=readAsar(after);
  const pkg=JSON.parse(b.read('package.json'));
  const orig=JSON.parse(a.read('package.json'));
  assert.notEqual(pkg.main,orig.main);
  assert.deepEqual({...pkg,main:orig.main},orig);
  assert.match(b.read(pkg.main).toString(),/loader\.cjs/);
  for(const name of ['build/main.js','keep.js','alias','empty','native.node','link.js','emptyDir']) assert.deepEqual(b.get(name),a.get(name));
  for(const name of ['build/main.js','keep.js','alias','empty']) assert.deepEqual(a.read(name),b.read(name));
  assert.deepEqual(fs.readFileSync(after+'.unpacked/native.node'),Buffer.from('nativebin'));
  assert.deepEqual(integrity(b.read('package.json'),b.get('package.json').integrity.blockSize),b.get('package.json').integrity);
  function walk(dir,base='ymuc/') {for(const d of fs.readdirSync(dir,{withFileTypes:true})) {const p=path.join(dir,d.name),n=base+d.name;if(d.isDirectory())walk(p,n+'/');else{assert.deepEqual(b.read(n),fs.readFileSync(p));assert.deepEqual(integrity(b.read(n),b.get(n).integrity.blockSize),b.get(n).integrity);}}}
  walk(payloadDir);
}
// Fake PE bytes with the Electron wire, used only in a temporary test folder.
function writeExe(file,integrityEnabled=false,marker=false,headerHash="0".repeat(64)){
 const b=Buffer.alloc(1536);b.write('MZ');b.writeUInt32LE(64,0x3c);b.write('PE\0\0',64,'ascii');
 b.writeUInt16LE(0x8664,68);b.writeUInt16LE(2,70);b.writeUInt16LE(240,84);
 b.writeUInt16LE(0x20b,88);b.writeUInt32LE(16,88+108);
 b.writeUInt32LE(0x2000,88+128);b.writeUInt32LE(512,88+132);
 const section=88+240;b.write('.text',section);b.writeUInt32LE(0x1000,section+12);b.writeUInt32LE(512,section+16);b.writeUInt32LE(512,section+20);
 const r=section+40;b.write('.rsrc',r);b.writeUInt32LE(0x2000,r+12);b.writeUInt32LE(512,r+16);b.writeUInt32LE(1024,r+20);
 const sentinel=Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX','ascii'); sentinel.copy(b,512);const p=512+sentinel.length;
 b[p]=1;b[p+1]=9;b.write('1011'+(integrityEnabled?'1':'0')+'0000',p+2,'ascii');
 // This code constant must NOT be confused with a PE resource entry.
 Buffer.from('ElectronAsar','utf16le').copy(b,768);
 if(marker){
   const base=1024, typeName=120, idName=144, blob=200;
   b.writeUInt16LE(1,base+12); b.writeUInt32LE(0x80000000+typeName,base+16); b.writeUInt32LE(0x80000020,base+20);
   b.writeUInt16LE(1,base+32+12); b.writeUInt32LE(0x80000000+idName,base+32+16); b.writeUInt32LE(0x80000040,base+32+20);
   b.writeUInt16LE(1,base+64+14); b.writeUInt32LE(1033,base+64+16); b.writeUInt32LE(96,base+64+20);
   const resource=Buffer.from(JSON.stringify([{file:'resources\\app.asar',alg:'SHA256',value:headerHash}]),'utf8');
   b.writeUInt32LE(0x2000+blob,base+96);b.writeUInt32LE(resource.length,base+96+4);b.writeUInt32LE(1200,base+96+8);
   b.writeUInt16LE(9,base+typeName);Buffer.from('INTEGRITY','utf16le').copy(b,base+typeName+2);
   b.writeUInt16LE(12,base+idName);Buffer.from('ELECTRONASAR','utf16le').copy(b,base+idName+2);
   resource.copy(b,base+blob);
 }
 fs.writeFileSync(file,b);
}
function headerHash(file){const b=fs.readFileSync(file),n=b.readUInt32LE(12);return sha(b.subarray(16,16+n));}
function checkCopyExe(originalAsar,originalExe,copiedAsar,copiedExe){
 const a=fs.readFileSync(originalExe),b=fs.readFileSync(copiedExe);assert.equal(a.length,b.length);
 const old=headerHash(originalAsar),next=headerHash(copiedAsar);assert.notEqual(old,next);
 const o=a.indexOf(old,1024,'ascii');assert.ok(o>=1224);assert.equal(b.subarray(o,o+64).toString('ascii'),next);
 assert.deepEqual(a.subarray(0,o),b.subarray(0,o));assert.deepEqual(a.subarray(o+64),b.subarray(o+64));
}
module.exports={writeAsar,readAsar,check,writeExe,headerHash,checkCopyExe};
if(require.main===module) {const [cmd,...args]=process.argv.slice(2);if(cmd==='fixture'){writeAsar(args[0],args[1]);writeExe(args[2],args[3]==='true',args[4]==='true',args[5]==='wrong'?'0'.repeat(64):headerHash(args[0]));}else if(cmd==='check')check(...args);else if(cmd==='check-copy-exe')checkCopyExe(...args);else throw new Error('unknown command');}
