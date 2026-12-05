import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';

const skill=new URL('../src/owner-skills/daily-watch-brief/SKILL.md',import.meta.url);
test('daily brief prompts distinguish original filings and unnamed-source reporting even in the lead',async()=>{
  const text=await readFile(skill,'utf8');
  assert.ok(Buffer.byteLength(text)<=3000,'fits the production skill loader');
  assert.match(text,/Link primary filings for filing claims; label unnamed-source reporting inline, including the lead/);
  assert.match(text,/Do not name skipped themes or say why omitted, anywhere, including the lead/);
  assert.match(text,/select only a distinct in-window update with its own opened source/);
  assert.match(text,/without padding or theme quotas/);
});
