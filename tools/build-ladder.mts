// Build the KSF ladders from the scraped dataset.
//
//   node tools/build-ladder.mts
//
// Reads data/ksf/{matches,players}.json (plus festival.json and ohmyplay.json), runs the hybrid rating (src/rating/
// hybrid.ts) and writes
//   data/ksf/ladder.json           players + one rating table per ladder × term
//   data/ksf/matches-compact.json  per-match rows for the player pages
//
// Ladders are rated SEPARATELY, because a junior draw carries no information
// about adult strength: a 46-6 record in a girls' U18 draw proves dominance of
// that pool and nothing else. So
//   open    – the national (senior) ladder: 일반부 draws only. A student
//             appears here only through such results, starting from their
//             student rating less a drop (see GRAD_DROP), provisional until
//             they have a few.
//   student – 12세이하 / 15세이하 / 18세이하 / 대학부 draws, one pool: players
//             link the age groups as they move up (U18 → 대학부 especially),
//             whereas 대학부 is barely linked to 일반부 (1-18 in open draws).
//             Only players who are still students (see isStudentNow: 소속 and
//             results, ignoring 전국체전 / 코리아오픈 / 실업선수권 / 선발전 in
//             일반부) and have not aged out are LISTED; everyone's matches
//             still count.
// Every match belongs to exactly one ladder. Each tournament is one rating
// period. Team events, doubles and walkovers (0-0) are skipped.

import fs from 'node:fs'
import path from 'node:path'
import { blend, computeHybrid, GLICKO_SHARE } from '../src/rating/hybrid.ts'
import { FORMAT_WEIGHT, formatWeight } from '../src/rating/squash.ts'
import type { Match, Player } from '../src/rating/types.ts'

const DIR = path.resolve('data/ksf')

const OPEN = { key: 'open', label: '국가 (일반부)' }
const STUDENT = { key: 'student', label: '학생부' }
const isStudentDivision = (division: string) => /(12|15|18)세이하|대학부/.test(division)
/** Which ladder a division's matches belong to. */
const ladderOf = (division: string) => (isStudentDivision(division) ? STUDENT.key : OPEN.key)
/** Oldest age (in the current year) still listed on the student ladder, by kind of draw last played. */
const MAX_AGE = { junior: 18, university: 26 }

// Ratings use only the last RATING_MONTHS of results. The shorter terms do not
// re-rate anyone: every player keeps the same current rating, and the term adds
// how far it moved inside that window plus the window's win–loss record.
const RATING_MONTHS = 36
// A rating only counts once there is a body of results behind it. Below these counts
// (or with no match at all inside a shorter term) the player stays on the term but is
// marked unqualified, which the app shows as inactive — their matches still move
// everyone else's rating, and their own page still shows every result.
const MIN_MATCHES: Record<string, number> = { y3: 6, y1: 3, m6: 2, m3: 0 }

const TERMS: { key: string; label: string; months: number }[] = [
  { key: 'y3', label: '3 years', months: RATING_MONTHS },
  { key: 'y1', label: '1 year', months: 12 },
  { key: 'm6', label: '6 months', months: 6 },
  { key: 'm3', label: '3 months', months: 3 },
]

interface RawMatch {
  toCd: string
  tournament: string
  date: string
  division: string
  round: string | null
  playerAId: string | null
  playerBId: string | null
  gamesA: number | null
  gamesB: number | null
}

interface RawPlayer {
  idNo: string
  name: string
  birthYear: number | null
  sex: string | null
  teams: string[]
  sido: string | null
}

const rawMatches: RawMatch[] = JSON.parse(fs.readFileSync(path.join(DIR, 'matches.json'), 'utf8'))
let rawPlayers: RawPlayer[] = JSON.parse(fs.readFileSync(path.join(DIR, 'players.json'), 'utf8'))

