import { localBook } from './fund-pdf-host.mts';
import { readPrivatePortfolioJson } from './statement.mts';
import { reviewFundEvidence } from './fund-evidence.mts';
try {
  const [directory, versionId, on, knownBy, path, ...extra] = process.argv.slice(2);
  if (!process.stdout.isTTY || extra.length) throw Error();
  const { ledger, context } = localBook(directory);
  const local = await readPrivatePortfolioJson(path);
  const result = await reviewFundEvidence({ ledger, local }, context, { versionId, on, knownBy });
  if (result.status !== 'reviewed') throw Error();
  console.log(JSON.stringify(result, null, 2));
} catch {
  console.error('请在本机私有终端传入账本目录、已确认版本、净值日期、知悉截止日和私有证据文件。');
  process.exitCode = 1;
}
