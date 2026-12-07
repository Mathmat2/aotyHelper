import argparse
import os
import shutil
import sqlite3
from datetime import datetime
from random import uniform
from time import sleep

from bs4 import BeautifulSoup
from curl_cffi import requests as http

MONTHS = [
    "january", "february", "march", "april", "may", "june",
    "july", "august", "september", "october", "november", "december",
]

BASE_URL = "https://www.albumoftheyear.org"

# AOTY sits behind Cloudflare, which rejects plain scripts but accepts a
# browser's cf_clearance cookie when it's sent with the same User-Agent and a
# matching TLS fingerprint (curl_cffi impersonates a real browser's). The
# session file holds two lines: the browser's User-Agent, then its Cookie
# header (at least cf_clearance=...). See the README.
SESSION_FILE = os.environ.get(
    "AOTY_SESSION", os.path.join(os.path.dirname(os.path.abspath(__file__)), ".aoty_session")
)

_session = None


def _get_session():
    global _session
    if _session is not None:
        return _session
    if not os.path.exists(SESSION_FILE):
        raise RuntimeError(f"Missing {SESSION_FILE}: copy your browser's User-Agent (line 1) "
                           f"and cf_clearance cookie (line 2) into it. See the README.")
    with open(SESSION_FILE) as f:
        user_agent, cookie = (line.strip() for line in f.read().splitlines()[:2])
    _session = http.Session(impersonate="firefox" if "Firefox" in user_agent else "chrome")
    _session.headers.update({"User-Agent": user_agent, "Cookie": cookie})
    return _session


def close_browser():
    pass


def fetch_page_html(url):
    resp = _get_session().get(url, timeout=30)
    if resp.status_code != 200 or "<title>Just a moment" in resp.text[:2000]:
        raise RuntimeError(
            f"Blocked by Cloudflare (HTTP {resp.status_code}) fetching {url}. Reload "
            f"albumoftheyear.org in your browser, copy a fresh cf_clearance cookie into "
            f"{SESSION_FILE}, and re-run: it resumes from this page."
        )
    return resp.text



def init_db(db_path):
    # Only public/data is committed, so a fresh clone starts from that copy.
    published = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "data",
                             os.path.basename(db_path))
    if not os.path.exists(db_path) and os.path.exists(published):
        shutil.copy(published, db_path)
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()
    cursor.execute('''
        CREATE TABLE IF NOT EXISTS albums (
            release_date TEXT NOT NULL,
            artist TEXT NOT NULL,
            album_name TEXT NOT NULL,
            PRIMARY KEY (release_date, artist, album_name)
        ) WITHOUT ROWID
    ''')
    # Migrate an older scraped_months schema (year, month only) that predates
    # page-level progress tracking; the table only ever held a completion
    # marker, so it's safe to drop and recreate.
    cursor.execute("PRAGMA table_info(scraped_months)")
    existing_columns = {row[1] for row in cursor.fetchall()}
    if existing_columns and not {"last_page", "completed"} <= existing_columns:
        cursor.execute("DROP TABLE scraped_months")

    cursor.execute('''
        CREATE TABLE IF NOT EXISTS scraped_months (
            year INTEGER NOT NULL,
            month TEXT NOT NULL,
            last_page INTEGER NOT NULL DEFAULT 0,
            completed INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (year, month)
        )
    ''')
    conn.commit()
    backfill_scraped_months(cursor, conn)
    return conn, cursor


def is_month_final(year, month, now=None):
    # A month is "final" (can't gain new releases anymore) once it's fully in
    # the past; the current month of the current year is never final since
    # new releases keep appearing in it.
    now = now or datetime.now()
    if year < now.year:
        return True
    return year == now.year and MONTHS.index(month) + 1 < now.month


def get_month_progress(cursor, year, month):
    cursor.execute(
        "SELECT last_page, completed FROM scraped_months WHERE year = ? AND month = ?",
        (year, month),
    )
    return cursor.fetchone()


def record_page_scraped(cursor, conn, year, month, page):
    cursor.execute('''
        INSERT INTO scraped_months (year, month, last_page, completed)
        VALUES (?, ?, ?, 0)
        ON CONFLICT(year, month) DO UPDATE SET last_page = excluded.last_page
    ''', (year, month, page))
    conn.commit()


def mark_month_complete(cursor, conn, year, month):
    cursor.execute('''
        INSERT INTO scraped_months (year, month, last_page, completed)
        VALUES (?, ?, 0, 1)
        ON CONFLICT(year, month) DO UPDATE SET completed = 1
    ''', (year, month))
    conn.commit()


def backfill_scraped_months(cursor, conn):
    # Months scraped before scraped_months existed have album rows but no
    # progress record at all. Without this, those months look "untouched"
    # and get needlessly re-fetched (dedup prevents duplicate rows, but not
    # the wasted requests). Only backfill months with NO existing record —
    # a month that already has a (possibly incomplete) record was scraped
    # under this tracking system and should resume/skip based on that, not
    # be overwritten here.
    #
    # Within each year, the single latest month that has any data is never
    # backfilled as complete: a pre-tracking run stops at some month with
    # only partial data for it (the rest of that month's pages were simply
    # never fetched), and that unfinished month is always the most recent
    # one touched since scraping proceeds in calendar order. A later month
    # in the same year having data is good evidence the earlier one finished
    # naturally before the scraper moved on, so only those get backfilled.
    cursor.execute("SELECT DISTINCT release_date FROM albums")
    rows = [(int(date[:4]), MONTHS[int(date[5:7]) - 1]) for (date,) in cursor.fetchall()]

    latest_month_index_by_year = {}
    for year, month in rows:
        idx = MONTHS.index(month)
        latest_month_index_by_year[year] = max(idx, latest_month_index_by_year.get(year, -1))

    for year, month in rows:
        if MONTHS.index(month) == latest_month_index_by_year[year]:
            continue
        if is_month_final(year, month) and get_month_progress(cursor, year, month) is None:
            mark_month_complete(cursor, conn, year, month)