// --- One person, several 등록번호 -------------------------------------------
// The portal gives an entrant with no registration a throwaway id (98…, an empty
// profile), so a player can hold a real number and a temporary one per event —
// and their record arrives split in two. data/ksf/merges.json lists the pairs
// settled by 소속 and by never appearing in the same draw; each id there is
// rewritten to the first one, before anything is rated. Its "review" list is
// deliberately not applied.
const { merge: MERGES } = JSON.parse(fs.readFileSync(path.join(DIR, 'merges.json'), 'utf8')) as {
  merge: { name: string; birthYear: number; ids: string[]; why: string }[]
}
const alias = new Map<string, string>()
for (const m of MERGES) for (const id of m.ids.slice(1)) alias.set(id, m.ids[0])
const realId = (id: string | null) => (id && alias.get(id)) ?? id
for (const m of rawMatches) {
  m.playerAId = realId(m.playerAId)
  m.playerBId = realId(m.playerBId)
}
for (const p of rawPlayers) {
  const keep = alias.get(p.idNo) && rawPlayers.find((q) => q.idNo === alias.get(p.idNo))
  if (!keep) continue
  for (const t of p.teams) if (!keep.teams.includes(t)) keep.teams.push(t)
  keep.sido ??= p.sido
  keep.sex ??= p.sex
  keep.birthYear ??= p.birthYear
}
const merged = rawPlayers.length
rawPlayers = rawPlayers.filter((p) => !alias.has(p.idNo))
if (alias.size) console.log(alias.size + ' 등록번호 merged into ' + MERGES.length + ' people (' + merged + ' → ' + rawPlayers.length + ' players)')

// --- 전국체육대회 ---------------------------------------------------------------
// data/ksf/festival.json (tools/scrape-festival.mjs) holds the festival's singles; it is
// not on the KSF portal. Its rows carry a name, 시도 and 소속 but no 등록번호, so each
// name is matched to a player in the KSF data: same name and sex, of an age for the draw
// (18세이하부: 13–19 that year), and when several remain, the one whose 시도 or 소속 agrees.
// A name that matches no one, or several equally, is left out (listed below). Each
// festival is one tournament, like any other.
const FESTIVAL_FILE = path.join(DIR, 'festival.json')
if (fs.existsSync(FESTIVAL_FILE)) {
  const festival = JSON.parse(fs.readFileSync(FESTIVAL_FILE, 'utf8')) as {
    events: {
      gameno: number
      year: number
      name: string
      matches: {
        date: string; division: string; round: string | null
        playerA: string; sidoA: string; teamA: string | null
        playerB: string; sidoB: string; teamB: string | null
        gamesA: number | null; gamesB: number | null
      }[]
    }[]
  }
  const byName = new Map<string, RawPlayer[]>()
  for (const p of rawPlayers) byName.set(p.name, [...(byName.get(p.name) ?? []), p])
  const school = (team: string | null) => (team ?? '').replace(/\[\d+\]$/, '').trim()
  const find = (name: string, sido: string, team: string | null, division: string, year: number) => {
    const sex = division.slice(0, 2)
    const junior = /18세이하/.test(division)
    const pool = (byName.get(name) ?? []).filter(
      (p) => (!p.sex || p.sex === sex) && (!junior || !p.birthYear || (year - p.birthYear >= 13 && year - p.birthYear <= 19)),
    )
    if (pool.length <= 1) return pool[0]?.idNo ?? null
    const score = (p: RawPlayer) => (p.sido === sido ? 1 : 0) + (team && p.teams.some((t) => t.includes(school(team))) ? 2 : 0)
    const best = Math.max(...pool.map(score))
    const top = pool.filter((p) => score(p) === best)
    return best > 0 && top.length === 1 ? top[0].idNo : null
  }
  const missing = new Map<string, number>()
  let added = 0
  for (const e of festival.events) {
    for (const f of e.matches) {
      const a = find(f.playerA, f.sidoA, f.teamA, f.division, e.year)
      const b = find(f.playerB, f.sidoB, f.teamB, f.division, e.year)
      for (const [id, name, sido] of [[a, f.playerA, f.sidoA], [b, f.playerB, f.sidoB]] as const) {
        if (!id) missing.set(`${name} (${sido}, ${f.division})`, (missing.get(`${name} (${sido}, ${f.division})`) ?? 0) + 1)
      }
      const row: RawMatch = {
        toCd: `NF-${e.gameno}`, tournament: e.name, date: f.date, division: f.division, round: f.round,
        playerAId: a, playerBId: b, gamesA: f.gamesA, gamesB: f.gamesB,
      }
      const at = rawMatches.findIndex((m) => m.date > f.date)
      rawMatches.splice(at < 0 ? rawMatches.length : at, 0, row)
      if (a && b) added++
    }
  }
  console.log(`${added} 전국체전 singles added (${festival.events.map((e) => `${e.year} ${e.matches.length}`).join(', ')})`)
  if (missing.size) console.log(`  names not matched to a KSF player: ${[...missing.keys()].join(', ')}`)
}

