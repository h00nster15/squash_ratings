import fs from 'node:fs'
import { computeHybrid } from '../squash_ratings/src/rating/hybrid.ts'
import { formatWeight } from '../squash_ratings/src/rating/squash.ts'
const rd=(f:string,y:number)=>fs.readFileSync(f,'utf8').split('\n').filter(Boolean).map(l=>({...JSON.parse(l),year:y}))
const R25=rd('raw2025.jsonl',2025), R26=rd('raw.jsonl',2026)
const RO: Record<string,number> = {'Round 1':1,'Round 2':2,'Round 3':3,'Quarter final':4,'Semi final':5,'Final':6}
const pad=(n:number)=>String(n).padStart(2,'0')
const weekOf=(d:string)=>{const t=new Date(d+'T00:00:00Z');const wd=(t.getUTCDay()+6)%7;t.setUTCDate(t.getUTCDate()-wd);return t.toISOString().slice(0,10)}

function build(R:any[],G:string){
  const names=new Map<string,string>(); const ms:any[]=[]
  const ts=R.filter(r=>r.matches?.length).sort((a,b)=>a.year-b.year||a.mon-b.mon||a.day-b.day)
  for (const t of ts) { const date=`${t.year}-${pad(t.mon)}-${pad(t.day)}`
    const tm=t.matches.filter((m:any)=>m.g===G).sort((a:any,b:any)=>(RO[a.round]??9)-(RO[b.round]??9))
    tm.forEach((m:any,i:number)=>{ const [a,b]=m.ps||[]
      if(!a||!b||!a.id||!b.id||a.name==='BYE'||b.name==='BYE')return
      const ga=+a.res[0]||0, gb=+b.res[0]||0
      const sc=(p:any)=>p.res.slice(1).filter((x:string)=>/^\d+$/.test(x)).map(Number)
      const pa=sc(a).reduce((s:number,x:number)=>s+x,0), pb=sc(b).reduce((s:number,x:number)=>s+x,0)
      if(Math.max(ga,gb)<2||ga===gb||pa+pb===0||(a.w!==(ga>gb)))return
      names.set(a.id,a.name);names.set(b.id,b.name)
      ms.push({id:`${t.href}|${G}|${i}`,date:weekOf(date),playerAId:a.id,playerBId:b.id,gamesA:ga,gamesB:gb,pointsA:pa,pointsB:pb,weight:formatWeight(ga,gb)}) }) }
  return {names,ms}
}
const TIERS:[number,number][]=JSON.parse(process.env.TIERS||'[[10,1900],[25,1800],[50,1700],[100,1600],[200,1500]]')
const REST=+(process.env.REST||1400)
const out:any={}, seedOut:any={}
for (const G of ['M','W']) {
  const y25=build(R25,G)
  const r25=computeHybrid([...y25.names].map(([id,name])=>({id,name})),y25.ms).players.filter((p:any)=>p.matches>=5).sort((a:any,b:any)=>b.rating-a.rating)
  const seed=new Map<string,{rank:number,start:number}>()
  r25.forEach((p:any,i:number)=>{const rank=i+1;const t=TIERS.find(([n])=>rank<=n);seed.set(p.id,{rank,start:t?t[1]:REST})})
  seedOut[G]=r25.slice(0,60).map((p:any,i:number)=>`${i+1} ${p.name} ${Math.round(p.rating)} (${p.wins}-${p.losses})`)
  const y26=build(R26,G)
  const players=[...y26.names].map(([id,name])=>({id,name,startRating:seed.get(id)?.start??REST}))
  const rated=computeHybrid(players,y26.ms).players
  console.log(G,'2025 ranked',r25.length,'2026 players',players.length,'matches',y26.ms.length,'seeded',players.filter(p=>seed.has(p.id)).length)
  out[G]=rated.map((p:any)=>({w26:p.wins,l26:p.losses,id:p.id,name:p.name,rating:Math.round(p.rating),glicko:Math.round(p.glicko),elo:Math.round(p.elo),rd:Math.round(p.rd),n:p.matches,w:p.wins,l:p.losses,last:p.lastPlayed,seedRank:seed.get(p.id)?.rank??null,start:seed.get(p.id)?.start??REST})).sort((a:any,b:any)=>b.rating-a.rating)
  console.log(out[G].filter((p:any)=>p.n>=10).slice(0,25).map((p:any,i:number)=>`${i+1} ${p.name} ${p.rating} (${p.w}-${p.l}) seed#${p.seedRank} start${p.start}`).join('\n'))
}
fs.writeFileSync(process.env.OUT||'ratings_seed.json',JSON.stringify(out)); fs.writeFileSync('seed_rank_2025.json',JSON.stringify(seedOut,null,1))
