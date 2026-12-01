#!/usr/bin/env python3
"""Update anime_list.json from aniwave.by and clean stale/corrupted cache files."""

from __future__ import annotations

import html
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from bs4 import BeautifulSoup

BASE_DIR = Path(__file__).resolve().parent
CATALOG_PATH = BASE_DIR / "anime_list.json"
CACHE_DIR = BASE_DIR / "cache"
UPSTREAM_PAGE_URL = "https://aniwave.by/anime/page/{page}/?order=update"
MAX_PAGES_CAP = 100
REQUEST_DELAY_SEC = 0.25
EPISODE_TTL_SEC = 1800
SERVER_TTL_SEC = 3600
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


def fetch_html(url: str, timeout: int = 20) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Referer": "https://aniwave.by/",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def extract_max_page(soup: BeautifulSoup) -> int:
    max_page = 1
    pagination = soup.select_one("div.pagination")
    if pagination:
        for link in pagination.select("a.page-numbers"):
            href = link.get("href", "")
            m = re.search(r"/anime/page/(\d+)/", href)
            if m:
                max_page = max(max_page, int(m.group(1)))
            text = link.get_text(strip=True)
            if text.isdigit():
                max_page = max(max_page, int(text))
    return min(max_page, MAX_PAGES_CAP)


def parse_articles(soup: BeautifulSoup) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    for article in soup.select("article.bs"):
        link = article.select_one("div.bsx > a[href]") or article.select_one("a[href]")
        if not link:
            continue

        url = (link.get("href") or "").strip()
        if not url:
            continue

        parsed = urllib.parse.urlparse(url)
        slug = parsed.path.rstrip("/").split("/")[-1]
        if not slug:
            continue

        h2 = article.select_one("div.tt h2")
        raw_title = h2.get_text(strip=True) if h2 else (link.get("title") or "")
        title = html.unescape(raw_title).strip()
        if not title:
            continue

        img = article.select_one("img")
        thumb = ""
        if img:
            thumb = (img.get("src") or img.get("data-src") or "").strip()

        epx = article.select_one("span.epx")
        status = html.unescape(epx.get_text(strip=True)).strip() if epx else "Ongoing"

        items.append(
            {
                "slug": slug,
                "title": title,
                "url": url,
                "thumb": thumb,
                "status": status,
            }
        )
    return items


def scrape_catalog() -> list[dict[str, str]]:
    first_html = fetch_html(UPSTREAM_PAGE_URL.format(page=1))
    first_soup = BeautifulSoup(first_html, "html.parser")
    max_page = extract_max_page(first_soup)

    catalog: list[dict[str, str]] = []
    seen_slugs: set[str] = set()

    def add_items(page_items: list[dict[str, str]]) -> None:
        for item in page_items:
            if item["slug"] not in seen_slugs:
                seen_slugs.add(item["slug"])
                catalog.append(item)

    add_items(parse_articles(first_soup))

    for page in range(2, max_page + 1):
        time.sleep(REQUEST_DELAY_SEC)
        try:
            page_html = fetch_html(UPSTREAM_PAGE_URL.format(page=page))
        except (urllib.error.URLError, TimeoutError) as exc:
            print(f"[warn] failed page {page}: {exc}", file=sys.stderr)
            continue
        page_soup = BeautifulSoup(page_html, "html.parser")
        # Update max_page in case pagination reveals higher page numbers later
        max_page = max(max_page, extract_max_page(page_soup))
        page_items = parse_articles(page_soup)
        if not page_items:
            break
        add_items(page_items)

    return catalog


def write_catalog_atomic(catalog: list[dict[str, str]]) -> None:
    if not catalog:
        raise ValueError("Refusing to overwrite anime_list.json with empty catalog")

    payload = json.dumps(catalog, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_path = tempfile.mkstemp(prefix=".anime_list_", suffix=".tmp", dir=str(BASE_DIR))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(payload)
        os.chmod(tmp_path, 0o644)
        os.replace(tmp_path, CATALOG_PATH)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


def cleanup_cache() -> tuple[int, int]:
    if not CACHE_DIR.is_dir():
        return 0, 0

    now = time.time()
    removed_stale = 0
    removed_zero = 0

    for entry in CACHE_DIR.iterdir():
        if not entry.is_file():
            continue
        name = entry.name
        try:
            stat = entry.stat()
        except FileNotFoundError:
            continue

        if name.startswith(("episodes_", "servers_", "stream_")) and name.endswith(".json"):
            if stat.st_size == 0:
                entry.unlink(missing_ok=True)
                removed_zero += 1
                continue
            ttl = EPISODE_TTL_SEC if name.startswith("episodes_") else SERVER_TTL_SEC
            if (now - stat.st_mtime) >= ttl:
                entry.unlink(missing_ok=True)
                removed_stale += 1
        elif name.startswith("img_") and stat.st_size == 0:
            entry.unlink(missing_ok=True)
            removed_zero += 1

    return removed_stale, removed_zero


def prewarm_top_ongoing(catalog: list[dict[str, str]], limit: int = 5) -> int:
    warmed = 0
    ongoing = [item for item in catalog if item.get("status", "").lower() == "ongoing"]
    for item in ongoing[:limit]:
        slug = urllib.parse.quote(item["slug"])
        url = f"https://borgorninja.duckdns.org/anime/api.php?action=episodes&slug={slug}&refresh=1"
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
                if data.get("episodes"):
                    warmed += 1
        except Exception as exc:
            print(f"[warn] prewarm failed for {item['slug']}: {exc}", file=sys.stderr)
        time.sleep(0.15)
    return warmed


def main() -> int:
    catalog = scrape_catalog()
    write_catalog_atomic(catalog)
    removed_stale, removed_zero = cleanup_cache()
    warmed = prewarm_top_ongoing(catalog, limit=5)
    print(
        f"Updated anime_list.json with {len(catalog)} series; "
        f"cleaned {removed_stale} stale and {removed_zero} zero-byte cache files; "
        f"pre-warmed {warmed} ongoing series."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
