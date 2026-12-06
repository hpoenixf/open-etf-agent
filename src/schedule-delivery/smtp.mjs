import { prepareScheduledSmtp } from '../scheduled-smtp.mjs';
import { fail, id } from './model.mjs';

// Thin adapter for the already-existing verified SMTP configuration. Credentials
// stay inside the native transport; task drafts contain only recipientRef and
// its immutable verifier/address binding. Calling this factory sends nothing.
export function createScheduledDeliverySmtpAdapter(
  env,
  { workspaceId, recipientRef = 'primary', prepare = prepareScheduledSmtp, ...options }
) {
  id(workspaceId);
  id(recipientRef);
  if (typeof prepare !== 'function') fail('SCHEDULE_DELIVERY_SMTP_CONFIG');
  return {
    async resolveDestination(selector) {
      if (selector.workspaceId !== workspaceId) return null;
      const adapter = prepare(env, options);
      if (!adapter) return null;
      const destination = adapter.resolveDestination();
      return { ...destination, recipientRef, revision: destination.version };
    },
    async mailTransport(payload) {
      // Resolve again just before dispatch; changed verifier/address config is
      // rejected by the original transport instead of redirecting an old task.
      const adapter = prepare(env, options);
      if (!adapter) return { status: 'not-dispatched' };
      return adapter.transport(payload);
    }
  };
}
