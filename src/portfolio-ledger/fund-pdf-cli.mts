import { openFundPdfReview } from './fund-pdf-host.mts';

try {
  const [directory, ...extra] = process.argv.slice(2);
  if (extra.length || !process.stdout.isTTY || !process.stdin.isTTY) throw Error();
  const app = await openFundPdfReview(directory);
  console.log(
    '仅限本机，链接 15 分钟内有效。勿分享链接。按 Ctrl+C 关闭。\n' + app.origin + '/#' + app.key
  );
  process.once('SIGINT', app.close);
} catch {
  console.error('请在私有终端运行 fund-pdf-cli.mts，传入当前用户独占的绝对目录（0700）。');
  process.exitCode = 1;
}
