#!/usr/bin/env python3
"""
TransferMarkt agency scraper for PDP Agency DB.
Run:  python3 scraper.py [--data-dir PATH]
Deps: pip install curl_cffi beautifulsoup4
"""
import argparse, json, os, random, sys, time
from datetime import datetime

try:
    from curl_cffi import requests as cf_requests
    from bs4 import BeautifulSoup
except ImportError:
    print("ERRO: pip install curl_cffi beautifulsoup4", file=sys.stderr)
    sys.exit(1)

BASE  = "https://www.transfermarkt.com/berater/beraterfirmenuebersicht/berater"
LAND  = "50"   # France
HDRS  = {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-GB,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    "Referer": "https://www.transfermarkt.com/",
    "Cache-Control": "no-cache",
    "DNT": "1",
}


def log(msg):
    print(msg, flush=True)


def get_page(session, page):
    params = {"landId": LAND}
    if page > 1:
        params["page"] = page
    r = session.get(BASE, params=params, headers=HDRS, impersonate="chrome124", timeout=30)
    r.raise_for_status()
    return r.text


def _parse_int(text):
    t = (text or "").strip().replace(".", "").replace(",", "")
    return int(t) if t.isdigit() else 0


def _parse_mv(text):
    t = (text or "").strip()
    return "" if t in ("-", "–", "—", "") else t


def parse_page(html):
    soup = BeautifulSoup(html, "html.parser")

    # Detect max page number from pagination links
    total_pages = 1
    for a in soup.select(
        "ul.tm-pagination a, "
        "ul.pagination a, "
        "div.pager a, "
        "li.tm-pagination__list-item a"
    ):
        try:
            n = int(a.get_text(strip=True))
            if n > total_pages:
                total_pages = n
        except ValueError:
            pass

    table = soup.find("table", class_="items")
    agencies = []
    if not table:
        return agencies, total_pages

    tbody = table.find("tbody")
    if not tbody:
        return agencies, total_pages

    for row in tbody.find_all("tr", recursive=False):
        # TM renders each row as:
        #   td.links          → nested inline-table containing td.hauptlink > a (agency name)
        #   td.zentriert      → verified badge image (no text)
        #   td.zentriert > a  → overall rank number as link text (skip)
        #   td.zentriert      → player count (plain integer)
        #   td.zentriert > a  → top-tier count as link text
        #   td.rechts         → total market value
        #   td.rechts         → avg market value
        cells = row.find_all("td", recursive=False)
        if len(cells) < 5:
            continue

        # ── Agency name: found in nested td.hauptlink inside the first cell
        hl_td = row.find("td", class_="hauptlink")
        if not hl_td:
            continue
        link = hl_td.find("a", href=True)
        if not link:
            continue
        name = link.get_text(strip=True)
        href = link["href"]
        tm_url = ("https://www.transfermarkt.com" + href
                  if href.startswith("/") else href)
        if not name:
            continue

        # ── Market values: cells with class "rechts" (always last two)
        rechts = [c for c in cells if "rechts" in (c.get("class") or [])]
        tmv = _parse_mv(rechts[0].get_text(strip=True)) if len(rechts) > 0 else ""
        amv = _parse_mv(rechts[1].get_text(strip=True)) if len(rechts) > 1 else ""

        # ── Numeric stats: zentriert cells with a pure-integer text value.
        # Order in DOM: rank (skip) → player count → top-tier count.
        z_num = [
            c for c in cells
            if "zentriert" in (c.get("class") or [])
            and c.get_text(strip=True).replace(".", "").replace(",", "").isdigit()
        ]
        pc  = _parse_int(z_num[1].get_text(strip=True)) if len(z_num) > 1 else 0
        ptt = _parse_int(z_num[2].get_text(strip=True)) if len(z_num) > 2 else 0

        agencies.append({
            "name":             name,
            "tmUrl":            tm_url,
            "playerCount":      pc,
            "playersInTopTier": ptt,
            "totalMarketValue": tmv,
            "avgMarketValue":   amv,
        })

    return agencies, total_pages


