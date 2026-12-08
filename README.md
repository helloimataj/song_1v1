# Song 1v1

Two songs, side by side. Pick the one you like more. Every vote goes into a shared database and feeds an all-time ranking.

## Run it

Requires Node.js 22.13 or newer. It uses Node's built-in SQLite, so there are no native dependencies.

```bash
npm install
npm start
```

Then open http://localhost:3000.

## How it works

- **Ranking:** every song starts with an [Elo rating](https://en.wikipedia.org/wiki/Elo_rating_system) of 1500. Beating a higher-rated song earns more points than beating a lower-rated one (K = 32).
- **Matchups:** the server picks one of the least-played songs and pairs it with a random opponent. New songs get rated quickly this way.
- **Vote integrity:** each matchup has a one-time ID issued by the server. A vote counts only for a pair the server actually served, and only once.
- **History:** every vote is stored in the `votes` table, so rankings can be recomputed later with a different algorithm.
- **Songs:** listed in `songs.json`. New entries are added to the database on the next start, and existing songs keep their ratings.
- **Album art and previews:** on startup, the server looks up every new song on the free [iTunes Search API](https://performance-partners.apple.com/search-api) (no key needed) and saves the album cover, a 30-second preview clip and an Apple Music link. Apple allows about 20 requests a minute, so the server does one lookup every ~3 seconds in the background. Songs show a colored placeholder until their lookup is done.

### Fixing a wrong match

The server picks the closest iTunes result by title and artist and skips live versions, remixes and karaoke tracks. If it still picks the wrong version, or finds nothing, pin the exact track in `songs.json`:

```json
{ "title": "Bohemian Rhapsody", "artist": "Queen", "itunesId": 6781024437 }
```

The `itunesId` is the number after `?i=` in the song's Apple Music link. Restart the server and that song is looked up again.

The server logs any song it couldn't match on startup.

## Project layout

| File | Purpose |
| --- | --- |
| `server.js` | Express server and API |
| `itunes.js` | iTunes Search API client and matching |
| `enrich.js` | Background job that adds art and previews to songs |
| `db.js` | SQLite schema and seeding from `songs.json` |
| `songs.json` | Song list |
| `public/` | Frontend (plain HTML, CSS and JS) |
| `data/songs.db` | Database, created on first run (git-ignored) |

## API

| Method | Path | Body | Returns |
| --- | --- | --- | --- |
| `GET` | `/api/matchup` | — | `{ matchupId, songs: [a, b] }` |
| `POST` | `/api/vote` | `{ matchupId, winnerId }` | New ratings for both songs |
| `GET` | `/api/rankings` | — | `{ totalVotes, songs: [...] }`, best first |

## Configuration

| Env var | Default |
| --- | --- |
| `PORT` | `3000` |
| `DB_PATH` | `./data/songs.db` |
| `ITUNES_COUNTRY` | `US`, the iTunes store to search (two-letter country code) |

When deploying, point `DB_PATH` at a persistent disk or volume. Otherwise the database resets on each deploy.
