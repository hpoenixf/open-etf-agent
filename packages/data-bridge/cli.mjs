#!/usr/bin/env node
import { openSync, constants, fstatSync, readSync, closeSync } from 'node:fs';
import { createBridge, localProvider } from './index.mjs';

function load(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 128 * 1024) throw new Error();
    const data = Buffer.alloc(stat.size);
    if (readSync(fd, data) !== data.length) throw new Error();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } finally {
    closeSync(fd);
  }
}

try {
  const [path, metric, on, knownBy] = process.argv.slice(2);
  if (![3, 5, 6].includes(process.argv.length))
    throw new Error('USAGE: fundlix-bridge FILE [METRIC ON [KNOWN_BY]]');
  const bridge = createBridge({ local: localProvider(load(path)) });
  const list = bridge.search();
  if (metric === undefined) console.log(JSON.stringify(list));
  else {
    const cap = list.find((c) => c.metric === metric);
    if (!cap) throw new Error('UNKNOWN_METRIC');
    console.log(JSON.stringify(await bridge.query(cap.handle, { on, knownBy })));
  }
} catch (error) {
  console.error(
    [
      'UNKNOWN_METRIC',
      'INVALID_QUERY',
      'USAGE: fundlix-bridge FILE [METRIC ON [KNOWN_BY]]'
    ].includes(error.message)
      ? error.message
      : 'INVALID_FILE'
  );
  process.exitCode = 1;
}
