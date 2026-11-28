// Scrape KSF tournaments that are run on Oh My Play (squash.ohmyplay.com) instead of
// the 대한체육회 results portal — the 국가대표 / 청소년대표 선발전 — into
// data/ksf/ohmyplay.json.
//
//   node tools/scrape-ohmyplay.mjs              # the tournaments already in the file
//   node tools/scrape-ohmyplay.mjs 2270 2271    # add / refresh these tnmtIds
//
// The site is a single-page app; its data comes from m2.ohmyplay.com/rest/tournament/*:
//   info                         tournament name and dates
//   listSelectedPlayingCategory  the draws (풀리그 FL or 토너먼트 FT)
//   listGroup + listGroupMatchResult        a league draw's groups and matches
//   getPlayingCategoryRound + listTournamentInfoResult   a knockout draw, round by round
// Rows carry a name and a club/school but no 등록번호, so each name is matched here to
// a KSF player (data/ksf/players.json): same name and sex; when several remain, the one
// whose 소속 or 시도 agrees with the entry's club. Names that match no one, or several
// equally, are stored without an id (listed at the end) and are not rated; settle them
// in OVERRIDES.
//
// Walkovers and retirements (isOpponentRetired "W") are stored 0:0 with reason "기권",
// like the portal's forfeits, so they are not rated; the recorded points are kept.

import fs from 'node:fs'
import path from 'node:path'

const API = 'https://m2.ohmyplay.com/rest/tournament/'
const DIR = path.resolve('data/ksf')
const OUT = path.join(DIR, 'ohmyplay.json')
const DELAY_MS = 150

/** "name|club" → 등록번호, for entrants the automatic match cannot settle. */
const OVERRIDES = {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function post(p, body) {
  await sleep(DELAY_MS)
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(API + p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://squash.ohmyplay.com' },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw new Error(`${p} ${res.status}`)
      return res.json()
    } catch (e) {
      if (attempt >= 3) throw e
      await sleep(1000 * attempt)
    }
  }
}

// --- Player matching -------------------------------------------------------------
const merges = JSON.parse(fs.readFileSync(path.join(DIR, 'merges.json'), 'utf8')).merge
const alias = new Map(merges.flatMap((m) => m.ids.slice(1).map((id) => [id, m.ids[0]])))
const players = JSON.parse(fs.readFileSync(path.join(DIR, 'players.json'), 'utf8')).filter((p) => !alias.has(p.idNo))
const byName = new Map()
for (const p of players) byName.set(p.name, [...(byName.get(p.name) ?? []), p])
const SIDO = ['서울', '부산', '대구', '인천', '광주', '대전', '울산', '세종', '경기', '강원', '충북', '충남', '전북', '전남', '경북', '경남', '제주']
// Oh My Play writes clubs short ("언양고", "경북체육회", "남부안노을SC"); the portal writes them in full.
const core = (club) => club.replace(/(SC|스쿼시|체육회)$/i, '').replace(/\s/g, '')
const teamAgrees = (p, club) => {
  const c = core(club)
  return c.length >= 2 && p.teams.some((t) => t.replace(/\s/g, '').startsWith(c) || t.replace(/\s/g, '').includes(c))
}
const sidoOf = (club) => SIDO.find((s) => club.startsWith(s)) ?? null
const unmatched = new Map()
function findPlayer(name, club, sex) {
  const o = OVERRIDES[`${name}|${club}`]
  if (o) return o
  const pool = (byName.get(name) ?? []).filter((p) => !p.sex || p.sex === sex)
  if (pool.length === 1) return pool[0].idNo
  const score = (p) => (teamAgrees(p, club) ? 2 : 0) + (sidoOf(club) && p.sido === sidoOf(club) ? 1 : 0)
  const best = Math.max(0, ...pool.map(score))
  const top = pool.filter((p) => score(p) === best)
  if (best > 0 && top.length === 1) return top[0].idNo
  unmatched.set(`${name} (${club}, ${sex}) — ${pool.length ? `${pool.length} candidates` : 'no KSF player'}`, true)
  return null
}

