// Typed access to the prebuilt KSF dataset (tools/build-ladder.mts).
import ladderJson from '../data/ksf/ladder.json'
import matchesJson from '../data/ksf/matches-compact.json'
import { ABSENCE_DAYS } from './rating/squash.ts'

export interface PlayerInfo {
  id: string
  name: string
  birthYear: number | null
  sex: string | null
  team: string | null
  sido: string | null
  lastDivision: string | null
  /** Ladders the player has results on (open and/or student divisions). */
  ladders: string[]
}

/**
 * A player's current rating on one ladder (from the last 3 years of results
 * there) seen through one term: how far it moved inside that window and the
 * window's record.
 */
export interface TermEntry {
  id: string
  rating: number
  rd: number
  matches: number
  wins: number
  losses: number
  lastPlayed: string | null
  /** Rating after each tournament inside the term. */
  history: { date: string; rating: number }[]
  /** Rating change over the term; null for the primary (3-year) term. */
  delta: number | null
  termMatches: number
  termWins: number
  termLosses: number
  /** Enough matches for this term (the build's minimum); false shows the player as inactive. */
  qualified: boolean
}

export interface Term {
  label: string
  since: string
  entries: TermEntry[] // sorted by rating, descending
}

/**
 * One independently rated pool. `open` is the national ladder (일반부 draws
 * only); the others are the student divisions. Results never cross ladders.
 */
export interface Ladder {
  label: string
  matches: number
  terms: Record<string, Term>
}

export interface Tournament {
  toCd: string
  name: string
  date: string
}

/** One singles match; `l` is the ladder it was rated on, `da`/`db` each side's rating change over the whole tournament (null before the rating window). */
export interface CompactMatch {
  d: string
  t: string
  v: string
  l: string
  r: string | null
  a: string
  b: string
  ga: number
  gb: number
  da: number | null
  db: number | null
}

export const ladder = ladderJson as {
  builtAt: string
  ratingSince: string
  matches: number
  /** Matches a player needs inside a term before they are listed on it. */
  minMatches?: Record<string, number>
  tournaments: Tournament[]
  players: PlayerInfo[]
  ladders: Record<string, Ladder>
}
export const matches = matchesJson as CompactMatch[]

export const LADDER_KEYS = Object.keys(ladder.ladders)
/** The national ladder. */
export const OPEN = LADDER_KEYS[0]
export const TERM_KEYS = Object.keys(ladder.ladders[OPEN].terms)
/** The term whose ratings are the ratings; the others only add a window Δ. */
export const PRIMARY = TERM_KEYS[0]
export const playersById = new Map(ladder.players.map((p) => [p.id, p]))
export const tournamentsById = new Map(ladder.tournaments.map((t) => [t.toCd, t]))

export const SEXES = ['남자', '여자'] as const
export type Sex = (typeof SEXES)[number]

/** The student pool's age groups, youngest first — the order a player moves through them. */
export const AGE_GROUPS = ['12세이하', '15세이하', '18세이하', '대학부'] as const
export type AgeGroup = (typeof AGE_GROUPS)[number]

/** The age group a draw belongs to: '남자 15세이하부' → '15세이하'; null for 일반부 and anything else. */
export function ageGroupOf(division: string | null): AgeGroup | null {
  if (!division) return null
  return AGE_GROUPS.find((g) => division.includes(g)) ?? null
}

/** Age groups the players listed on a ladder last played in, youngest first. */
const ageGroupCache = new Map<string, AgeGroup[]>()
export function ageGroupsOn(ladderKey: string): AgeGroup[] {
  let groups = ageGroupCache.get(ladderKey)
  if (!groups) {
    const present = new Set<AgeGroup>()
    for (const e of ladder.ladders[ladderKey]?.terms[PRIMARY]?.entries ?? []) {
      const g = ageGroupOf(playersById.get(e.id)?.lastDivision ?? null)
      if (g) present.add(g)
    }
    groups = AGE_GROUPS.filter((g) => present.has(g))
    ageGroupCache.set(ladderKey, groups)
  }
  return groups
}

/**
 * Players with no match since this date are shown dimmed (the engine also docks
 * their rating when they return — see ABSENCE_DAYS).
 */
export const ACTIVE_SINCE = (() => {
  const d = new Date(ladder.builtAt)
  d.setDate(d.getDate() - ABSENCE_DAYS)
  return d.toISOString().slice(0, 10)
})()