def page_scrapper(soup, month, year, cursor, conn):
    albums = soup.find_all('div', class_='albumBlock')
    month_number = MONTHS.index(month) + 1
    release_date = f"{year}-{month_number:02}"

    for album in albums:
        artist_name = album.find('div', class_='artistTitle').text
        album_title = album.find('div', class_='albumTitle').text

        cursor.execute('''
            INSERT OR IGNORE INTO albums (album_name, artist, release_date)
            VALUES (?, ?, ?)
        ''', (album_title, artist_name, release_date))

    conn.commit()


def month_scrapper(month, year, release_type, cursor, conn, start_page=1):
    month_number = MONTHS.index(month) + 1
    month_string = f"{month}-{month_number:02}"
    page_count = start_page

    while True:
        url = f"{BASE_URL}/{year}/releases/{month_string}/{page_count}/?type={release_type}"
        if page_count > 1:
            # Be polite between page requests; no need to wait before the first one.
            sleep(uniform(1, 3))
        print(f"Scraping page {page_count} of {month} {year}...")

        html = fetch_page_html(url)
        soup = BeautifulSoup(html, 'html.parser')

        if soup.find('div', class_='large-font'):
            print(f"Finished scraping {month} {year}")
            break

        page_scrapper(soup, month, year, cursor, conn)
        record_page_scraped(cursor, conn, year, month, page_count)
        page_count += 1

    if is_month_final(year, month):
        mark_month_complete(cursor, conn, year, month)


def year_scrapper(year, release_type, cursor, conn, start_month=None, start_page=1):
    now = datetime.now()
    # Only cap at the current month when scraping the current year; past years
    # have no "future" months to skip.
    last_month_index = now.month if year == now.year else 12

    months = MONTHS[:last_month_index]
    if start_month:
        months = months[MONTHS.index(start_month):]

    for i, month in enumerate(months):
        # The first month is only "forced" (skip-check and auto-resume
        # bypassed) when the caller explicitly asked to resume from it via
        # --start-month/--start-page.
        if start_month is not None and i == 0:
            month_scrapper(month, year, release_type, cursor, conn, start_page=start_page)
            continue

        progress = get_month_progress(cursor, year, month)
        if progress and progress[1]:
            print(f"Skipping {month} {year}: already fully scraped.")
            continue

        page = progress[0] + 1 if progress and progress[0] > 0 else 1
        if page > 1:
            print(f"Resuming {month} {year} from page {page} (left off from a previous run)...")
        month_scrapper(month, year, release_type, cursor, conn, start_page=page)


def resolve_years(args, current_year):
    if args.start_year or args.end_year:
        start = args.start_year or current_year
        end = args.end_year or current_year
        years = list(range(start, end + 1))
    else:
        years = args.years

    valid_years = []
    for year in years:
        if year > current_year:
            print(f"Skipping {year}: no releases yet.")
            continue
        valid_years.append(year)

    return valid_years


def run(release_type, db_path, description):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument(
        "years", nargs="*", type=int,
        help="One or more specific years to scrape (required, unless --start-year/--end-year is given)",
    )
    parser.add_argument("--start-year", type=int, help="Start of a year range (inclusive)")
    parser.add_argument("--end-year", type=int, help="End of a year range (inclusive)")
    parser.add_argument(
        "--start-month", choices=MONTHS,
        help="Resume scraping from this month of the first year scraped",
    )
    parser.add_argument(
        "--start-page", type=int, default=1,
        help="Resume scraping from this page of --start-month (requires --start-month)",
    )
    args = parser.parse_args()

    if not args.years and not args.start_year and not args.end_year:
        parser.error(
            "no year(s) specified: pass one or more years, or --start-year/--end-year "
            "(run with -h for usage)"
        )

    if args.start_page != 1 and not args.start_month:
        parser.error("--start-page requires --start-month")

    years = resolve_years(args, datetime.now().year)
    if not years:
        print("No valid years to scrape.")
        return

    conn, cursor = init_db(db_path)
    try:
        for i, year in enumerate(years):
            print(f"\n=== Scraping {year} ({release_type}) ===")
            if i == 0:
                year_scrapper(
                    year, release_type, cursor, conn,
                    start_month=args.start_month, start_page=args.start_page,
                )
            else:
                year_scrapper(year, release_type, cursor, conn)

        cursor.execute("SELECT COUNT(*) FROM albums")
        count = cursor.fetchone()[0]
        print(f"\nSuccessfully scraped {', '.join(str(y) for y in years)} to {db_path}")
        print(f"Total rows in database: {count}")
    finally:
        conn.close()
        close_browser()
