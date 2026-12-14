import { createActionConfirmations } from '../../src/actions/confirmation.mts';
import { reminderConfirmationAdapter } from '../../src/actions/reminder-confirmation.mts';

const [store, id, revision, checkpoint] = process.argv.slice(2);
const adapter = reminderConfirmationAdapter(store);
const execute = adapter.execute;
adapter.execute = async (draft) => {
  if (checkpoint === 'after-native-commit') await execute(draft);
  // The parent kills this process at a specified boundary with SIGKILL.
  // Keep a handle open after acknowledging that boundary.
  setInterval(() => {}, 60_000);
  process.send({ checkpoint });
  return new Promise(() => {});
};
const actions = createActionConfirmations({
  directory: store,
  workspaceId: 'local-cli',
  conversationId: 'synthetic',
  adapter
});
await actions.decide({ id, revision, choice: 'confirm' });
