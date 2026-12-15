import { validateProtectedHostSnapshot, validateProtectedCsvResult } from '../tools/host.mts';
import { canonical, digest, fail, fields } from './codec.mts';
import type { Call, Checkpoint, Message, ToolResult } from './contracts.mts';
import { hasProtectedSemantics } from './definition.mts';

// Calls are positional within each assistant group. A non-CSV tool still
// consumes its slot, in both the original transcript and its working copy.
function* protectedPairs(messages: Message[]) {
  let calls: Call[] = [];
  let cursor = 0;
  for (let index = 0; index < (messages?.length ?? 0); index++) {
    const message = messages[index];
    if (message.role === 'assistant') {
      calls = message.calls || [];
      cursor = 0;
    } else if (message.role === 'tool') {
      const call = calls[cursor++];
      if (message.result?.value?.schemaVersion === 'protected-artifact@1')
        yield { index, call, message, result: message.result };
    }
  }
}

// Mask only individually verified fields in a private validation copy. Any
// other protected fact is out of place. Session stores the original bytes.
export function validateCheckpointPayload(value: Checkpoint, protectedProfile: boolean) {
  let checked = value;
  if (protectedProfile && value?.host?.schemaVersion === 'tool-host-protected@1') {
    const protection = value.host.protection;
    validateProtectedHostSnapshot(value.host, protection);
    checked = structuredClone(value);
    checked.host = null;
    const mask = (call: Call | undefined, result: ToolResult) => {
      validateProtectedCsvResult(call, result, protection);
      return { ...result, value: null };
    };
    if (value.result?.value?.schemaVersion === 'protected-artifact@1') {
      if (
        value.phase !== 'result-committed' &&
        !(value.phase === 'terminal' && ['failed', 'cancelled'].includes(value.status))
      )
        fail('INVALID_PROTECTED_CHECKPOINT');
      checked.result = mask(value.proposal?.calls?.[value.cursor], value.result);
    }

    const originals = new Map<string | undefined, { call: Call; message: Message }>();
    for (const { index, call, message, result } of protectedPairs(value.messages)) {
      if (call?.id !== message.callId || originals.has(message.callId))
        fail('INVALID_PROTECTED_CHECKPOINT');
      checked.messages[index] = { ...message, result: mask(call, result) };
      originals.set(message.callId, { call, message });
    }
    if (value.working) {
      fields(value.working, ['schemaVersion', 'messages', 'noteRef', 'hash']);
      if (
        value.working.schemaVersion !== 'working-input@1' ||
        !Array.isArray(value.working.messages) ||
        value.working.hash !== digest(JSON.stringify(value.working.messages))
      )
        fail('INVALID_PROTECTED_CHECKPOINT');
      for (const { index, call, message, result } of protectedPairs(value.working.messages)) {
        const original = originals.get(message.callId);
        if (
          !original ||
          canonical(call) !== canonical(original.call) ||
          canonical(message) !== canonical(original.message)
        )
          fail('INVALID_PROTECTED_CHECKPOINT');
        originals.delete(message.callId);
        checked.working!.messages[index] = { ...message, result: mask(call, result) };
      }
    }
  }
  if (hasProtectedSemantics(checked)) fail('INVALID_PROTECTED_CHECKPOINT');
}