// --- Oh My Play ---------------------------------------------------------------------
// data/ksf/ohmyplay.json (tools/scrape-ohmyplay.mjs) holds the KSF tournaments run on
// squash.ohmyplay.com rather than the results portal (국가대표 / 청소년대표 선발전).
// The scraper has already matched each name to a 등록번호; unmatched entrants have no
// id and are left out like any unidentified row. Walkovers are stored 0:0, so not rated.
const OHMYPLAY_FILE = path.join(DIR, 'ohmyplay.json')
if (fs.existsSync(OHMYPLAY_FILE)) {
  const omp = JSON.parse(fs.readFileSync(OHMYPLAY_FILE, 'utf8')) as {
    events: {
      tnmtId: number
      name: string
      matches: {
        date: string; division: string; round: string | null
        playerAId: string | null; playerBId: string | null
        gamesA: number; gamesB: number
      }[]
    }[]
  }
  const counts: string[] = []
  for (const e of omp.events) {
    let added = 0
    for (const f of e.matches) {
      const row: RawMatch = {
        toCd: `OMP-${e.tnmtId}`, tournament: e.name, date: f.date, division: f.division, round: f.round,
        playerAId: realId(f.playerAId), playerBId: realId(f.playerBId), gamesA: f.gamesA, gamesB: f.gamesB,
      }
      const at = rawMatches.findIndex((m) => m.date > f.date)
      rawMatches.splice(at < 0 ? rawMatches.length : at, 0, row)
      if (row.playerAId && row.playerBId && f.gamesA + f.gamesB > 0) added++
    }
    counts.push(`${e.name} ${added}/${e.matches.length}`)
  }
  console.log(`Oh My Play singles added (rated/all): ${counts.join(', ')}`)
}

const now = new Date()
const since = (months: number) => {
  const d = new Date(now)
  d.setMonth(d.getMonth() - months)
  return d.toISOString().slice(0, 10)
}
const RATING_SINCE = since(RATING_MONTHS)

type Singles = RawMatch & { playerAId: string; playerBId: string; gamesA: number; gamesB: number }
/** Every singles match, oldest first; only those on/after RATING_SINCE are rated. */
// A squash match is at most best of five, so no side can win four games: a row that
// says otherwise is a typo in the portal and is dropped rather than rated (owner,
// 2026-09-24, about 2024-03-21 남자 15세이하 결승 "1:4").
const impossible = (m: RawMatch) => Math.max(m.gamesA ?? 0, m.gamesB ?? 0) > 3
const allSingles = rawMatches.filter(
  (m): m is Singles =>
    !!m.playerAId && !!m.playerBId && m.playerAId !== m.playerBId &&
    m.gamesA != null && m.gamesB != null && m.gamesA + m.gamesB > 0 && !impossible(m),
)
for (const m of rawMatches.filter(impossible)) {
  console.log(`dropped (impossible score): ${m.date} ${m.division} ${m.round} ${m.playerA} ${m.gamesA}:${m.gamesB} ${m.playerB}`)
}
const singles = allSingles.filter((m) => m.date >= RATING_SINCE)

