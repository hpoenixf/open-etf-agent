# Real data acceptance: two iShares issuer pages to the ETF comparison CLI

A narrow provider-free v1.1 acceptance case, not a generic ETF acquisition API or a recommendation. It reuses the existing three-column CSV format and the unmodified comparator, then links the CSV digests in its HTML to raw issuer page digests. No user portfolio, invented price series, adjusted weights, or live model was used.

| Issuer page | Page captured (UTC) | Sector as-of | Prospectus expense ratio | Whole-page SHA-256 |
| --- | --- | --- | ---: | --- |
| [ITOT](https://www.ishares.com/us/products/239724/ishares-core-s-p-total-u-s-stock-market-etf) | 2026-12-06 10:09:20 | 2026-12-03 | 3 bps | `30fc01919763c3152f928318e79f868b8485a8837fc0ae582fdca59be9ec9c98` |
| [IWB](https://www.ishares.com/us/products/239707/ishares-russell-1000-etf) | 2026-12-06 10:10:23 | 2026-12-03 | 15 bps | `a0c5487da4bf040a7c0ee5866f3d942344b5f0a3bc8413381616d8bcb20c3991` |

On Node 26.11.1, the actual CLI returned an ITOT-minus-IWB fee difference of **−12 bps** and a sector overlap of **9,923 bps**, the sum of the smaller weight per matched sector. Both inputs have 12 distinct rows totaling exactly 10,000 bps; the fee is from the issuer disclosure at collection time, not a historical fee observation assigned to the sector date. Holdings and returns explicitly report missing, and the two funds do not track the same index. A request for the wrong sector date was refused before writing any output.

The original HTML is not redistributed in Git. Save the two public pages as `input/ITOT.html` and `input/IWB.html` without reserializing them. Verify their market-value-date captions; if either page has rolled forward, retain the new pages and use their actual common date. With the same input bytes:

```sh
python3 engineering/acceptance/ishares-etf-comparison/ishares-etf-compare.py \
  --source-dir input --output result --etf-cli src/etf-compare-cli.mjs \
  --start 2026-12-02 --observed 2026-12-03 --retrieved-at 2026-12-06T10:10:23Z
```

The start date is a required comparison window field, not evidence of historical returns. The extractor refuses a mismatched observation date, a missing fee/identity, or totals that do not already equal 10,000 bps; it never normalizes display rounding. It creates a new output directory with two CSV files, `comparison.json`, `comparison.html` and `sources.json`. The recorded output and CSV digests are in [the run receipt](./run-receipt.json). The HTML itself carries the *CSV* digests. Match those to the receipt, then use the source URLs and raw-page digests to trace the inputs. This case covers a saved-page acquisition path, not a GUI connection or scheduled fetching.
