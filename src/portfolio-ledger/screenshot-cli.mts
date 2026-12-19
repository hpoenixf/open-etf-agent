import { createInterface } from 'node:readline/promises';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createPortfolioLedger } from './store.mts';
import { readScreenshots, type ScreenshotPage } from './screenshot-reader.mts';
import { screenshotSession } from './screenshot-review.mts';

export async function reviewInTerminal(
  directory: string,
  pages: ScreenshotPage[],
  prompt: (line: string) => Promise<string>,
  show: (line: string) => void
) {
  if (!process.getuid || !isAbsolute(directory)) throw Error('SCREENSHOT_PRIVATE_FILE_REQUIRED');
  const actor = Object.freeze({}),
    ownerId = 'local-os:' + process.getuid(),
    workspaceId = 'portfolio-local';
  const ledger = createPortfolioLedger({
    directory,
    draftTtlMs: 15 * 60_000,
    ownerId,
    workspaceId,
    authorize: (c) =>
      c === actor ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : null
  });
  const session = screenshotSession(actor, ledger, pages);
  const preview = session.preview(actor);
  const ask = async (label: string) => {
    const answer = (await prompt(label + ' ')).trim();
    if (!answer || answer === 'cancel') throw Error('SCREENSHOT_CANCELLED');
    return answer;
  };
  show('仅本地识别。核对原图，回车或输入 cancel 取消。确认后在私有账本目录保留逐行复核记录。');
  for (const page of preview.pages)
    show(
      JSON.stringify({
        image: page.image,
        asOf: page.asOf,
        total: page.total,
        unmatched: page.unmatched
      })
    );
  show('疑似重叠行 ' + JSON.stringify(preview.possibleOverlaps));
  let previous: Parameters<typeof session.cancel>[1];
  let imported = false;
  try {
    for (;;) {
      const accountId = await ask('账户代号');
      const asOf = await ask('持仓日期 YYYY-MM-DD');
      const total = await ask('人民币合计（两位小数，未知填 ?）');
      const scope = await ask('范围 whole-portfolio / account / unknown');
      const rows = [];
      for (const page of preview.pages)
        for (const row of page.rows) {
          show(JSON.stringify(row));
          const answer = await ask(
            '逐行输入 代码 金额 份额 分类（未知金额或份额填 ?），重叠填 overlap 保留行ID'
          );
          const fields = answer.split(/\s+/);
          if (fields[0] === 'overlap' && fields.length === 2)
            rows.push({ decision: 'overlap', id: row.id, duplicateOf: fields[1] });
          else if (fields.length === 4)
            rows.push({
              decision: 'keep',
              id: row.id,
              code: fields[0],
              amount: fields[1] === '?' ? null : fields[1],
              units: fields[2] === '?' ? null : fields[2],
              bucket: fields[3]
            });
          else throw Error('SCREENSHOT_REVIEW_REQUIRED');
        }
      const draft = await session.prepare(
        actor,
        { accountId, asOf, total: total === '?' ? null : total, scope, rows },
        previous
      );
      previous = draft.ref;
      show(
        JSON.stringify(
          { input: draft.input, anomalies: draft.anomalies, reconciliation: draft.reconciliation },
          null,
          2
        )
      );
      const decision = await ask('输入 edit 重新核对，或输入 review 确认已逐项核对上述异常');
      if (decision === 'edit') continue;
      if (decision !== 'review') throw Error('SCREENSHOT_CANCELLED');
      const reviewed = await session.review(
        actor,
        draft.ref,
        draft.anomalies.map((a) => a.id)
      );
      const phrase = 'confirm ' + draft.ref.version.slice(0, 12);
      if ((await ask('本次入账请输入 ' + phrase)) !== phrase) throw Error('SCREENSHOT_CANCELLED');
      const saved = await session.confirm(actor, reviewed);
      imported = true;
      if (!saved.version) throw Error('SCREENSHOT_CONFIRMED_RECEIPT_UNAVAILABLE');
      show('已确认 ' + saved.version.versionId);
      try {
        await writeFile(
          join(directory, 'screenshot-review-' + draft.ref.version + '.json'),
          JSON.stringify({
            versionId: saved.version.versionId,
            ref: draft.ref,
            pages: draft.pages,
            correction: draft.correction
          }),
          { flag: 'wx', mode: 0o600 }
        );
      } catch {
        throw Error('SCREENSHOT_CONFIRMED_RECEIPT_UNAVAILABLE');
      }
      return saved;
    }
  } finally {
    if (!imported) await session.cancel(actor, previous);
  }
}

if (import.meta.main) {
  const [directory, ...paths] = process.argv.slice(2);
  let terminal;
  try {
    if (process.platform !== 'darwin') throw Error('SCREENSHOT_LOCAL_OCR_UNAVAILABLE');
    if (
      !process.stdin.isTTY ||
      !process.stdout.isTTY ||
      !directory ||
      !isAbsolute(directory) ||
      !paths.length
    )
      throw Error('SCREENSHOT_PRIVATE_TERMINAL_REQUIRED');
    const pages = await readScreenshots(paths);
    const io = createInterface({ input: process.stdin, output: process.stdout });
    terminal = io;
    await reviewInTerminal(
      directory,
      pages,
      (line) => io.question(line),
      (line) => process.stdout.write(line + '\n')
    );
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const messages: Record<string, string> = {
      SCREENSHOT_PRIVATE_TERMINAL_REQUIRED: '请在本地交互终端提供私有账本目录和图片绝对路径。',
      SCREENSHOT_LOCAL_OCR_UNAVAILABLE: '本地识别不可用。需要 macOS、Swift 和 Vision。未上传图片。',
      SCREENSHOT_LAYOUT_UNSUPPORTED: '未识别到支持的表头或持仓行。请改用手工导入。',
      SCREENSHOT_CANCELLED: '已取消，未入账。',
      SCREENSHOT_EXPIRED: '草稿已过期，请重新识别。',
      SCREENSHOT_CONFIRMED_RECEIPT_UNAVAILABLE:
        '已入账，但复核记录写入失败。请先核对账本，勿重复提交。',
      PORTFOLIO_TOTAL_MISMATCH: '逐行金额与合计不符，请重新对账。'
    };
    process.stderr.write(
      (Object.hasOwn(messages, code)
        ? messages[code]
        : '操作未完成，请检查私有文件权限、图片格式、逐行输入和账本状态。') + '\n'
    );
    process.exitCode = 1;
  } finally {
    terminal?.close();
  }
}