// --- Where a player enters a pool --------------------------------------------
// The age groups inside the student pool barely play each other, so with a
// common start a rating only says where a player stands among their own draw
// — a 12세이하 champion at 1750 reads as a 대학부 contender. Rather than cap
// anyone, each player enters the pool at the level of the FIRST draw they
// played in the rating window (the open ladder has one level). Dominating a
// younger draw then lands a notch below the next group's middle; beating
// older players is the way past it, and nothing stops the climb — the start
// only sets where it begins. Players carry their rating up as they age.
const START_RATING: [RegExp, number][] = [
  [/12세이하/, 1200],
  [/15세이하/, 1350],
  [/18세이하/, 1450],
  [/대학부/, 1500],
]
const startRatingOf = (division: string) => START_RATING.find(([re]) => re.test(division))?.[1] ?? 1500


// --- Round labels ----------------------------------------------------------
// The portal names rounds 결승 / 준결승경기N / 준준결승경기N / 준준준결승경기N /
// 준준준준결승 N, and "예선경기N" for whichever round is one deeper than the deepest
// named round of that division. Normalise to 결승 / 준결승 / 8강 / 16강 / 32강 / 64강.
// League rounds ("1R / A조") are kept as they are.
function roundDepth(round: string | null): number | null {
  if (!round) return null
  if (/^결승/.test(round)) return 1 // 2 players left
  const m = round.match(/^(준+)결승/)
  return m ? m[1].length + 1 : null // 준결승 = 2 (4 left), 준준결승 = 3 (8 left) …
}
function depthLabel(depth: number): string {
  return depth === 1 ? '결승' : depth === 2 ? '준결승' : `${2 ** depth}강`
}
const deepestNamed = new Map<string, number>()
for (const m of allSingles) {
  const d = roundDepth(m.round)
  if (d === null) continue
  const key = `${m.toCd}|${m.division}`
  if (d > (deepestNamed.get(key) ?? 0)) deepestNamed.set(key, d)
}
function roundLabel(m: Singles): string | null {
  if (!m.round) return null
  const d = roundDepth(m.round)
  if (d !== null) return depthLabel(d)
  if (/^예선/.test(m.round)) return depthLabel((deepestNamed.get(`${m.toCd}|${m.division}`) ?? 2) + 1)
  return m.round
}

// --- Rate one pool ---------------------------------------------------------
function rate(subset: Singles[], seed: Map<string, number> = new Map()) {
  // Each player starts at the level of their first draw in this pool.
  const firstDivision = new Map<string, string>()
  for (const m of subset) for (const id of [m.playerAId, m.playerBId]) if (!firstDivision.has(id)) firstDivision.set(id, m.division) // date-ordered
  const players: Player[] = rawPlayers.map((p) => ({ id: p.idNo, name: p.name, startRating: seed.get(p.idNo) ?? startRatingOf(firstDivision.get(p.idNo) ?? '') }))
  const matches: Match[] = subset.map((m, i) => ({
    id: String(i),
    date: m.date,
    playerAId: m.playerAId,
    playerBId: m.playerBId,
    gamesA: m.gamesA,
    gamesB: m.gamesB,
    weight: formatWeight(m.gamesA, m.gamesB),
  }))
  const { players: rated, glicko, elo } = computeHybrid(players, matches)

  // Blended rating after each tournament, per player, for the trend sparkline:
  // Glicko-2 after the tournament's period, Elo after the player's last match in it.
  const history = new Map<string, { date: string; rating: number }[]>()
  const eloAfter = new Map(elo.snapshots.map((s) => [s.matchId, s.after]))
  for (const s of glicko.snapshots) {
    const m = subset[Number(s.matchId)]
    for (const id of [m.playerAId, m.playerBId]) {
      const h = history.get(id) ?? []
      const r = Math.round(blend(s.after[id].rating, eloAfter.get(s.matchId)![id]))
      if (h.length && h[h.length - 1].date === m.date) h[h.length - 1].rating = r
      else h.push({ date: m.date, rating: r })
      history.set(id, h)
    }
  }

  // Each side's blended change over a whole tournament: the Glicko-2 period
  // delta blended with the sum of that player's Elo deltas in the tournament.
  const eloByTournament = new Map<string, number>() // "toCd|player" → Σ Elo delta
  for (const s of elo.snapshots) {
    const m = subset[Number(s.matchId)]
    for (const id of [m.playerAId, m.playerBId]) {
      const k = `${m.toCd}|${id}`
      eloByTournament.set(k, (eloByTournament.get(k) ?? 0) + s.after[id] - s.before[id])
    }
  }
  const tournamentDelta = new Map<Singles, { [id: string]: number }>()
  for (const s of glicko.snapshots) {
    const m = subset[Number(s.matchId)]
    const d: { [id: string]: number } = {}
    for (const id of [m.playerAId, m.playerBId]) {
      d[id] = blend(s.after[id].rating - s.before[id].rating, eloByTournament.get(`${m.toCd}|${id}`) ?? 0)
    }
    tournamentDelta.set(m, d)
  }

  const entries = rated
    .filter((p) => p.matches > 0)
    .map((p) => ({
      id: p.id,
      rating: Math.round(p.rating),
      glicko: Math.round(p.glicko),
      elo: Math.round(p.elo),
      rd: Math.round(p.rd),
      matches: p.matches,
      wins: p.wins,
      losses: p.losses,
      lastPlayed: p.lastPlayed,
      history: history.get(p.id) ?? [],
      start: p.startRating ?? 1500,
    }))
  return { entries, tournamentDelta }
}

