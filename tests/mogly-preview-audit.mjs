import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import worker, { PreviewLedger } from '../workers/api/src/worker.js';

globalThis.crypto ??= webcrypto;
const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
function slice(from, to) {
  const start = html.indexOf(from);
  const stop = html.indexOf(to, start);
  assert.ok(start >= 0 && stop > start);
  return html.slice(start, stop);
}
const data = new Map();
const ui = vm.createContext({
  localStorage: { getItem: k => data.get(k), setItem: (k,v) => data.set(k,v) },
  quizHaptic(){}, quizRender(){}, window:{}
});
vm.runInContext([
  slice('const FM_PREF_GOALS', 'const FM_PREF_CONCERNS'),
  slice('const QUIZ_KEY =', 'function quizSetDone'),
  slice('function quizPick(', 'function quizContinue(')
].join('\n'),ui);
for (const goal of ['jawline','eyes','debloat','glowup']) {
  ui.quizPick('goals',goal,'single');
  const a = JSON.parse(data.get('facemax_quiz_v2')).answers;
  assert.deepEqual(a.goals,[goal]);
  assert.equal(a.goal,goal);
}
assert.equal(ui._fmNormalizeGoalAnswers({goals:[]}).goal,null);
assert.deepEqual([...ui._fmNormalizeGoalAnswers({concerns:'eyebags'}).concerns],['eyebags']);
assert.ok(!html.includes('id="quizPaywall"') && !html.includes('generateResilientBiometrics'));
assert.ok(!slice('<section id="prePay"', '</section>').includes('quizBuyPlan'));
assert.ok(!slice('window.shareResultCard =','window.downloadResultCard =').includes('/100'));

const kv = new Map();
const env = { OPENROUTER_API_KEY:'mock', PREMIUM_KV:kv };
kv.put = async (k,v) => kv.set(k,v);
kv.delete = async key => Map.prototype.delete.call(kv,key);
const rows = new Map();
let pending = Promise.resolve();
const storage = {
  get: key => Array.isArray(key) ? new Map(key.map(k => [k,rows.get(k)])) : rows.get(key),
  put: (key,v) => typeof key === 'string' ? rows.set(key,v) : Object.entries(key).forEach(([k,v])=>rows.set(k,v)),
  delete: keys => [keys].flat().forEach(k=>rows.delete(k)),
  transaction(fn) {
    const result = pending.then(()=>fn(this));
    pending = result.catch(()=>{});
    return result;
  }
};
const ledger = new PreviewLedger({storage},env);
env.PREVIEWS = { idFromName: name=>name, get:()=>({fetch:(req,opts)=>ledger.fetch(new Request(req,opts))}) };
const base = {user_id:'one', device_id:'0123456789abcdef'};
async function post(path,body={}) {
  const request = new Request('https://test/api/'+path, {method:'POST',body:JSON.stringify({...base,...body})});
  const res = await worker.fetch(request,env);
  return {status:res.status, ...await res.json()};
}
const photo = {image:'data:image/jpeg;base64,YWJj',gender:'female',consent:true,adult:true};
const scores = {skin:45, cheekbones:90, eye_area:73, jawline:61, hair:91, harmony:76,
  lips:70, nose:71, symmetry:74, face_shape:65, photo_angle:68, improvement_potential:99};
const items = ['One','Two','Three'].map(title=>({title,text:'A finding.'}));
const report = {overall_score:66,scores,summary:'Full report',fastest_upgrade:items[0],
  photo_check:'Light',haircut:'Hair',jawline:'Posture',skin:'Care',photo_angle:'Angle',
  strengths:items,weak_points:items,key_points:['One | First point','Two | Second point','Three | Third point']};
let scans=0, voices=0;
const originalFetch=globalThis.fetch;
globalThis.fetch=async (url,init)=>{
  const body=JSON.parse(init.body);
  if (body.audio) {
    voices++;
    const line=body.messages.at(-1).content;
    assert.match(line,/Cheekbones.*Skin/);
    assert.doesNotMatch(line,/injected/);
    const chunk=Buffer.alloc(24000,24).toString('base64');
    const delta=JSON.stringify({choices:[{delta:{audio:{data:chunk}}}]});
    return new Response(('data: '+delta+'\n\n').repeat(24)+'data: [DONE]\n\n');
  }
  scans++;
  const payload=scans===1 ? {no_face:true} : report;
  return Response.json({choices:[{message:{content:JSON.stringify(payload)}}]});
};
try {
  assert.equal((await post('preview-scan',{...photo,adult:false})).status,400);
  assert.equal((await post('preview-scan',{...photo,consent:false})).status,400);
  assert.equal((await post('preview-voice')).status,404);
  assert.equal((await post('preview-scan',photo)).status,422);
  const attempts = await Promise.all([post('preview-scan',photo),post('preview-scan',photo)]);
  const result = attempts.find(p=>p.preview);
  assert.deepEqual(Object.keys(result.preview).sort(),['opportunity','overall','strongest','tip']);
  assert.equal(result.preview.strongest,'Cheekbones');
  assert.equal(result.preview.opportunity,'Skin');
  assert.equal(result.preview.overall,66);
  assert.deepEqual(result.data.scores, scores);
  assert.equal((await post('preview-scan',photo)).cached,true);
  assert.equal((await post('preview-scan',{...photo,user_id:'two'})).status,409);
  assert.equal((await post('preview-scan',{...photo,device_id:'different_device'})).status,409);
  assert.equal(scans,2);
  assert.equal((await post('preview-report',{premium:true,unlocked:true})).status,402);
  assert.equal((await post('preview-voice',{user_id:'two'})).status,404);
  const clips = await Promise.all([post('preview-voice',{text:'injected'}),post('preview-voice')]);
  const clip = clips.find(c=>c.audio_base64);
  assert.equal(clip.seconds,12);
  assert.equal((await post('preview-voice')).audio_base64,clip.audio_base64);
  assert.equal(voices,1);
  kv.set('premium:one',JSON.stringify({source:'revenuecat',premium_until:Date.now()+3600000}));
  assert.deepEqual((await post('preview-report')).data.scores,scores);
  assert.equal(scans,2);
  assert.equal((await post('event',{event:'arbitrary'})).status,400);
  assert.equal((await post('event',{event:'first_scan_done',image:photo.image})).status,200);
  const events=[...kv.entries()].filter(([k])=>k.startsWith('funnel:'));
  assert.equal(events.length,1);
  assert.match(events[0][0],/^funnel:\d{4}-\d\d-\d\d:first_scan_done:[a-f0-9-]+$/);
  assert.equal(events[0][1],'1');
  assert.equal((await post('delete-account')).status,200);
  assert.equal((await post('preview-voice')).status,404);
  assert.equal((await post('preview-scan',photo)).status,409);
  assert.ok(!JSON.stringify([...rows]).includes('Full report'));
} finally { globalThis.fetch=originalFetch; }
console.log('PASS: quiz persistence, consent, concurrent preview, voice replay, unlock, analytics and deletion');
