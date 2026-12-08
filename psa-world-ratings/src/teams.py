import json,sys
sys.path.insert(0,'/mnt/project-files/world-team-champs-2026/series/source')
from data import *
RK=json.load(open('/mnt/project-files/world-team-champs-2026/series/source/ranks.json'))
rid={}
for g,f in (('M','male'),('W','female')):
    for x in json.load(open('/tmp/wtc/rk/%s.json'%f)): rid[(g,int(x['World Ranking']))]=(str(x['Id']),x['Name'])
def run(fn,minn=5,show=False):
    R=json.load(open(fn)); res={}
    for g,G in (('M',MEN),('W',WOMEN)):
        byid={p['id']:p for p in R[g]}
        order={p['id']:i+1 for i,p in enumerate([p for p in R[g] if p.get('w26',p['w'])+p.get('l26',p['l'])>=minn])}
        rows=[]
        for k,teams in G:
            for t,ps in teams:
                pl=[]
                for p in ps:
                    r=RK.get(p+'|'+t); i=rid.get((g,r)) if r else None
                    q=byid.get(i[0]) if i else None
                    n=(q.get('w26',q['w'])+q.get('l26',q['l'])) if q else 0
                    pl.append(dict(name=p,wr=r,rating=q['rating'] if q else None,n=n,w=q.get('w26',q['w']) if q else 0,l=q.get('l26',q['l']) if q else 0,pos=order.get(i[0]) if i else None))
                ok=sorted([x for x in pl if x['rating'] and x['n']>=minn],key=lambda x:-x['rating'])
                rows.append(dict(g=k,t=t,kr=KR[t],pl=pl,top=ok[:3],avg=sum(x['rating'] for x in ok[:3])/3 if len(ok)>=3 else None))
        ok=sorted([r for r in rows if r['avg']],key=lambda r:-r['avg'])
        for i,r in enumerate(ok,1): r['pos']=i
        res[g]=dict(ok=ok,no=[r for r in rows if not r['avg']],n=len([p for p in R[g] if p.get('w26',p['w'])+p.get('l26',p['l'])>=minn]))
        if show:
            for r in ok: print(g,r['pos'],r['kr'],round(r['avg']),[(x['name'].split()[-1],x['rating'],x['n']) for x in r['top']])
            for r in res[g]['no']: print(g,'-',r['kr'],[(x['name'].split()[-1],x['rating'],x['n']) for x in r['pl']])
    return res
if __name__=='__main__':
    run(sys.argv[1],int(sys.argv[2]),True)