type Entry = ReturnType<typeof rate>['entries'][number]
type TermEntry = Entry & { delta: number | null; termMatches: number; termWins: number; termLosses: number; qualified: boolean }

/** Term views of one pool's current ratings: same rating, plus the window's Δ and record. */
function termsOf(subset: Singles[], current: Entry[]) {
  const terms: Record<string, { label: string; since: string; entries: TermEntry[] }> = {}
  for (const t of TERMS) {
    const from = since(t.months)
    const min = MIN_MATCHES[t.key] ?? 0
    const entries: TermEntry[] = current.map((e) => {
      const inWindow = subset.filter((m) => m.date >= from && (m.playerAId === e.id || m.playerBId === e.id))
      const wins = inWindow.filter((m) => (m.playerAId === e.id ? m.gamesA > m.gamesB : m.gamesB > m.gamesA)).length
      // Rating just before the window opened: last history point before `from`, else the start.
      const before = [...e.history].reverse().find((h) => h.date < from)
      const base = before ? before.rating : e.start
      return {
        ...e,
        history: e.history.filter((h) => h.date >= from),
        delta: t.months === RATING_MONTHS ? null : e.rating - base,
        termMatches: inWindow.length,
        termWins: wins,
        termLosses: inWindow.length - wins,
        // The primary term counts the whole window's matches; the shorter ones count only
        // what happened inside them (at least one), so a player who barely played a term
        // is inactive on it.
        qualified: t.months === RATING_MONTHS ? e.matches >= min : inWindow.length >= Math.max(min, 1),
      }
    })
    terms[t.key] = { label: t.label, since: from, entries }
  }
  return terms
}