// --- Divisions ----------------------------------------------------------------------
// 국가대표 선발전: "단식 / 남자 / 예선A조" → 남자 일반부, round 예선A조.
// 청소년대표 선발전: "남단 / 청소년대표 / 15세이하부" → 남자 15세이하부; 12세부 and the
// 꿈나무선수 draw (players of 12 and under) → 남자 12세이하부, round 꿈나무 풀리그.
function divisionOf(c) {
  const text = `${c.eventName} ${c.age} ${c.level}`
  const sex = /남/.test(c.eventName + c.age) ? '남자' : '여자'
  if (/청소년|꿈나무/.test(c.age)) {
    const level = /꿈나무/.test(c.age) ? '12세이하부' : c.level.replace(/^12세부$/, '12세이하부')
    return { sex, division: `${sex} ${level}`, stage: /꿈나무/.test(c.age) ? '꿈나무 ' : '' }
  }
  if (!/남자|여자/.test(c.age)) throw new Error(`unknown draw: ${text}`)
  return { sex, division: `${sex} 일반부`, stage: '', round: c.level }
}
const ymd = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`

function row(m, a, b, d, round) {
  const points = m.setScoreList.map((s) => [s.firstParticipantGame, s.secondParticipantGame]).filter(([x, y]) => x + y > 0)
  const forfeit = m.isOpponentRetired === 'W'
  return {
    date: ymd(m.matchDate),
    division: d.division,
    round,
    playerA: a.playerName, teamA: a.teamName, playerAId: findPlayer(a.playerName, a.teamName, d.sex),
    playerB: b.playerName, teamB: b.teamName, playerBId: findPlayer(b.playerName, b.teamName, d.sex),
    gamesA: forfeit ? 0 : points.filter(([x, y]) => x > y).length,
    gamesB: forfeit ? 0 : points.filter(([x, y]) => y > x).length,
    winner: m.winnerParticipantId === m.firstParticipantId ? 'A' : m.winnerParticipantId === m.secondParticipantId ? 'B' : null,
    points,
    reason: forfeit ? '기권' : null,
    matchId: m.matchId,
  }
}

async function scrape(tnmtId) {
  const info = await post('info', { tnmtId: String(tnmtId) })
  const cats = (await post('listSelectedPlayingCategory', { tnmtId: String(tnmtId) })).playingCategoryList
  const matches = []
  for (const c of cats) {
    const d = divisionOf(c)
    const q = { tnmtId: String(tnmtId), playingCategoryId: String(c.playingCategoryId) }
    if (c.tnmtTreeOption === 'FL') {
      for (const g of (await post('listGroup', q)).tnmgGroupList) {
        const res = await post('listGroupMatchResult', { ...q, groupId: g.groupId })
        const who = new Map(res.participantList.map((p) => [p.participantId, p.userList[0]]))
        const seen = new Map()
        for (const p of res.participantList) for (const m of p.matchList) seen.set(m.matchId, m)
        const round = d.round ?? `${d.stage}풀리그`
        for (const m of seen.values()) if (m.isPlaying === 'D') matches.push(row(m, who.get(m.firstParticipantId), who.get(m.secondParticipantId), d, round))
      }
    } else {
      const { maxRound } = await post('getPlayingCategoryRound', q)
      for (let r = maxRound; r >= 2; r /= 2) {
        for (const m of (await post('listTournamentInfoResult', { ...q, round: r })).matchList) {
          if (m.isPlaying !== 'D') continue
          // 국가대표 선발전's 1-2위/3-4위 "N경기" are one-match draws: keep the draw's name as the round.
          const round = d.round ?? (r === 2 ? '결승' : r === 4 ? '준결승' : `${r}강`)
          matches.push(row(m, m.firstUserList[0], m.secondUserList[0], d, round))
        }
      }
    }
  }
  matches.sort((x, y) => x.date.localeCompare(y.date) || x.matchId - y.matchId)
  return { tnmtId: Number(tnmtId), name: info.tnmtName, start: info.startDate.slice(0, 10), end: info.endDate.slice(0, 10), matches }
}

const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { events: [] }
const events = new Map(old.events.map((e) => [e.tnmtId, e]))
const wanted = process.argv.slice(2).map(Number)
for (const id of wanted.length ? wanted : [...events.keys()]) {
  const e = await scrape(id)
  events.set(e.tnmtId, e)
  const byDiv = {}
  for (const m of e.matches) byDiv[m.division] = (byDiv[m.division] ?? 0) + 1
  const forfeits = e.matches.filter((m) => m.reason).length
  console.log(`${e.tnmtId} ${e.name}: ${e.matches.length} singles (${forfeits} 기권) — ${Object.entries(byDiv).map(([d, n]) => `${d} ${n}`).join(', ')}`)
}
if (unmatched.size) console.log(`names not matched to a KSF player:\n  ${[...unmatched.keys()].join('\n  ')}`)
const sorted = [...events.values()].sort((a, b) => a.start.localeCompare(b.start))
fs.writeFileSync(OUT, JSON.stringify({ fetched: new Date().toISOString(), events: sorted }, null, 1) + '\n')
console.log(`→ ${path.relative(process.cwd(), OUT)}`)
