# 本地知识库的更新、重建和原文查证

当前知识库来自研究项目的资料登记。用同一个 ID 重复登记同一文件时，复用已有文件和资料版本。新增独立资料用 `material register`，替换和移除时传入当前 revision。每次查询读取已经提交的活动版本。替换或删除后，下一次查询直接使用更新后的集合。

## 在一个新项目里复现

准备 Node 26.15.1–26.x 和锁定依赖。在仓库根目录运行以下命令，示例只使用自建文字。

```sh
mkdir -p test-output
ROOT=$(mktemp -d "$(pwd -P)/test-output/knowledge-lifecycle.XXXXXX")
PROJECT="$ROOT/project"
printf '%s\n' '{"schemaVersion":"research-project@1","gateway":{"mode":"fixture","provider":"test","protocol":"fixture@1","model":"fixture"},"capabilities":["report"]}' > "$ROOT/config.json"
printf '%s\n' 'Synthetic source v1. Draft policy uses Oldmarker.' > "$ROOT/source.md"
printf '%s' 'Oldmarker' > "$ROOT/query.txt"
node src/research-cli.mjs project init --project "$PROJECT" --config "$ROOT/config.json"
node src/research-cli.mjs material register --project "$PROJECT" --id policy --file "$ROOT/source.md"
node src/research-cli.mjs material register --project "$PROJECT" --id policy --file "$ROOT/source.md"
node src/research-cli.mjs knowledge rebuild --project "$PROJECT"
node src/research-cli.mjs knowledge query --project "$PROJECT" --query "$ROOT/query.txt" > "$ROOT/hit.json"
PAGE_SHA=$(node --input-type=module -e 'import fs from "node:fs"; console.log(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).sources[0].sha256)' "$ROOT/hit.json")
node src/research-cli.mjs knowledge read-page --project "$PROJECT" --id policy --revision 1 --page 1 --sha256 "$PAGE_SHA"

printf '%s\n' 'Synthetic source v2. Adopted policy uses Newmarker.' > "$ROOT/source.md"
node src/research-cli.mjs material replace --project "$PROJECT" --id policy --file "$ROOT/source.md" --revision 1
node src/research-cli.mjs knowledge query --project "$PROJECT" --query "$ROOT/query.txt"
printf '%s' 'Newmarker' > "$ROOT/query.txt"
node src/research-cli.mjs knowledge query --project "$PROJECT" --query "$ROOT/query.txt"
node src/research-cli.mjs material remove --project "$PROJECT" --id policy --revision 2
node src/research-cli.mjs knowledge query --project "$PROJECT" --query "$ROOT/query.txt"
```

第二次登记仍然返回 revision 1。替换后，`Oldmarker` 查询返回 `no-evidence`，`Newmarker` 命中 revision 2。移除后，新进程查询 `Newmarker` 也返回 `no-evidence`。通过 `material list` 可以查看尚在使用的资料和各自的 revision。

`read-page` 接受命中项的 `documentId`、`revision`、`page` 和可选的 `sha256`。它从已校验的本地导入原件读取对应文本。PDF 表示物理页，空白页之后的编号仍与原件一致。文本文件以导入时固定的 UTF-8 分页为准。PDF 使用可提取文本层，空白页和没有文本层的页会明确返回无可读文本。页面哈希错误、旧 revision、已移除资料和读取期间发生的登记冲突分别返回操作错误。删除作用于当前索引和页面查证，既有固定来源的历史保留规则沿用资料登记和 Run 合同。

## 关键词和本地向量

无配置时默认使用 BM25。每次查询由当前资料编译关键词索引，`knowledge rebuild` 可以独立验证同一份索引并回读 `generationSha256`、`indexSha256`、资料和页数。单次查询的原文结果仍遵循现有整页和字节上限。当前集合沿用最多 64 个登记项、每文件最多 16 页、合计最多 1 MiB 可检索文本。相同内容以 ID 排序选取一份进入检索。

操作人可以明确启用已有的本地 embedding worker。用[既有本地模型准备说明](dynamic-knowledge.md)中的模型、模型清单和 Python 环境，将运行配置保存为单独 JSON。下例的 `manifestSha256` 使用清单文件实际 SHA-256。

```json
{
  "mapping": {
    "schemaVersion": "local-embedding-runtime@1",
    "python": "/absolute/venv/bin/python",
    "modelDirectory": "/absolute/model",
    "manifestFile": "/absolute/model-manifest.json"
  },
  "profile": {
    "manifestSha256": "<model-manifest-file-sha256>",
    "model": "intfloat/multilingual-e5-small",
    "dimensions": 384,
    "maxTokens": 512
  }
}
```

给 `knowledge rebuild` 加上 `--embedding-runtime JSON_FILE` 以准备并保存当前代次的页面向量。给 `knowledge query` 加上同一配置以调用本地问题向量，再通过现有 RRF 合并关键词和向量排序。资料改版后，执行新一轮 `rebuild` 即可恢复混合检索。缓存缺失、损坏或本地 worker 不可用时，查询直接走 BM25，`retrieval.vector` 给出状态和原因。出现词元、执行时间或向量大小上限时同样走 BM25。模型进程和索引文件都在本机。

现有 `knowledge import` 和指定 `--manifest` 的查询仍可在未初始化的本地目录中读取固定文本快照。

## 固定用例

```sh
node --test --test-concurrency=1 \
  test/current-knowledge-cli.test.mjs test/knowledge-local-cli.test.mjs \
  test/research-materials.test.mjs test/research-materials-cli.test.mjs \
  test/knowledge-vectors.test.mjs
```

这些用例以独立 CLI 进程验证增量登记、失败替换、旧版回读拒绝、重启不召回已删除资料、空页后的 PDF 物理页、向量缺失降级、缓存损坏重建，以及移除与查询重叠时的回读边界。向量测试使用固定编码响应和本地进程故障。