// --- Build every ladder ----------------------------------------------------
const ladders: Record<string, { label: string; matches: number; terms: ReturnType<typeof termsOf> }> = {}
const deltaOf = new Map<Singles, { [id: string]: number }>()
const laddersOfPlayer = new Map<string, string[]>() // where a player is listed
const playedOn = new Map<string, string[]>() // where a player has rated matches at all
const birthYear = new Map(rawPlayers.map((p) => [p.idNo, p.birthYear]))
// Students may also enter 일반부 at a few events without leaving student squash:
// 대학생 at 전국체전, 코리아오픈 and 전국실업선수권, 고등·중학생 at 코리아오픈, and the best
// of them at a 선발전. Those 일반부 draws say nothing about status. A player moves to
// 일반부 only by graduating, which shows as a 일반부 result at any OTHER event. Status
// follows the latest year with such evidence: a 일반부 result at another event that
// year → 일반부, otherwise (student draws only) → still a student. A gap (군 복무)
// changes nothing: a 대학생 who comes back to 대학부 draws is still a student.
const isCrossover = (m: Singles) => !isStudentDivision(m.division) && /전국체육대회|코리아\s*오픈|실업|선발전/.test(m.tournament)
const lastStudent = new Map<string, Singles>()
const lastSeniorYear = new Map<string, string>() // 일반부 at a non-crossover event
for (const m of singles) for (const id of [m.playerAId, m.playerBId]) {
  if (isStudentDivision(m.division)) lastStudent.set(id, m) // date-ordered
  else if (!isCrossover(m)) lastSeniorYear.set(id, m.date.slice(0, 4))
}
// For 대학부 players the 소속 usually settles it: a 대학생 is listed under their 대학교,
// a graduate under a 연맹, 체육회 or 시청·도청 (실업팀). A club says nothing — some 대학생
// are registered through one — so then, as for younger players (often registered via a
// club or 연맹), only the results above decide.
const latestTeam = new Map(rawPlayers.map((p) => [p.idNo, p.teams[0] ?? ''])) // scraper walks tournaments newest-first
const isUniversityTeam = (team: string) => /대학/.test(team)
const isSeniorTeam = (team: string) => /연맹|체육회|시청|도청|군청|구청|공사|공단/.test(team)
/** Still a student: by 소속 for 대학부 players, otherwise no 일반부 result at a non-crossover event in that year or later; and not past the draw's age limit. */
const isStudentNow = (id: string) => {
  const last = lastStudent.get(id)
  const b = birthYear.get(id)
  if (!last || b == null) return false
  const team = latestTeam.get(id) ?? ''
  if (/대학부/.test(last.division) && isUniversityTeam(team)) { /* still a student */ }
  else if (/대학부/.test(last.division) && isSeniorTeam(team)) return false
  else if ((lastSeniorYear.get(id) ?? '') >= last.date.slice(0, 4)) return false
  return now.getFullYear() - b <= (/대학부/.test(last.division) ? MAX_AGE.university : MAX_AGE.junior)
}
// --- Where a student enters the open ladder ---------------------------------
// A student entering 일반부 (≥ GRAD_MIN student matches first) starts there at their
// student rating at that moment minus a drop set by the student draw they last played,
// not at 1500. Fitted on past entrants (owner's simulation, 2026-12-03): student
// ratings overstate adult strength most for 대학부 (a small closed pool), less for
// 고등부; 중등부 entrants matched their student rating. It beat a flat 1500 and a
// single drop for all, in and out of sample.
const GRAD_MIN = 5
const GRAD_DROP: [RegExp, number][] = [[/대학부/, 300], [/18세이하/, 200], [/(12|15)세이하/, 0]]
const studentSubset = singles.filter((m) => ladderOf(m.division) === STUDENT.key)
const studentRun = rate(studentSubset)
const seed = new Map<string, number>()
{
  const hist = new Map(studentRun.entries.map((e) => [e.id, e.history]))
  const firstOpen = new Map<string, string>()
  for (const m of singles) if (ladderOf(m.division) === OPEN.key) for (const id of [m.playerAId, m.playerBId]) if (!firstOpen.has(id)) firstOpen.set(id, m.date)
  for (const [id, d] of firstOpen) {
    const n = studentSubset.filter((m) => m.date < d && (m.playerAId === id || m.playerBId === id)).length
    const h = (hist.get(id) ?? []).filter((x) => x.date < d)
    const lastDiv = studentSubset.filter((m) => m.date < d && (m.playerAId === id || m.playerBId === id)).at(-1)?.division ?? ''
    if (n >= GRAD_MIN && h.length) seed.set(id, h[h.length - 1].rating - (GRAD_DROP.find(([re]) => re.test(lastDiv))?.[1] ?? 0))
  }
  console.log(seed.size + ' students seeded on the open ladder (대학부 −300, 고등부 −200, 중등부 0)')
}
for (const L of [OPEN, STUDENT]) {
  const subset = singles.filter((m) => ladderOf(m.division) === L.key)
  const { entries: rated, tournamentDelta } = L.key === STUDENT.key ? studentRun : rate(subset, seed)
  // Players who left student draws still shaped everyone's ratings, but leave the student list.
  const entries = L.key === STUDENT.key ? rated.filter((e) => isStudentNow(e.id)) : rated
  for (const [m, d] of tournamentDelta) deltaOf.set(m, d)
  // Anyone with a rated match stays in players[] so their name resolves wherever they
  // appear; `ladders` says where they are actually LISTED, which is a shorter list.
  for (const e of rated) playedOn.set(e.id, [...(playedOn.get(e.id) ?? []), L.key])
  const qualified = entries.filter((e) => e.matches >= (MIN_MATCHES.y3 ?? 0))
  for (const e of qualified) laddersOfPlayer.set(e.id, [...(laddersOfPlayer.get(e.id) ?? []), L.key])
  ladders[L.key] = { label: L.label, matches: subset.length, terms: termsOf(subset, entries) }
  console.log(`${L.key.padEnd(6)} ${L.label.padEnd(14)} ${String(subset.length).padStart(5)} matches, ${qualified.length} listed`
    + ` (${entries.length - qualified.length} under ${MIN_MATCHES.y3} matches${L.key === STUDENT.key ? `, ${rated.length - entries.length} no longer students` : ''})`)
}

