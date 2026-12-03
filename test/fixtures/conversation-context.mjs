import {createHash} from 'node:crypto';
const hash = value => createHash('sha256').update(value).digest('hex');
export function syntheticHistory({count=8,answerRepeat=100,policy={}}={}) {
  const turns = Array.from({length:count},(_,index) => {
    const question = `Synthetic user ${index}: keep unit CNY, do not disclose private data; preserve this constraint ${index}.`;
    const answer = `Synthetic answer ${index}: context only.\n`+'This is synthetic explanation, not an investment recommendation. '.repeat(answerRepeat)
      +`\nSynthetic citation [${index+1}] and [C${index+1}], source-ID-${index}. Final qualification: uncertainty remains.`;
    return {messageId:`message-${index}`,runId:`run-${index}`,intentSha256:hash(question),question,answer,answerSha256:hash(answer),sourceIds:[`synthetic@v1:p${index+1}`]};
  });
  return {reference:{schemaVersion:'conversation-context@1',conversationId:'synthetic-conversation',configSha256:hash('synthetic-config'),policy,
    turns:turns.map(({messageId,runId,intentSha256,answerSha256}) => ({messageId,runId,intentSha256,answerSha256}))},turns,
    messages:[{role:'user',content:'Continue in CNY and retain the uncertainty; do not make a trade.'}],tools:[],maxBytes:24000};
}