def fetch_agency_players(session, tm_url):
    """Visit an agency's TM page and collect all players across all pages."""
    players = []
    max_pages = 1
    base_url = tm_url.rstrip("/")

    page = 1
    while page <= max_pages:
        url = base_url if page == 1 else f"{base_url}/page/{page}"
        try:
            r = session.get(url, headers=HDRS, impersonate="chrome124", timeout=30)
            r.raise_for_status()
            soup = BeautifulSoup(r.text, "html.parser")

            # Detect max pages on the first page only
            if page == 1:
                for a in soup.select(
                    "ul.tm-pagination a, ul.pagination a, "
                    "div.pager a, li.tm-pagination__list-item a"
                ):
                    try:
                        n = int(a.get_text(strip=True))
                        if n > max_pages:
                            max_pages = n
                    except ValueError:
                        pass

            table = soup.find("table", class_="items")
            if not table:
                break
            tbody = table.find("tbody")
            if not tbody:
                break

            for row in tbody.find_all("tr", recursive=False):
                hl_td = row.find("td", class_="hauptlink")
                if not hl_td:
                    continue
                link = hl_td.find("a", href=True)
                if not link:
                    continue
                name = link.get_text(strip=True)
                if not name or len(name) < 2:
                    continue

                cells = row.find_all("td")
                # Age: first pure integer in range 14–45
                age = ""
                for c in cells:
                    txt = c.get_text(strip=True).replace(".", "")
                    if txt.isdigit() and 14 <= int(txt) <= 45:
                        age = txt
                        break
                # Market value: last "rechts" cell
                rechts = [c for c in cells if "rechts" in (c.get("class") or [])]
                mv = _parse_mv(rechts[-1].get_text(strip=True)) if rechts else ""

                players.append({"name": name, "age": age, "marketValue": mv})

            page += 1
            if page <= max_pages:
                delay = random.uniform(1.5, 3.0)
                time.sleep(delay)

        except Exception as e:
            log(f"    WARNING page {page}: {e}")
            break

    return players


