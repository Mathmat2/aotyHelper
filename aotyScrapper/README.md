# AOTY Scrapper

Scrapes [albumoftheyear.org](https://www.albumoftheyear.org) release-calendar pages into
SQLite databases. Both scrapers share the same crawling logic in
`aoty_scrapper_common.py` and only differ in the AOTY `type` filter and output DB:

- `aoty_release_scrapper.py` — LP releases → `albums.db`
- `aoty_ep_scrapper.py` — EP releases → `ep.db`

Only the copies in `public/data` are committed. The working DBs here are git-ignored and
are recreated from `public/data` when missing.

## Setup

```bash
python3 -m venv env
source env/bin/activate
pip install -r requirements.txt
```

AOTY sits behind Cloudflare, which blocks scripts (Python or Node) even with a valid
cookie. The scraping therefore runs inside your own Firefox via the extension in
`../extension`, which stores pages through the Next.js app's `/api/scrape` route:

1. `npm run dev` in the project root (the extension talks to `localhost:3000`).
2. Once per Firefox session: `about:debugging#/runtime/this-firefox` -> Load Temporary
   Add-on -> pick `extension/manifest.json`.
3. Open https://www.albumoftheyear.org, reload it once, click the extension's toolbar
   button, and enter the year(s).

It skips finished months, resumes partial ones, scrapes LP and EP with 3 months in
parallel and short pauses, and saves every page immediately. At the end it copies the
DBs to `public/data` (what the app reads); restart `npm run dev` to reload them. If
Cloudflare blocks it, it stops; reload the tab and click again to resume.

The Python scrapers below remain only for networks Cloudflare lets through.

## Usage

A year (or year range) is required — the scrapers refuse to run without one, since
scraping every year by accident is expensive and slow.

```bash
# One or more specific years
python3 aoty_release_scrapper.py 2023 2024

# Inclusive year range
python3 aoty_ep_scrapper.py --start-year 2020 --end-year 2024

# Open-ended range (defaults the missing end to the current year)
python3 aoty_release_scrapper.py --start-year 2022
```

### Resuming a partial scrape

If a run is interrupted, resume it with `--start-month`/`--start-page`. These only
apply to the *first* year passed — any additional years are scraped from scratch
(month 1, page 1):

```bash
python3 aoty_release_scrapper.py 2024 --start-month june --start-page 3
```

`--start-page` requires `--start-month`.

## Notes

- Requests are polite: a random 1-10s delay is inserted between page requests
  (not before the first page of a month).
- Rows are deduped in SQLite via `PRIMARY KEY (release_date, artist, album_name)`, so
  re-running a scrape for a year you've already scraped is safe and just fills in
  gaps (`INSERT OR IGNORE`).
- A `scraped_months` table tracks per-month progress at the page level. On a
  re-run:
  - A month already fully scraped is skipped entirely (no network requests),
    printing `Skipping <month> <year>: already fully scraped.`. A month only
    gets marked complete once it's fully in the past — the current month of
    the current year is always re-checked since new releases keep landing
    in it.
  - A month that was interrupted partway through (e.g. the script was killed)
    resumes from the next unscraped page instead of restarting at page 1,
    printing `Resuming <month> <year> from page N (left off from a previous
    run)...`.
  - Passing `--start-month` explicitly bypasses both the skip and the
    auto-resume for that first month only (it scrapes from `--start-page`,
    default 1); later months in the run are still skip/resume-checked
    normally.
  - Months scraped before this tracking existed (no progress record at all)
    are backfilled from the `albums` table on startup: any already-in-the-past
    month with existing rows is marked complete, so old data doesn't get
    needlessly re-fetched. Within each year, the single most recent month
    that has any data is deliberately *not* backfilled this way — a
    pre-tracking run that got interrupted always stops with partial data in
    whichever month it was on, and that's always the latest one touched, so
    assuming it's complete would silently hide missing releases. That one
    month per year gets a harmless one-time full re-verification on the next
    run instead (it either confirms as done or resumes the real gap).
- If a page is still stuck behind Cloudflare's challenge after waiting for it
  to resolve, the script stops immediately with an error instead of silently
  treating the challenge page as "0 albums, not the end of the month" — that
  would otherwise corrupt the resume state by recording a blocked page as
  scraped. Re-run once the block clears; it'll retry from the same page.
- A year in the future (relative to today) is skipped with a warning instead of
  erroring.
