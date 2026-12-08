import fs from 'node:fs'
import { computeHybrid } from '../squash_ratings/src/rating/hybrid.ts'
import { formatWeight } from '../squash_ratings/src/rating/squash.ts'
const rd=(f:string,y:number)=>fs.readFileSync(f,'utf8').split('\n').filter(Boolean).map(l=>({...JSON.parse(l),year:y}))
const R = [...(process.env.WARM?rd('raw2025.jsonl',2025):[]),...rd('raw.jsonl',2026)]
const RO: Record<string,number> = {'Round 1':1,'Round 2':2,'Round 3':3,'Quarter final':4,'Semi final':5,'Final':6}
const pad=(n:number)=>String(n).padStart(2,'0')
const weekOf=(d:string)=>{const t=new Date(d+'T00:00:00Z');const wd=(t.getUTCDay()+6)%7;t.setUTCDate(t.getUTCDate()-wd);return t.toISOString().slice(0,10)}
const out:any={}
for (const G of ['M','W']) {
  const names=new Map<string,string>(); const ms:any[]=[]; let skipped=0
  const ts=R.filter(r=>r.matches?.length).sort((a,b)=>a.year-b.year||a.mon-b.mon||a.day-b.day)
  for (const t of ts) { const date=`${t.year}-${pad(t.mon)}-${pad(t.day)}`
    const tm=t.matches.filter((m:any)=>m.g===G).sort((a:any,b:any)=>(RO[a.round]??9)-(RO[b.round]??9))
    tm.forEach((m:any,i:number)=>{ const [a,b]=m.ps||[]
      if(!a||!b||!a.id||!b.id||a.name==='BYE'||b.name==='BYE'){skipped++;return}
      const ga=+a.res[0]||0, gb=+b.res[0]||0
      const sc=(p:any)=>p.res.slice(1).filter((x:string)=>/^\d+$/.test(x)).map(Number)
      const pa=sc(a).reduce((s:number,x:number)=>s+x,0), pb=sc(b).reduce((s:number,x:number)=>s+x,0)
      if(Math.max(ga,gb)<2||ga===gb||pa+pb===0||(a.w!==(ga>gb))){skipped++;return}
      names.set(a.id,a.name);names.set(b.id,b.name)
      ms.push({id:`${t.href}|${G}|${i}`,date:weekOf(date),playerAId:a.id,playerBId:b.id,gamesA:ga,gamesB:gb,pointsA:pa,pointsB:pb,weight:formatWeight(ga,gb)}) }) }
  let players:any[]=[...names].map(([id,name])=>({id,name}))
  let rated:any[]=[]
  const PASSES=+(process.env.PASSES||1)
  for(let k=0;k<PASSES;k++){ rated=computeHybrid(players,ms).players; const mp=new Map(rated.map(p=>[p.id,p.rating])); players=players.map(p=>({id:p.id,name:p.name,startRating:mp.get(p.id)})) }
  console.log(G,'players',players.length,'matches',ms.length,'skipped',skipped,'periods',new Set(ms.map(m=>m.date)).size)
  const c26=new Map<string,number[]>();for(const m of ms){if(m.date<'2025-12-29')continue;for(const [id,w] of [[m.playerAId,m.gamesA>m.gamesB],[m.playerBId,m.gamesB>m.gamesA]] as any){const c=c26.get(id)||[0,0];c[w?0:1]++;c26.set(id,c)}}
  out[G]=rated.map(p=>({w26:(c26.get(p.id)||[0,0])[0],l26:(c26.get(p.id)||[0,0])[1],id:p.id,name:p.name,rating:Math.round(p.rating),glicko:Math.round(p.glicko),elo:Math.round(p.elo),rd:Math.round(p.rd),n:p.matches,w:p.wins,l:p.losses,last:p.lastPlayed}))
  console.log(out[G].filter((p:any)=>p.w26+p.l26>0).slice(0,30).map((p:any,i:number)=>`${i+1} ${p.name} ${p.rating} (26: ${p.w26}-${p.l26}) rd${p.rd}`).join('\n'))
}
fs.writeFileSync(`ratings_${process.env.WARM?'warm':'p'+(process.env.PASSES||1)}.json`,JSON.stringify(out))