/** Uncertainty above which a rating is too loose to rank on. */
export const PROVISIONAL_RD = 200
/** On the national ladder a player also needs this many open-draw matches before the rating counts as settled. */
export const PROVISIONAL_MATCHES = 5

export const playedRecently = (e: TermEntry) => (e.lastPlayed ?? '') >= ACTIVE_SINCE
/** Active on a term: enough matches in it, and a match since ACTIVE_SINCE. Only active players are ranked. */
export const isActive = (e: TermEntry) => e.qualified && playedRecently(e)
export const isProvisional = (ladderKey: string, e: TermEntry) =>
  e.rd > PROVISIONAL_RD || (ladderKey === OPEN && e.matches < PROVISIONAL_MATCHES)

/** Rank within sex over the active players on a ladder's primary term. */
const rankCache = new Map<string, Map<string, number>>()
export function rankOf(ladderKey: string, id: string): number | null {
  let ranks = rankCache.get(ladderKey)
  if (!ranks) {
    ranks = new Map()
    const term = ladder.ladders[ladderKey]?.terms[PRIMARY]
    for (const sex of SEXES) {
      let n = 0
      for (const e of term?.entries ?? []) {
        if (playersById.get(e.id)?.sex !== sex || !isActive(e)) continue
        ranks.set(e.id, ++n)
      }
    }
    rankCache.set(ladderKey, ranks)
  }
  return ranks.get(id) ?? null
}

export function entryOf(ladderKey: string, termKey: string, id: string): TermEntry | undefined {
  return ladder.ladders[ladderKey]?.terms[termKey]?.entries.find((e) => e.id === id)
}

/**
 * What the latest tournament on a ladder changed, for the ranking list: each player's
 * rating change over it (current rating minus their rating after the previous tournament
 * they played), and their place (within sex, active players, primary term) before and
 * after. A player who was not active before it (too few matches, or none since
 * ACTIVE_SINCE) is new on the list.
 */
export interface LatestChange {
  tournament: Tournament
  /** Rating change over the tournament, for players who played in it. */
  delta: Map<string, number>
  /** Place before the tournament; missing = not ranked before (new on the list). */
  prevRank: Map<string, number>
}
const latestCache = new Map<string, LatestChange | null>()
export function latestChange(ladderKey: string): LatestChange | null {
  if (latestCache.has(ladderKey)) return latestCache.get(ladderKey)!
  const rated = matches.filter((m) => m.l === ladderKey && m.da !== null)
  const lastDate = rated.reduce((d, m) => (m.d > d ? m.d : d), '')
  const toCd = rated.find((m) => m.d === lastDate)?.t
  const tournament = toCd ? tournamentsById.get(toCd) : undefined
  if (!toCd || !tournament) {
    latestCache.set(ladderKey, null)
    return null
  }
  const inIt = rated.filter((m) => m.t === toCd)
  const start = inIt.reduce((d, m) => (m.d < d ? m.d : d), lastDate)
  const played = new Map<string, number>() // matches in the tournament
  for (const m of inIt) for (const id of [m.a, m.b]) played.set(id, (played.get(id) ?? 0) + 1)
  const lastBefore = new Map<string, string>() // last match on this ladder before it
  for (const m of rated) if (m.d < start) for (const id of [m.a, m.b]) if (m.d > (lastBefore.get(id) ?? '')) lastBefore.set(id, m.d)

  const min = ladder.minMatches?.[PRIMARY] ?? 0
  const term = ladder.ladders[ladderKey]?.terms[PRIMARY]
  const delta = new Map<string, number>()
  const prevRank = new Map<string, number>()
  for (const sex of SEXES) {
    const before: { id: string; rating: number }[] = []
    for (const e of term?.entries ?? []) {
      if (playersById.get(e.id)?.sex !== sex) continue
      let rating = e.rating
      if (played.has(e.id)) {
        const prev = [...e.history].reverse().find((h) => h.date < start)
        if (prev) {
          rating = prev.rating
          delta.set(e.id, e.rating - prev.rating)
        }
      }
      const wasActive =
        isActive(e) && e.matches - (played.get(e.id) ?? 0) >= min && (lastBefore.get(e.id) ?? '') >= ACTIVE_SINCE
      if (wasActive) before.push({ id: e.id, rating })
    }
    before.sort((a, b) => b.rating - a.rating).forEach((e, i) => prevRank.set(e.id, i + 1))
  }
  const out = { tournament: { ...tournament, date: start }, delta, prevRank }
  latestCache.set(ladderKey, out)
  return out
}
