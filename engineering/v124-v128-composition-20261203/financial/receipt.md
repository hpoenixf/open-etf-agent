# Composed financial packaged CLI receipt

Status: **passed**. One isolated synthetic path, 11 packaged CLI subprocesses, all exits 0.

Candidate: `04e3f57026257df138c643106dc579aba703e601`; tree `34f141b0360aa76d84407dc5f79007fa59922cad`; Node v26.11.1.

Orion FY2024 uses the existing controlled transport with fixture-only responses; FY2025 uses the existing local material import. No official endpoint was called. Both physical first-page reads retain original-read outcomes and exact original hashes.

One logical report, 1 chart, 2 metrics, 1 comparison: 1000 → 1200 USD million, difference 200, growth 20%. Chart series and chart evidence rows use the same dataset.

Dataset: `22c9cc616da6996c0b17002ea24e1862c60c914db419988bb269101b547f70a1`

Lock: `d4c602e12313b8154f17d20d6b86c3d620fefa28c28dddc602ad101f2071aa36`

Manifest: `75f8bc6abab89379f0a528c24142fd961c8896d7ca6ccfc6e12b1047eb4d048e`

Three fresh guarded processes ran verify, recompute and trace. All 14 bundle members, including manifest, match byte for byte; original report bytes remain unchanged. Guarded verify reports zero network requests and zero parser invocations.

Exact argv/env/cwd, exits and stdout/stderr hashes: [commands.json](commands.json). Input and bundle pins: [receipt.json](receipt.json), [build-members.json](build-members.json), [report-members.json](report-members.json). Frozen scope: [acceptance.json](acceptance.json).

The tracked checkout and packaged dist digest remain unchanged. Build digest: `f29c237e1df3ef4f43b5413107ec9eece3c7a7954d0fa0e0328b77afb2c05d96`.

## Reproduce in a fresh data directory

```sh
'/workspace/scratch/f02e7d6d035d/toolchain/node_modules/node-linux-x64/bin/node' '/workspace/scratch/f02e7d6d035d/data/continuation-20261203/financial/run-packaged-financial.mjs' '/workspace/scratch/f02e7d6d035d/data/continuation-20261203/financial-rerun' '/workspace/scratch/f02e7d6d035d/composed-20261203'
```

## Unverified

- Live official native download success (not retried)
- Live provider, production, private GUI or actual account data
- OCR and independent accounting interpretation
- Platform network profile and full historical financial suite were not rerun in this composed check

The offline guard is acceptance instrumentation, not an OS network sandbox. Historical financial suites and real-source receipts remain separate evidence.
