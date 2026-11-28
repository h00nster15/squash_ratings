// Game scores (11-7, 12-10 …) of the KSF results-portal singles, into data/ksf/scores.json.
// scrape-ksf.mjs reads only the games each side won; the points of each game are on the
// portal's match page (INF310.do, 세부전적), one page per match, so this is slow
// (~1 s a match). Some tournaments have no 세부전적 at all; after a few empty pages a
// tournament is skipped.
//
//   node tools/scrape-ksf-scores.mjs                # tournaments since the rating window, not yet in the file
//   node tools/scrape-ksf-scores.mjs 202615131 …    # these toCd (re-read)
//
// build-ladder.mts matches each row to data/ksf/matches.json by toCd, round and both names.

import fs from 'node:fs'
import path from 'node:path'

const BASE = 'https://result.sports.or.kr/SQ'
const DIR = path.resolve('data/ksf')
const OUT = path.join(DIR, 'scores.json')
const SINCE_MONTHS = 42 // a little more than build-ladder's 36-month window
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function req(url, body, json) {
  for (let attempt = 1; ; attempt++) {
    try {
      await sleep(100)
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': json ? 'application/json; charset=UTF-8' : 'application/x-www-form-urlencoded' },
        body: json ? JSON.stringify(body) : new URLSearchParams(body),
      })
      if (!res.ok) throw new Error(`${url} ${res.status}`)
      return json ? res.json() : res.text()
    } catch (e) {
      if (attempt >= 3) throw e
      await sleep(2000 * attempt)
    }
  }
}
const unescapeHtml = (s) => s.replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&')
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

/** "11 1셋트 4 11 2셋트 0" → [[11,4],[11,0]] — the first 세부전적 block, left player first. */
function gameScores(html) {
  const t = text(html)
  const i = t.indexOf('세부전적')
  const j = t.indexOf('경기팀', i)
  if (i < 0) return []
  return [...t.slice(i, j < 0 ? undefined : j).matchAll(/(\d+) \d+\s*(?:셋트|set|SET|세트) (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])])
}

async function tournamentScores(toCd) {
  const html = await req(`${BASE}/INF202.do`, { classCd: '41', toCd, pageIndex: '1' })
  const rows = []
  let empty = 0
  for (const [, k, d] of html.matchAll(/fnEventSchedule\('([^']*)',\s*'([^']*)'\)/g)) {
    const kindCd = unescapeHtml(k)
    const schedule = await req(`${BASE}/api/schedules.do`, { classCd: '41', toCd, kindCd, detailClassCd: d }, true).catch(() => [])
    for (const e of schedule) {
      if (e.detailClassNm !== '개인전' || !e.korNmL || !e.korNmR) continue
      if (Number(e.scoreL) + Number(e.scoreR) === 0) continue
      const q = { classCd: '41', toCd, kindCd, detailClassCd: d, gubun: e.gubun }
      if (e.gubun === 'T') q.rhCd = e.rhCd
      else Object.assign(q, { nslRound: e.nslRound, groupCd: e.groupCd, gameCd: e.gameCd })
      const points = gameScores(await req(`${BASE}/INF310.do`, q))
      if (!points.length && !rows.some((r) => r.points.length) && ++empty >= 4) return rows // no 세부전적 in this tournament
      rows.push({ division: e.kindNm, round: e.rhNm, playerA: e.korNmL, playerB: e.korNmR, points })
    }
  }
  return rows
}

const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { tournaments: {} }
const tournaments = JSON.parse(fs.readFileSync(path.join(DIR, 'tournaments.json'), 'utf8'))
const since = new Date()
since.setMonth(since.getMonth() - SINCE_MONTHS)
const wanted = process.argv.slice(2)
const todo = wanted.length
  ? wanted
  : tournaments.filter((t) => (t.start ?? '') >= since.toISOString().slice(0, 10) && !(t.toCd in old.tournaments)).map((t) => t.toCd)
for (const toCd of todo) {
  const rows = await tournamentScores(toCd)
  old.tournaments[toCd] = rows.filter((r) => r.points.length)
  console.log(`${toCd}: ${rows.length} singles read, ${old.tournaments[toCd].length} with game scores`)
}
fs.writeFileSync(OUT, JSON.stringify({ fetched: new Date().toISOString(), tournaments: old.tournaments }) + '\n')
console.log(`→ ${path.relative(process.cwd(), OUT)}`)
