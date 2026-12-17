#!/usr/bin/env python3
"""Capture one selected official Fed RSS feed as local Daily Watch hints."""
import argparse
import email.utils
import html.parser
import json
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

FEEDS = {
    'monetary': 'https://www.federalreserve.gov/feeds/press_monetary.xml',
    'speeches': 'https://www.federalreserve.gov/feeds/speeches.xml',
}
CAP = 256 * 1024
UA = 'Fundlix-public-feed/0.1 (+https://github.com/hpoenixf/fundlix)'
ARTICLE = re.compile(r'/newsevents/(?:pressreleases|speech|testimony)/[A-Za-z0-9_-]{1,101}\.htm')

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, new_url):
        return None

class Excerpt(html.parser.HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'template'):
            self.hidden += 1
        elif not self.hidden and tag in ('br', 'div', 'p', 'li'):
            self.parts.append(' ')

    def handle_endtag(self, tag):
        if self.hidden and tag in ('script', 'style', 'template'):
            self.hidden -= 1

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)

def plain(raw, cap):
    parser = Excerpt()
    parser.feed(raw or '')
    parser.close()
    text = ' '.join(''.join(parser.parts).split())
    # Long publisher titles/descriptions stay omitted rather than
    # silently turning a clipped sentence into a quotation.
    return text if text and len(text.encode()) <= cap else None

def stamp(value):
    date = email.utils.parsedate_to_datetime(value)
    if date.utcoffset() is None:
        raise ValueError('timezone required')
    return date.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')

def records(data, fetched_at):
    if not 0 < len(data) <= CAP or re.search(br'<!\s*(?:DOCTYPE|ENTITY)\b', data, re.I):
        raise ValueError('feed size or DTD')
    # UTF-8 only: reject NUL before XML parsing so encoded DTD cannot hide.
    xml = data.decode('utf-8-sig')
    if '\0' in xml:
        raise ValueError('embedded NUL')
    root = ET.fromstring(xml)
    if root.tag != 'rss' or root.find('channel') is None:
        raise ValueError('expected RSS channel')
    results = []
    seen = set()
    for item in root.findall('./channel/item')[:60]:
        url = (item.findtext('link') or '').strip()
        parsed = urlsplit(url)
        if (parsed.scheme != 'https' or parsed.netloc != 'www.federalreserve.gov'
                or parsed.query or not ARTICLE.fullmatch(parsed.path)):
            continue
        title = plain(item.findtext('title'), 160)
        summary = plain(item.findtext('description'), 420)
        if not title or not summary:
            continue
        try:
            when = stamp(item.findtext('pubDate'))
        except (ValueError, TypeError, OverflowError):
            continue
        url = parsed._replace(fragment='').geturl()
        key = (url, when)
        if key in seen:
            continue
        seen.add(key)
        results.append({'publisher': 'federal-reserve', 'url': url,
                        'publishedAt': when, 'retrievedAt': fetched_at, 'title': title,
                        'summary': summary})
    return sorted(results, key=lambda item: (item['publishedAt'], item['url']), reverse=True)[:12]

def fetch(channel):
    feed = FEEDS[channel]
    started = time.monotonic()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    req = urllib.request.Request(feed, headers={'User-Agent': UA, 'Accept': 'application/rss+xml, application/xml, text/xml'})
    with opener.open(req, timeout=8) as response:
        if response.geturl() != feed or response.status != 200:
            raise ValueError('unexpected feed response')
        if response.headers.get_content_type() not in ('application/rss+xml', 'application/xml', 'text/xml'):
            raise ValueError('expected RSS content type')
        data = bytearray()
        while len(data) <= CAP:
            if time.monotonic() - started > 8:
                raise TimeoutError('feed request deadline')
            chunk = response.read1(min(CAP + 1 - len(data), 8192))
            if not chunk:
                break
            data.extend(chunk)
        return bytes(data)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--fetch', action='store_true', help='one request to the fixed official Fed RSS; no retries')
    mode.add_argument('--xml', type=Path, help='operator-saved official RSS bytes; no network')
    parser.add_argument('--channel', choices=FEEDS, default='monetary',
                        help='fixed official RSS to request with --fetch (default: monetary); offline input accepts either feed')
    parser.add_argument('--retrieved-at', help='actual recorded UTC retrieval timestamp, required with --xml')
    args = parser.parse_args()
    try:
        if args.fetch:
            if args.retrieved_at:
                parser.error('--retrieved-at is only valid with --xml')
            content = fetch(args.channel)
            fetched_at = datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')
        else:
            if not args.retrieved_at:
                parser.error('--xml requires the actual --retrieved-at UTC timestamp')
            if not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', args.retrieved_at):
                parser.error('expected --retrieved-at in YYYY-MM-DDTHH:MM:SSZ')
            datetime.fromisoformat(args.retrieved_at)
            if not args.xml.is_file():
                raise ValueError('expected a local XML file')
            with args.xml.open('rb') as document:
                content = document.read(CAP + 1)
            fetched_at = args.retrieved_at
        print(json.dumps(records(content, fetched_at), ensure_ascii=False, separators=(',', ':')))
    except (ValueError, TypeError, OSError, ET.ParseError) as error:
        # Do not print raw provider XML, local file paths, or request state.
        print('FED_OFFICIAL_FEED_UNAVAILABLE: ' + type(error).__name__, file=sys.stderr)
        return 1
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
