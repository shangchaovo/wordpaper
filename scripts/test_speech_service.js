'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createSpeechService,alignWordCues,cueAtTime}=require('../lib/speech');
const {mouthTarget,advanceMouth}=require('../lib/patrick-mouth');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'wordpaper-speech-service-'));
const boundaries=words=>words.map((text,i)=>({text,start:i*.5,end:i*.5+.4}));
const prepare=(service,text,voice)=>new Promise((resolve,reject)=>service.prepare(text,voice,(err,value)=>err?reject(err):resolve(value)));
(async()=>{
  const text='Go, go! Don’t miss café — 𐐀test.';
  const cues=alignWordCues(text,boundaries(['go','go',"don't",'miss','cafe','𐐀test']));
  assert.deepEqual(cues.map(c=>text.slice(c.from,c.to)),['Go','go','Don’t','miss','café','𐐀test']);
  assert.equal(cueAtTime(cues,.45),null,'silence must not highlight a guessed word');
  assert.equal(cueAtTime(cues,.55),cues[1]);
  assert.equal(cueAtTime(cues,999),null);
  console.log('PASS repeated words / punctuation / Unicode / genuine cue boundaries');
  const cue={text:'you',start:0,end:1};
  assert.equal(mouthTarget(-160,cue,true,true,false).open,0);
  assert.equal(mouthTarget(-12,null,true,true,false).open,0,'lips close between timed words');
  assert.equal(mouthTarget(-12,cue,true,false,false).open,0);
  assert.equal(mouthTarget(-12,cue,true,true,true).open,0);
  assert.ok(mouthTarget(-12,cue,true,true,false).open>mouthTarget(-37,cue,true,true,false).open);
  assert.ok(mouthTarget(-20,null,false,true,false).open>0,'offline audio still has a real envelope');
  let mouth={open:0,round:0},target=mouthTarget(-18,cue,true,true,false);
  mouth=advanceMouth(mouth,target,50);assert.ok(mouth.open>0 && mouth.open<target.open);
  for(let i=0;i<5;i++)mouth=advanceMouth(mouth,{open:0,round:0},50);
  assert.equal(mouth.open,0,'a pause must settle to a closed mouth within 250 ms');
  console.log('PASS lips follow amplitude / timed silence / smooth attack-release / fallback / reduced motion');

  const bin=path.join(temp,'bin');fs.mkdirSync(bin);fs.writeFileSync(path.join(bin,'edge-tts'),'');fs.writeFileSync(path.join(bin,'python'),'');
  const jobs=[];
  const service=createSpeechService({cacheDir:path.join(temp,'cache'),edgeBin:path.join(bin,'edge-tts'),
    execFile:(...args)=>jobs.push(args)});
  const a=prepare(service,'Hello world.','aria'),duplicate=prepare(service,'Hello world.','aria'),b=prepare(service,'Hello world.','guy');
  assert.equal(jobs.length,2,'same voice prewarm and click must share synthesis');
  function finish(job){const [,args,,cb]=job;fs.writeFileSync(args[4],'audio');fs.writeFileSync(args[5],JSON.stringify({cues:boundaries(['Hello','world'])}));cb(null);}
  finish(jobs[1]);finish(jobs[0]);
  const [one,two,other]=await Promise.all([a,duplicate,b]);
  assert.equal(one.file,two.file);assert.notEqual(one.file,other.file);
  assert.equal(one.cues[1].text,'world');assert.equal(one.cues[1].start,.5);
  assert.deepEqual(await prepare(service,'Hello world.','aria'),one);assert.equal(jobs.length,2);
  console.log('PASS concurrent synthesis / voice-specific cache / timing survives cache');

  const failed=prepare(service,'Offline sample','sonia');
  jobs.at(-1)[3](new Error('offline'));
  await assert.rejects(failed, /offline/);
  assert.equal(jobs.length,3,'offline errors must not launch a system voice');
  assert.equal(fs.existsSync(service.cacheFile('Offline sample','sonia')),false);
  const retry=prepare(service,'Offline sample','sonia');finish(jobs.at(-1));
  assert.equal((await retry).fallback,false);
  await assert.rejects(prepare(service,'anything','not-a-voice'));
  console.log('PASS no unsolicited system voice / online recovery / voice allowlist');

  // Wave 2: tts-cache/ TTL + maxBytes LRU pruning
  const pruneDir=path.join(temp,'prune-cache');
  fs.mkdirSync(pruneDir,{recursive:true});
  const pruner=createSpeechService({cacheDir:pruneDir,edgeBin:path.join(bin,'edge-tts'),maxCacheBytes:400,maxCacheAgeMs:60000,pruneIntervalMs:0});
  const now=Date.now();
  const payload100='a'.repeat(100);
  const meta50=JSON.stringify({cues:[],pad:'01234567890123456789012345678'});
  const entries=[
    {stem:'1'.repeat(64),ageMs:120000}, // expired (>60s)
    {stem:'2'.repeat(64),ageMs:30000},  // oldest unexpired -> evicted by 400B cap
    {stem:'3'.repeat(64),ageMs:20000},  // kept
    {stem:'4'.repeat(64),ageMs:10000},  // kept
  ];
  for(const e of entries){
    const mp3=path.join(pruneDir,`${e.stem}.mp3`);
    const meta=path.join(pruneDir,`${e.stem}.json`);
    fs.writeFileSync(mp3,payload100);
    fs.writeFileSync(meta,meta50);
    const t=new Date(now-e.ageMs);
    fs.utimesSync(mp3,t,t);
    fs.utimesSync(meta,t,t);
  }
  const pruneRes=await pruner.pruneCache(now);
  assert.equal(pruneRes.removed,2,'must evict 1 expired + 1 oldest over byte cap');
  assert.ok(pruneRes.totalBytes<=400,`totalBytes must be <= 400, got ${pruneRes.totalBytes}`);
  assert.equal(fs.existsSync(path.join(pruneDir,`${entries[0].stem}.mp3`)),false);
  assert.equal(fs.existsSync(path.join(pruneDir,`${entries[0].stem}.json`)),false);
  assert.equal(fs.existsSync(path.join(pruneDir,`${entries[1].stem}.mp3`)),false);
  assert.equal(fs.existsSync(path.join(pruneDir,`${entries[1].stem}.json`)),false);
  assert.equal(fs.existsSync(path.join(pruneDir,`${entries[2].stem}.mp3`)),true);
  assert.equal(fs.existsSync(path.join(pruneDir,`${entries[3].stem}.mp3`)),true);
  console.log('PASS tts-cache TTL + maxBytes LRU pruning');

})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>fs.rmSync(temp,{recursive:true,force:true}));
