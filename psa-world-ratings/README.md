# PSA world ratings 2026

2026 PSA tour match results rated with the rating engine from `squash_ratings`, made for the World Squash Team Championships 2026 (Cheongju, 14–19 Dec) power rankings.

- `data/` — match results taken from the public draw pages of psasquashtour.com (221 tournaments in 2026: 4,310 men's and 2,861 women's matches; 2025 results too) and the December 2026 PSA world rankings (id, name, country, rank only).
- `src/` — `scrape.js` (draw pages), `rate.mts` (2026 matches only), `rate_seed.mts` (start points by tier from 2025 results), `rate_cur.mts` (start points by tier from the current world ranking), `teams.py` (team strength = average of a team's top 3 players with 5+ matches).
- `results/` — ratings for each variant, `players_*.csv` (all players with 10+ matches in 2026), `teams_*.csv`, `entrants_*.csv` (championship squads), `player_list.html`.

Start tiers: rank 1–10 = 1900, to 25 = 1800, to 50 = 1700, to 100 = 1600, to 200 = 1500, others 1400.

`rate*.mts` import the engine from this repository (`src/rating/`; adjust the import path, written for a sibling checkout), run with `node --experimental-strip-types`. `teams.py` reads squad lists (`data.py`, `ranks.json`) from the World Team Championships content folder and needs its path adjusted.
