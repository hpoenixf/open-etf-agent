# SEC EDGAR quickstart: get one filing-backed number without a data key

This opt-in command reads Apple (AAPL, CIK `0000320193`) and returns one annual
USD revenue figure for an exact fiscal year end. It does not run Fundlix Agent
or a model, access a workspace, scan the SEC in the background, or fetch quotes.
Use a checkout that includes this command and a Node version supported by that
checkout. It uses only Node's standard library.

```sh
FUNDLIX_SEC_USER_AGENT='Your Name you@your-domain.example' \
  node src/sec-edgar-cli.mjs --issuer AAPL --period-end 2025-09-27
```

Replace the example with your own name or organization and a reachable email
you are authorized to send to the SEC. The email goes only in the SEC User-Agent
header. No account, authentication, or API key is required. Use `--issuer
0000320193` to select the same issuer by CIK. `--help` and the existing Fundlix
offline walkthrough do not access the network.

For this date, the [original Apple Form 10-K](https://www.sec.gov/Archives/edgar/data/320193/000032019325000079/aapl-20250927.htm)
shows **416,161 million USD** on the **Total net sales** line of the consolidated
statements of operations. The CLI’s output is in **whole USD**, not millions.
`filing.url` is the selected original; `latestOriginalAnnualFiling` separately
lists the most recent original 10-K in the current submissions window.
The metric records the US-GAAP tag, period start and end, currency and unit.
Both JSON evidence entries carry the official URL, retrieval time and SHA-256
of the response. This is a disclosure lookup, not a live quote or a model run.

## Missing or revised evidence

- The value must be USD in the selected annual 10-K. The exact end date and
  full-year period exclude quarters and partial year-to-date reports.
- `SEC_AMENDED_FILING_REVIEW`, `SEC_AMBIGUOUS_ANNUAL_FACT` or
  `SEC_COMPARATIVE_REVISION_REVIEW` means check the filings manually. The
  command does not guess which amendment or comparative value to use.
- `SEC_ANNUAL_FILING_MISSING` or `SEC_ANNUAL_FACT_MISSING` covers dates or facts
  outside this first reader's recent submissions and standard taxonomy
  coverage. No alternate ticker, period, term or currency is substituted.
- `SEC_RATE_LIMITED`, `SEC_ACCESS_DENIED`, `SEC_NOT_FOUND` and transport errors
  return no number. Check your declared contact or retry later as appropriate.
  The command does not retry automatically.

The command is limited to the [public submissions and companyfacts endpoints](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)
on `data.sec.gov`. It sends at most two sequential GETs per invocation, spaced
at least one second apart, with short timeouts and response-size limits.
Repeated reads in the same reader (not across CLI processes) share an in-flight
request and a 15-minute memory-only cache. An expired cache never becomes a
fallback and raw responses are not written to disk. The SEC's
[fair-access guidance](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)
sets a 10-request-per-second ceiling across the user's processes: do not spawn
parallel CLI processes to scan the service.

Offline regression: `node --test test/sec-edgar-cli.test.mjs`.

## 中文速查

把示例 `FUNDLIX_SEC_USER_AGENT` 改成你有权提供给 SEC 的姓名/组织和联系邮箱，
运行上面的一行命令。只查苹果、指定财年和当年合并净销售额，不用数据 Key 或模型。
输出 `filing.url` 可打开原始年报，`metric.value` 是美元而非百万美元。
若遇修订、期末相同却口径冲突、数据缺失或限流，命令不报数，也不使用过期缓存。
原有离线示例不受影响。