def main():
    ap = argparse.ArgumentParser(description="Scrape TransferMarkt agencies")
    ap.add_argument("--data-dir", default=None, help="Path to data directory")
    ap.add_argument("--fetch-url", default=None, help="Fetch a single URL with curl_cffi and print HTML to stdout")
    args = ap.parse_args()

    # ── Single-URL fetch mode (used by server.js as a browser-grade fetcher) ──
    if args.fetch_url:
        session = cf_requests.Session()
        hdrs = dict(HDRS)
        if "/plus/" in args.fetch_url:
            hdrs["X-Requested-With"] = "XMLHttpRequest"
            hdrs["Accept"] = "*/*"

        # Residential proxy support — set PROXY_URL env var on Render to bypass TM IP blocks.
        # Format: http://USERNAME:PASSWORD@HOST:PORT
        proxy_url = os.environ.get("PROXY_URL", "").strip() or None

        last_err = "all attempts failed"
        for profile in ("chrome131", "chrome124", "chrome110"):
            try:
                kwargs = dict(headers=hdrs, impersonate=profile, timeout=30)
                if proxy_url:
                    kwargs["proxy"] = proxy_url  # curl_cffi uses singular "proxy", not "proxies"
                r = session.get(args.fetch_url, **kwargs)
                if r.status_code in (405, 403, 429):
                    last_err = f"HTTP {r.status_code} (profile={profile})"
                    continue
                r.raise_for_status()
                sys.stdout.buffer.write(r.content)
                sys.exit(0)
            except Exception as e:
                last_err = str(e)

        print(last_err, file=sys.stderr)
        sys.exit(1)

    data_dir = (
        args.data_dir
        or os.environ.get("DATA_DIR")
        or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
    )
    out_path = os.path.join(data_dir, "agencies.json")

    log("=== PDP Agency Scraper ===")
    log(f"URL: {BASE}?landId={LAND}")
    log(f"Output: {out_path}")
    log("")

    session = cf_requests.Session()
    all_scraped = []

    # ── Step 1: scrape the agency directory ───────────────────────────────────
    log("Scraping page 1 ...")
    try:
        html = get_page(session, 1)
        rows, total_pages = parse_page(html)
        all_scraped.extend(rows)
        log(f"  -> {len(rows)} agências encontradas | Total de páginas: {total_pages}")
    except Exception as e:
        log(f"ERRO na página 1: {e}")
        sys.exit(1)

    for p in range(2, total_pages + 1):
        delay = random.uniform(2.5, 5.0)
        log(f"Aguardando {delay:.1f}s ...")
        time.sleep(delay)
        log(f"Scraping página {p}/{total_pages} ...")
        try:
            html = get_page(session, p)
            rows, _ = parse_page(html)
            all_scraped.extend(rows)
            log(f"  -> +{len(rows)} agências (total até agora: {len(all_scraped)})")
        except Exception as e:
            log(f"ERRO na página {p}: {e}")

    # ── Step 2: for each agency, visit their page to get all player names ─────
    log("")
    log(f"Fetching players for {len(all_scraped)} agencies...")
    log("(This may take several minutes — one request per page per agency)")
    log("")
    for i, ag in enumerate(all_scraped):
        if not ag.get("tmUrl"):
            log(f"  [{i+1}/{len(all_scraped)}] {ag['name']} — no URL, skipping")
            continue
        log(f"  [{i+1}/{len(all_scraped)}] {ag['name']} ...")
        tm_players = fetch_agency_players(session, ag["tmUrl"])
        ag["tmPlayers"]   = tm_players
        ag["playerCount"] = len(tm_players)   # override directory count with actual count
        log(f"    -> {len(tm_players)} player(s)")
        if i < len(all_scraped) - 1:
            time.sleep(random.uniform(2.0, 4.0))

    log("")
    log(f"Total raspado: {len(all_scraped)} agências")

    # Load existing data to preserve PDP-specific fields
    existing = []
    if os.path.exists(out_path):
        try:
            with open(out_path, encoding="utf-8") as f:
                existing = json.load(f)
        except Exception:
            pass

    existing_by_name = {ag["name"]: ag for ag in existing}
    scraped_names    = {ag["name"] for ag in all_scraped}
    now = datetime.now().strftime("%d/%m/%Y")
    merged = []

    for ag in all_scraped:
        ex = existing_by_name.get(ag["name"])
        if ex:
            # Update only scraped fields; keep PDP ratings, notes, deals, etc.
            merged.append({
                **ex,
                "playerCount":      ag["playerCount"],
                "playersInTopTier": ag["playersInTopTier"],
                "totalMarketValue": ag["totalMarketValue"],
                "avgMarketValue":   ag["avgMarketValue"],
                "tmUrl":            ag["tmUrl"] or ex.get("tmUrl", ""),
                "tmPlayers":        ag.get("tmPlayers", ex.get("tmPlayers", [])),
            })
        else:
            merged.append({
                "id":               f"ag-tm-{abs(hash(ag['name'])) % 10_000_000}",
                "name":             ag["name"],
                "tmUrl":            ag["tmUrl"],
                "city":             "",
                "country":          "França",
                "playerCount":      ag["playerCount"],
                "playersInTopTier": ag["playersInTopTier"],
                "totalMarketValue": ag["totalMarketValue"],
                "avgMarketValue":   ag["avgMarketValue"],
                "tmPlayers":        ag.get("tmPlayers", []),
                "reliability":      3,
                "trustworthiness":  3,
                "agents":    [],
                "scouts":    [],
                "pdpDeals":  [],
                "otherDeals": [],
                "notes":     "",
                "dateAdded": now,
            })

    # Append existing agencies not found in this scrape (manually added, etc.)
    for ag in existing:
        if ag["name"] not in scraped_names:
            merged.append(ag)

    os.makedirs(data_dir, exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(merged, f, indent=2, ensure_ascii=False)

    log(f"Guardado: {out_path}")
    log(f"Total na base de dados: {len(merged)} agências")
    log("DONE")


if __name__ == "__main__":
    main()
