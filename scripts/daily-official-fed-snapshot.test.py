"""Offline contract checks for the optional Fed snapshot utility."""
import json
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch
from pathlib import Path

script = Path(__file__).with_name('daily-official-fed-snapshot.py').resolve()
api = runpy.run_path(script)
parse = api['records']
retrieved = '2026-12-17T00:15:00Z'
article = 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm'
header = b'<?xml version="1.0"?><rss version="2.0"><channel>'
footer = b'</channel></rss>'

def item(url=article, day='Wed, 16 Dec 2026 18:00:00 -0500', contents='Published &lt;b&gt;decision&lt;/b&gt;.'):
    return (f'<item><title>Example news</title><description>{contents}</description>'
            f'<link>{url}</link><pubDate>{day}</pubDate></item>').encode()

class FedSnapshot(unittest.TestCase):
    def test_decodes_bounded_text_and_preserves_distinct_dates(self):
        rows = parse(header + item(article + '#official') + footer, retrieved)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['url'], article)
        self.assertEqual(rows[0]['summary'], 'Published decision.')
        self.assertEqual(rows[0]['publishedAt'], '2026-12-16T23:00:00Z')
        self.assertEqual(rows[0]['retrievedAt'], retrieved)

    def test_offline_cli_keeps_article_and_retrieval_times_separate(self):
        with tempfile.TemporaryDirectory() as directory:
            rss = Path(directory) / 'fixture.xml'
            rss.write_bytes(header + item() + footer)
            cmd = [sys.executable, str(script), '--xml', str(rss)]
            result = subprocess.run(cmd + ['--retrieved-at', retrieved],
                                    cwd=directory, capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            rows = json.loads(result.stdout)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]['publishedAt'], '2026-12-16T23:00:00Z')
            self.assertEqual(rows[0]['retrievedAt'], retrieved)

            for invalid in ([], ['--retrieved-at', '2026-12-17T00:15:00+07:00']):
                with self.subTest(args=invalid):
                    result = subprocess.run(cmd + invalid, cwd=directory,
                                            capture_output=True, text=True, timeout=10)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, '')
                    self.assertIn('--retrieved-at', result.stderr)
                    self.assertEqual(list(Path(directory).iterdir()), [rss])

    def test_omits_nonpublisher_undated_or_oversized_entry(self):
        invalid = [
            item(url=article.replace('www.federalreserve.gov', 'untrusted.example')),
            item(day='Wed, 16 Dec 2026 18:00:00'),
            item(contents='o' * 500)
        ]
        self.assertEqual(parse(header + b''.join(invalid) + footer, retrieved), [])

    def test_normalizes_official_speeches_with_same_record_contract(self):
        speech = 'https://www.federalreserve.gov/newsevents/speech/example20261216a.htm'
        rows = parse(header + item(speech) + item() + footer, retrieved)
        self.assertEqual(len(rows), 2)
        self.assertTrue(any(row['publisher'] == 'federal-reserve' and row['url'] == speech
                            and row['publishedAt'] == '2026-12-16T23:00:00Z' for row in rows))

    def test_each_channel_fetches_exactly_one_fixed_url(self):
        for channel, url in api['FEEDS'].items():
            with self.subTest(channel=channel), patch('urllib.request.build_opener') as build:
                response = MagicMock()
                response.geturl.return_value = url
                response.status = 200
                response.headers.get_content_type.return_value = 'application/rss+xml'
                response.read1.side_effect = [header + footer, b'']
                opener = build.return_value
                opener.open.return_value.__enter__.return_value = response
                self.assertEqual(api['fetch'](channel), header + footer)
                opener.open.assert_called_once()
                request = opener.open.call_args.args[0]
                self.assertEqual(request.get_method(), 'GET')
                self.assertEqual(request.full_url, url)
                self.assertEqual(opener.open.call_args.kwargs, {'timeout': 8})

    def test_rejects_dtd_and_bounds_bytes(self):
        for payload in (b'<!DOCTYPE x [<!ENTITY e "y">]><rss/>', b'a' * (api['CAP'] + 1)):
            with self.assertRaises(ValueError):
                parse(payload, retrieved)

    def test_duplicate_normalized_url_and_instant_does_not_consume_snapshot_slots(self):
        same_instant = 'Wed, 16 Dec 2026 23:00:00 +0000'
        older = 'Tue, 15 Dec 2026 18:00:00 -0500'
        distinct = [item(article.replace('a.htm', f'b{i:02}.htm'), day=older) for i in range(10)]
        data = (header + item(contents='First accepted summary.')
                + item(article + '#official', day=same_instant, contents='Repeated summary.')
                + item(day=older) + b''.join(distinct) + footer)
        rows = parse(data, retrieved)
        self.assertEqual(len(rows), 12)
        keys = [(row['publishedAt'], row['url']) for row in rows]
        self.assertEqual(keys, sorted(set(keys), reverse=True))
        self.assertEqual(rows[0]['summary'], 'First accepted summary.')
        self.assertEqual([row['publishedAt'] for row in rows if row['url'] == article],
                         ['2026-12-16T23:00:00Z', '2026-12-15T23:00:00Z'])
        self.assertEqual({row['url'] for row in rows},
                         {article, *(article.replace('a.htm', f'b{i:02}.htm') for i in range(10))})

    def test_returns_at_most_twelve_items(self):
        rows = parse(header + b''.join(item(article.replace('a.htm', str(i) + '.htm')) for i in range(14)) + footer, retrieved)
        self.assertEqual(len(rows), 12)

if __name__ == '__main__':
    unittest.main()
