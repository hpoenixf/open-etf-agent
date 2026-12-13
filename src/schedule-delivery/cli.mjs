#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runScheduledDeliveryCli } from './cli.mts';
export { runScheduledDeliveryCli };
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = await runScheduledDeliveryCli(process.argv.slice(2));
