"""Run the stock ETF comparator on two saved iShares product pages (sector/fee only)."""
import argparse
import csv
from datetime import datetime, timezone
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import subprocess

ROOT = 'https://www.ishares.com/us/products/'
SOURCES = {
    'ITOT': ROOT + '239724/ishares-core-s-p-total-u-s-stock-market-etf',
    'IWB': ROOT + '239707/ishares-russell-1000-etf',
}
DATE_FIELD = 'webqc-datapoint="exposureBreakdowns-sector-asOf"'
DATE = re.compile(r'% of Market Value as of ([A-Za-z]{3} \d{2}, \d{4})')


class FundRows(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.row = self.cell = None
        self.headers = []
        self.is_header = False

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.row = []
        if tag in ('th', 'td'):
            self.cell = []
            self.is_header = tag == 'th'

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag in ('th', 'td') and self.row is not None and self.cell is not None:
            text = ' '.join(''.join(self.cell).split())
            (self.headers if self.is_header else self.row).append(text)
            self.cell = None
        if tag == 'tr' and self.row is not None:
            if self.row:
                self.rows.append(self.row)
            self.row = None


def bps(s):
    if not isinstance(s, str) or not re.fullmatch(r'\d{1,3}(\.\d{1,2})?', s):
        raise ValueError('unexpected iShares percentage')
    whole, _, frac = s.partition('.')
    return int(whole)*100 + int(frac.ljust(2, '0'))


def walk(value):
    if isinstance(value, dict):
        yield value
        for item in value.values():
            yield from walk(item)
    elif isinstance(value, list):
        for item in value:
            yield from walk(item)


def load(path, ticker, observed):
    raw = path.read_bytes()
    if not raw or len(raw) > 8 * 1024 * 1024:
        raise ValueError('invalid issuer source size')
    s = raw.decode('utf-8', 'replace')
    if s.count(DATE_FIELD) != 1:
        raise ValueError('expected one dated iShares sector section')
    tail = s.split(DATE_FIELD, 1)[1]
    date = DATE.match(tail.split('>', 1)[1].split('<', 1)[0].strip())
    if not date or datetime.strptime(date[1], '%b %d, %Y').date().isoformat() != observed:
        raise ValueError('issuer sector date differs from requested observation')
    table = re.search(r'<table\b.*?</table>', tail, re.S)
    if not table or table.start() > 5000:
        raise ValueError('could not locate sector table after its date')
    rows = FundRows()
    rows.feed(table[0])
    if rows.headers != ['Type', 'Fund'] or len(rows.rows) != 12:
        raise ValueError('unexpected iShares sector table shape')
    matched = False
    for body in re.findall(r'<script\b[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', s, re.S):
        nodes = list(walk(json.loads(body)))
        if not any(x.get('url') == SOURCES[ticker] for x in nodes):
            continue
        fees = [x['value'] for x in nodes if x.get('name') == 'Expense Ratio:'
                and x.get('description') == 'Fees as stated in the prospectus']
        if len(fees) != 1 or matched:
            raise ValueError('issuer fee disclosure ambiguous')
        matched = True
        fee = bps(fees[0])
    if not matched:
        raise ValueError('issuer identity or fee missing')
    marks = [(label, bps(weight.removesuffix('%'))) for label, weight in rows.rows if weight.endswith('%')]
    if len(marks) != 12 or len(set(label for label, _ in marks)) != 12 or sum(v for _, v in marks) != 10000:
        raise ValueError('issuer sector data must contain 12 unique rows and add to exactly 10,000 bps')
    return fee, marks, sha256(raw).hexdigest()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--source-dir', type=Path, required=True)
    ap.add_argument('--output', type=Path, required=True)
    ap.add_argument('--etf-cli', type=Path, required=True)
    ap.add_argument('--node', default='node')
    ap.add_argument('--start', required=True)
    ap.add_argument('--observed', required=True)
    ap.add_argument('--retrieved-at', required=True)
    a = ap.parse_args()
    retrieved = datetime.fromisoformat(a.retrieved_at)
    if retrieved.tzinfo is None or retrieved.utcoffset() != timezone.utc.utcoffset(retrieved):
        raise ValueError('retrieval evidence must use UTC')
    records = {ticker: load(a.source_dir / (ticker+'.html'), ticker, a.observed) for ticker in SOURCES}
    a.output.mkdir(mode=0o700, exist_ok=False)
    receipt = {'schemaVersion':'ishares-etf-comparison-receipt@1', 'sectorAsOf':a.observed,
               'retrievedAt':a.retrieved_at, 'feeBasis':'annual-expense-ratio',
               'convention':'issuer-displayed percent × 100; no weights normalized; fee disclosure as retrieved',
               'sources':{}}
    for ticker, (fee, marks, digest) in records.items():
        path = a.output / (ticker+'.csv')
        with path.open('w', encoding='utf-8', newline='') as f:
            w = csv.writer(f, lineterminator='\n')
            w.writerow(('kind','key','value'))
            pairs = {'fundId':ticker, 'shareClassId':ticker, 'currency':'USD', 'asOf':a.observed,
                     'feeBps':fee, 'feeBasis':'annual-expense-ratio',
                     'sectorsClassification':'iShares-sector', 'sectorsCoverage':'complete'}
            w.writerows(('meta',key,value) for key,value in pairs.items())
            w.writerows(('sector',label,value) for label,value in marks)
        receipt['sources'][ticker] = {'url':SOURCES[ticker], 'htmlSha256':digest,
            'csvSha256':sha256(path.read_bytes()).hexdigest(), 'feeBps':fee, 'sectorRows':len(marks)}
    command = [a.node, str(a.etf_cli), '--left', str(a.output/'ITOT.csv'), '--right', str(a.output/'IWB.csv'),
               '--start', a.start, '--end', a.observed]
    for fmt in ('json', 'html'):
        report = subprocess.check_output(command + ['--format', fmt])
        (a.output/('comparison.'+fmt)).write_bytes(report)
        receipt['report'+fmt.capitalize()+'Sha256'] = sha256(report).hexdigest()
    (a.output/'sources.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf-8')


if __name__ == '__main__':
    main()