// --- Static player info ----------------------------------------------------
const lastDivision = new Map<string, string>()
for (const m of allSingles) for (const id of [m.playerAId, m.playerBId]) lastDivision.set(id, m.division) // date-ordered
const info = rawPlayers
  .filter((p) => playedOn.has(p.idNo))
  .map((p) => ({
    id: p.idNo,
    name: p.name,
    birthYear: p.birthYear,
    sex: p.sex,
    team: p.teams[0] ?? null, // scraper walks tournaments newest-first
    sido: p.sido,
    // A student's label is their student draw, even after a 전국체전 / 코리아오픈 / 실업선수권 / 선발전 in 일반부.
    lastDivision: (isStudentNow(p.idNo) ? lastStudent.get(p.idNo)?.division : lastDivision.get(p.idNo)) ?? null,
    ladders: laddersOfPlayer.get(p.idNo) ?? [],
  }))

const tournaments = [...new Map(allSingles.map((m) => [m.toCd, { toCd: m.toCd, name: m.tournament, date: m.date }])).values()]
  .sort((a, b) => a.date.localeCompare(b.date))

fs.writeFileSync(
  path.join(DIR, 'ladder.json'),
  JSON.stringify({
    builtAt: now.toISOString(), ratingSince: RATING_SINCE, matches: singles.length,
    glickoShare: GLICKO_SHARE, formatWeight: FORMAT_WEIGHT, minMatches: MIN_MATCHES,
    tournaments, players: info, ladders,
  }),
)

// Compact per-match rows with each side's rating change over that tournament
// (on whichever ladder the match belongs to; null before the rating window).
const compact = allSingles.map((m) => {
  const s = deltaOf.get(m)
  const delta = (id: string) => (s ? Math.round(s[id]) : null)
  return { d: m.date, t: m.toCd, v: m.division, l: ladderOf(m.division), r: roundLabel(m), a: m.playerAId, b: m.playerBId, ga: m.gamesA, gb: m.gamesB, da: delta(m.playerAId), db: delta(m.playerBId) }
})
fs.writeFileSync(path.join(DIR, 'matches-compact.json'), JSON.stringify(compact))

const byId = new Map(info.map((p) => [p.id, p]))
for (const sex of ['남자', '여자']) {
  console.log(`\nOpen ladder top 10 (${sex}):`)
  for (const e of ladders.open.terms.y3.entries.filter((e) => byId.get(e.id)!.sex === sex).slice(0, 10)) {
    const p = byId.get(e.id)!
    console.log(`  ${String(e.rating).padStart(4)} ±${String(e.rd).padStart(3)}  ${p.name} (${p.birthYear}, ${p.lastDivision})  ${e.wins}-${e.losses}  last ${e.lastPlayed}`)
  }
}
