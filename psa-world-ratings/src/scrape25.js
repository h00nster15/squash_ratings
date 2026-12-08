const {chromium}=require('/opt/node22/lib/node_modules/playwright');const fs=require('fs');
const list=JSON.parse(fs.readFileSync('/tmp/t2025.json'));const OUT='/home/user/psa2026/raw2025.jsonl';
const done=new Set(fs.existsSync(OUT)?fs.readFileSync(OUT,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l).href):[]);
function parse(h){
 const i=h.indexOf('main_tabs draw" id="draw"');if(i<0)return {err:'nodraw'};
 let j=h.indexOf('new-tab-content main_tabs',i+30);if(j<0)j=h.length;const s=h.slice(i,j);
 const out=[];const parts=s.split(/tab-content gender_tabs (mens|womens)/);
 for(let k=1;k<parts.length;k+=2){const g=parts[k]==='mens'?'M':'W';const rounds=parts[k+1].split('round-heading');
  for(let r=1;r<rounds.length;r++){const name=(rounds[r].match(/>\s*([^<]+?)\s*</)||[])[1];const ms=rounds[r].split('<div class="match">');
   for(let m=1;m<ms.length;m++){const ps=[...ms[m].matchAll(/match-player\s+(winner)?\s*player-(\d*)"\s*title="([^"]*)"([\s\S]*?)(?=match-player\s+(?:winner)?\s*player-|$)/g)].map(x=>({w:!!x[1],id:x[2],name:x[3],res:[...x[4].matchAll(/match-player-result\s*">\s*([^<\s]*)\s*</g)].map(y=>y[1])}));
    const dt=(ms[m].match(/(\d{1,2} [A-Z]{3} \d{4})/)||[])[1]||null;
    out.push({g,round:name,ps,dt});}}}
 const title=(h.match(/<title>([^<]*)/)||[])[1];const dates=(h.match(/(\d{1,2} \w{3} - \d{1,2} \w{3})/)||[])[1];
 return {title,dates,matches:out};}
(async()=>{const b=await chromium.launch();const c=await b.newContext();const q=list.filter(t=>!done.has(t.href));console.log('todo',q.length);
 let n=0;const t0=Date.now();
 async function worker(){while(q.length&&Date.now()-t0<530000){const t=q.shift();let rec;
  for(let a=0;a<3;a++){try{const r=await c.request.get(t.href,{timeout:60000});if(r.status()!=200)throw new Error('status '+r.status());rec=parse(await r.text());break;}catch(e){rec={err:String(e.message).slice(0,80)};await new Promise(r=>setTimeout(r,2000));}}
  if(!rec.err||rec.err==='nodraw')fs.appendFileSync(OUT,JSON.stringify({href:t.href,row:t.row,mon:t.mon,day:t.day,...rec})+'\n');else console.log('FAIL',t.href,rec.err);
  if(++n%50==0)console.log(n,Math.round((Date.now()-t0)/1000)+'s');}}
 await Promise.all([worker(),worker(),worker()]);console.log('left',q.length);await b.close();})();
