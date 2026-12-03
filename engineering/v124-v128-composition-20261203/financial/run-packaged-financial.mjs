import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile, readdir} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const root = resolve(process.argv[2]);
const candidate = resolve(process.argv[3]);
const expectedHead = '04e3f57026257df138c643106dc579aba703e601';
const expectedTree = '34f141b0360aa76d84407dc5f79007fa59922cad';
const cli = join(candidate, 'dist/src/financial-report-cli.mjs');
const preload = join(candidate, 'test/fixtures/financial-report-network.mjs');
const guard = join(candidate, 'scripts/financial-report-offline-guard.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const startedAt = new Date().toISOString();
const logs = join(root, 'logs');
const workspace = join(root, 'workspace');
const commands = [];
const jsonFile = async (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');
const git = (...args) => {
  const result = spawnSync('git', args, {cwd:candidate, encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
async function files(directory, prefix = '') {
  const result = [];
  for (const entry of await readdir(join(directory, prefix), {withFileTypes:true})) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...await files(directory, path));
    else {
      assert.equal(entry.isFile(), true, 'ordinary artifact member required: ' + path);
      const bytes = await readFile(join(directory, path));
      result.push({path, bytes:bytes.length, sha256:hash(bytes)});
    }
  }
  return result.sort((a,b) => a.path.localeCompare(b.path, 'en'));
}
async function execute(label, args, {network = false, offline = true} = {}) {
  const ordinal = commands.length + 1;
  const name = String(ordinal).padStart(2, '0') + '-' + label;
  const stdoutPath = join(logs, name + '.stdout.json');
  const stderrPath = join(logs, name + '.stderr.txt');
  const networkReceipt = join(logs, name + '.network.json');
  const envPatch = {NODE_OPTIONS:'', TZ:'UTC', ...(network ? {
    FINANCIAL_TEST_NETWORK:'success', FINANCIAL_TEST_NETWORK_RECEIPT:networkReceipt,
    HTTPS_PROXY:'http://proxy.example:8080', https_proxy:'', NO_PROXY:'', no_proxy:'', NODE_USE_ENV_PROXY:'1',
  } : {})};
  const argv = [...(network ? ['--import',preload] : []), ...(offline ? ['--import',guard] : []), cli, ...args];
  const command = 'env ' + Object.entries(envPatch).map(([key,value]) => key + '=' + quote(value)).join(' ') +
    ' ' + [process.execPath,...argv].map(quote).join(' ');
  const begin = Date.now();
  const result = spawnSync(process.execPath, argv, {
    cwd:candidate, env:{...process.env,...envPatch}, encoding:'utf8', timeout:30000, maxBuffer:4194304,
  });
  await writeFile(stdoutPath, result.stdout ?? '');
  await writeFile(stderrPath, result.stderr ?? '');
  commands.push({ordinal, label, command, cwd:candidate, exit:result.status, signal:result.signal,
    elapsedMs:Date.now()-begin, offlineGuard:offline, syntheticNetwork:network,
    stdoutPath, stdoutSha256:hash(result.stdout ?? ''), stderrPath, stderrSha256:hash(result.stderr ?? ''),
    ...(network ? {networkReceipt} : {}), ...(result.error ? {error:result.error.code} : {})});
  await jsonFile(join(root, 'commands.json'), commands);
  assert.equal(result.status, 0, label + ': ' + (result.stderr || result.error?.message));
  return JSON.parse(result.stdout);
}

await mkdir(logs, {recursive:true});
try {
  assert.equal(git('rev-parse','HEAD'), expectedHead);
  assert.equal(git('rev-parse','HEAD^{tree}'), expectedTree);
  assert.equal(git('status','--short','--untracked-files=no'), '');
  const buildFiles = await files(join(candidate, 'dist'));
  await jsonFile(join(root, 'build-members.json'), buildFiles);
  const buildDigest = hash(JSON.stringify(buildFiles));
  const {syntheticCatalog} = await import(pathToFileURL(join(candidate, 'scripts/financial-report-demo.mjs')));
  const catalog = {schemaVersion:'financial-disclosure-catalog@1', disclosures:syntheticCatalog.disclosures
    .filter(source => ['orion-fy2024','orion-fy2025'].includes(source.id))
    .map(source => source.id === 'orion-fy2024' ? {...source,
      title:source.title+' — synthetic controlled-network fixture only',
      license:'official-reference-only', announcementUrl:'https://example.com/'+source.id,
      pdfUrl:'https://example.com/'+source.id+'.pdf'} : source)};
  const catalogPath = join(root, 'catalog.json');
  await jsonFile(catalogPath, catalog);
  const sourcePins = {};
  for (const source of catalog.disclosures) {
    const packaged = await readFile(join(candidate,'dist/fixtures/financial-report',source.id+'.pdf'));
    assert.deepEqual(packaged, await readFile(join(candidate,'fixtures/financial-report',source.id+'.pdf')));
    sourcePins[source.id] = hash(packaged);
  }
  await execute('init', ['init','--workspace',workspace]);
  const selected = await execute('catalog', ['catalog','--catalog',catalogPath,'--company','Orion Synthetic']);
  assert.equal(selected.disclosures.length, 2);
  const acquired = await execute('acquire', ['acquire','--workspace',workspace,'--catalog',catalogPath,
    '--id','orion-fy2024','--network-profile','system-direct@1'], {network:true,offline:false});
  const imported = await execute('import', ['import','--workspace',workspace,'--catalog',catalogPath,
    '--id','orion-fy2025','--pdf',join(candidate,'dist/fixtures/financial-report/orion-fy2025.pdf')], {offline:false});
  assert.equal(acquired.originalSha256, sourcePins['orion-fy2024']);
  assert.equal(imported.originalSha256, sourcePins['orion-fy2025']);
  const transport = JSON.parse(await readFile(commands.find(row => row.label === 'acquire').networkReceipt,'utf8'));
  assert.equal(transport.liveNetwork, false);
  assert.equal(transport.calls.length, 2);
  assert.ok(transport.calls.every(row => row.url.startsWith('https://example.com/')));
  const pages = [];
  for (const disclosure of catalog.disclosures) {
    const page = await execute('page-'+disclosure.id, ['page','--workspace',workspace,'--id',disclosure.id,'--number','1']);
    assert.equal(page.originalSha256, sourcePins[disclosure.id]);
    assert.equal(page.readOutcome.schemaVersion, 'original-read-outcome@1');
    assert.equal(page.readOutcome.citation, 'original-read');
    assert.equal(page.sha256, hash(page.text));
    pages.push(page);
  }
  const metrics = catalog.disclosures.map((source,index) => {
    const page = pages[index], at = page.lines.findIndex(line => line.text === 'Revenue');
    assert.ok(at >= 0 && page.lines[at+1]);
    return {id:'revenue-'+source.period.label,label:'Revenue',concept:'revenue',disclosureId:source.id,
      selector:{kind:'line-token',page:1,line:page.lines[at+1].line,token:1},
      interpretation:{unit:index === 0 ? 'USD million':'USD billion', normalizedUnit:'USD million',
        basis:'US-GAAP',scope:'consolidated',measurementBasis:'reported',period:source.period,
        evidence:[{disclosureId:source.id,page:1,fromLine:1,toLine:page.lines.length}]}};
  });
  const plan = {schemaVersion:'financial-report-plan@1',id:'composed-synthetic-periods',
    title:'Composed packaged CLI synthetic financial evidence',disclosures:catalog.disclosures.map(source=>source.id),
    sourcePins,metrics,adjustments:[],
    comparisons:[{id:'growth',label:'Revenue growth',baselineMetricId:metrics[0].id,currentMetricId:metrics[1].id}],
    sections:[{id:'revenue',title:'Revenue with locked original pages',metricIds:metrics.map(metric=>metric.id),comparisonIds:['growth'],chart:true}]};
  const planPath = join(root, 'plan.json');
  await jsonFile(planPath, plan);
  const locked = await execute('lock', ['lock','--workspace',workspace,'--plan',planPath]);
  const report = await execute('report', ['report','--workspace',workspace,'--lock',locked.lockSha256,'--out',join(root,'report')]);
  const dataset = JSON.parse(await readFile(join(report.directory,'dataset.json'),'utf8'));
  const charts = JSON.parse(await readFile(join(report.directory,'charts.json'),'utf8'));
  assert.deepEqual(dataset.metrics.map(metric=>metric.value), [1000,1200]);
  assert.equal(dataset.comparisons[0].difference, 200);
  assert.equal(dataset.comparisons[0].growthPercent, 20);
  assert.equal(charts.charts.length, 1);
  assert.equal(charts.charts[0].status, 'available');
  assert.equal(charts.charts[0].datasetSha256, dataset.sha256);
  assert.deepEqual(charts.charts[0].spec.series[0].values, dataset.metrics.map(metric=>metric.value));
  assert.deepEqual(charts.charts[0].receipt.data.rows.map(row=>row.value), dataset.metrics.map(metric=>metric.value));
  assert.match(charts.charts[0].receipt.receiptId, /^chart-evidence:sha256:[a-f0-9]{64}$/);
  const beforeMembers = await files(report.directory);
  const verified = await execute('offline-verify', ['verify','--bundle',report.directory,'--expected-manifest',report.manifestSha256]);
  assert.equal(verified.verified,true);
  assert.equal(verified.networkRequests,0);
  assert.equal(verified.parserInvocations,0);
  const recomputed = await execute('offline-recompute', ['recompute','--bundle',report.directory,'--out',join(root,'recomputed')]);
  assert.equal(recomputed.manifestSha256,report.manifestSha256);
  const afterMembers = await files(recomputed.directory);
  assert.deepEqual(afterMembers,beforeMembers);
  assert.deepEqual(await files(report.directory),beforeMembers);
  for (const member of beforeMembers) assert.deepEqual(
    await readFile(join(report.directory,member.path)), await readFile(join(recomputed.directory,member.path)));
  const trace = await execute('offline-trace', ['trace','--bundle',report.directory,'--id','growth']);
  assert.equal(trace.metrics.length,2);
  assert.ok(trace.metrics.every(metric=>metric.originalSha256 === sourcePins[metric.disclosureId]));
  const origins = [];
  for (const source of catalog.disclosures) {
    const record = JSON.parse(await readFile(join(report.directory,'evidence/disclosures',source.id+'.json'),'utf8'));
    origins.push({id:source.id,originalSha256:record.originalSha256,origin:record.origin});
  }
  assert.deepEqual(origins.map(source=>source.origin.kind), ['approved-web-pdf','current-material']);
  assert.equal(git('status','--short','--untracked-files=no'), '');
  assert.equal(hash(JSON.stringify(await files(join(candidate,'dist')))),buildDigest);
  await jsonFile(join(root,'report-members.json'), beforeMembers);
  const receipt = {schemaVersion:'financial-composed-packaged-receipt@1',status:'passed',startedAt,
    completedAt:new Date().toISOString(),candidateHead:expectedHead,candidateTree:expectedTree,
    node:process.version,entrypoint:cli,entrypointSha256:hash(await readFile(cli)),
    dependencyLockSha256:hash(await readFile(join(candidate,'package-lock.json'))),
    build:{definition:'sha256 of JSON.stringify(sorted [{path,bytes,sha256}] under dist)',
      digest:buildDigest,files:buildFiles.length,membersPath:join(root,'build-members.json'),unchanged:true},
    scope:'One composed packaged CLI path; synthetic acquisition and licensed local import; no live official network qualification',
    commandCount:commands.length,commandExits:commands.map(command=>command.exit),commandsPath:join(root,'commands.json'),
    sourcePins,origins,pageEvidence:pages.map(page=>({id:page.disclosureId,page:page.page,sourceRef:page.sourceRef,
      originalSha256:page.originalSha256,pageSha256:page.sha256,readOutcome:page.readOutcome})),
    syntheticNetwork:{liveNetwork:false,profile:'system-direct@1',requests:transport.calls.length,receiptPath:commands[2].networkReceipt},
    output:{datasetSha256:dataset.sha256,lockSha256:locked.lockSha256,manifestSha256:report.manifestSha256,
      logicalReportCount:1,recomputedCopies:1,charts:report.charts,metrics:dataset.metrics.length,comparisons:dataset.comparisons.length,
      normalizedUnit:'USD million',values:dataset.metrics.map(metric=>metric.value),difference:200,growthPercent:20,
      chartReceiptId:charts.charts[0].receipt.receiptId,reportDirectory:report.directory,recomputedDirectory:recomputed.directory,
      allMembersByteIdentical:true,members:beforeMembers.length,membersPath:join(root,'report-members.json'),
      coreHashes:beforeMembers.filter(member=>!member.path.startsWith('evidence/'))},
    offline:{freshProcesses:3,guard,networkRequests:verified.networkRequests,parserInvocations:verified.parserInvocations,
      guardLimitation:'Audit instrumentation, not an operating-system network sandbox'},
    trackedCandidateUnchanged:true,
    unverified:['Live official native download success (not retried)',
      'Live provider, production, private GUI or actual account data',
      'OCR and independent accounting interpretation',
      'Platform network profile and full historical financial suite were not rerun in this composed check']};
  await jsonFile(join(root,'receipt.json'),receipt);
  const markdown = `# Composed financial packaged CLI receipt\n\n`+
    `Status: **passed**. One isolated synthetic path, ${commands.length} packaged CLI subprocesses, all exits 0.\n\n`+
    `Candidate: \`${expectedHead}\`; tree \`${expectedTree}\`; Node ${process.version}.\n\n`+
    `Orion FY2024 uses the existing controlled transport with fixture-only responses; FY2025 uses the existing local material import. No official endpoint was called. Both physical first-page reads retain original-read outcomes and exact original hashes.\n\n`+
    `One logical report, ${report.charts} chart, ${dataset.metrics.length} metrics, ${dataset.comparisons.length} comparison: 1000 → 1200 USD million, difference 200, growth 20%. Chart series and chart evidence rows use the same dataset.\n\n`+
    `Dataset: \`${dataset.sha256}\`\n\nLock: \`${locked.lockSha256}\`\n\nManifest: \`${report.manifestSha256}\`\n\n`+
    `Three fresh guarded processes ran verify, recompute and trace. All ${beforeMembers.length} bundle members, including manifest, match byte for byte; original report bytes remain unchanged. Guarded verify reports zero network requests and zero parser invocations.\n\n`+
    `Exact argv/env/cwd, exits and stdout/stderr hashes: [commands.json](commands.json). Input and bundle pins: [receipt.json](receipt.json), [build-members.json](build-members.json), [report-members.json](report-members.json). Frozen scope: [acceptance.json](acceptance.json).\n\n`+
    `The tracked checkout and packaged dist digest remain unchanged. Build digest: \`${buildDigest}\`.\n\n`+
    `## Reproduce in a fresh data directory\n\n\`\`\`sh\n${[process.execPath,join(root,'run-packaged-financial.mjs'),root+'-rerun',candidate].map(quote).join(' ')}\n\`\`\`\n\n`+
    `## Unverified\n\n`+receipt.unverified.map(item=>'- '+item).join('\n')+'\n\nThe offline guard is acceptance instrumentation, not an OS network sandbox. Historical financial suites and real-source receipts remain separate evidence.\n';
  await writeFile(join(root,'receipt.md'),markdown);
  process.stdout.write(JSON.stringify({status:receipt.status,commands:commands.length,exits:receipt.commandExits,
    datasetSha256:dataset.sha256,manifestSha256:report.manifestSha256,membersIdentical:beforeMembers.length,
    receipt:join(root,'receipt.json')},null,2)+'\n');
} catch (error) {
  await jsonFile(join(root,'failure.json'),{status:'failed',at:new Date().toISOString(),message:error.message,
    stack:error.stack,commands:commands.length,commandsPath:join(root,'commands.json')});
  throw error;
}
