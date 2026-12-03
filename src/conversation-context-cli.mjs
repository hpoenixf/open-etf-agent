import {readFile} from 'node:fs/promises';
import {createConversationContext,projectConversationContext} from './conversation-context-compaction.mjs';

// Provider-free inspection of an explicitly selected frozen synthetic/approved packet.
try {
  const [action,flag,path,...rest] = process.argv.slice(2);
  if (action !== 'project' || flag !== '--input' || !path || rest.length) throw Object.assign(new Error(),{code:'CONVERSATION_CONTEXT_ARGUMENTS'});
  const raw = await readFile(path);
  if (raw.length > 2*1048576) throw Object.assign(new Error(),{code:'CONVERSATION_CONTEXT_INPUT_LIMIT'});
  const input = JSON.parse(raw.toString('utf8'));
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['reference','turns','messages','tools','maxBytes'].includes(key))) throw Object.assign(new Error(),{code:'CONVERSATION_CONTEXT_INPUT'});
  const context = createConversationContext(input);
  const projected = projectConversationContext({...input,context});
  process.stdout.write(JSON.stringify(projected,null,2)+'\n');
} catch (error) {
  process.stderr.write((error.code ?? 'CONVERSATION_CONTEXT_FAILED')+'\n');
  process.exitCode=2;
}
