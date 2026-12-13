import { prepareScheduledSmtp } from '../scheduled-smtp.mjs';
import { fail, id } from './model.mts';

// Thin adapter for the already-existing verified SMTP configuration. Credentials
// stay inside the native transport; task drafts contain only recipientRef and
// its immutable verifier/address binding. Calling this factory sends nothing.
type SmtpEnvironment = Readonly<Record<string, string | undefined>>;
type SmtpDestination = { enabled: boolean; verified: boolean; address: string; version: string };
type SmtpOptions = { python?: string; testCaFile?: string };
type SmtpPreparation = (
  env: SmtpEnvironment,
  options: SmtpOptions
) => {
  resolveDestination(): SmtpDestination;
  transport(payload: unknown): unknown;
} | null;
export function createScheduledDeliverySmtpAdapter(
  env: SmtpEnvironment,
  {
    workspaceId,
    recipientRef = 'primary',
    prepare = prepareScheduledSmtp,
    ...options
  }: SmtpOptions & { workspaceId: string; recipientRef?: string; prepare?: SmtpPreparation }
) {
  id(workspaceId);
  id(recipientRef);
  if (typeof prepare !== 'function') fail('SCHEDULE_DELIVERY_SMTP_CONFIG');
  return {
    async resolveDestination(selector: { workspaceId?: string }) {
      if (selector.workspaceId !== workspaceId) return null;
      const adapter = prepare(env, options);
      if (!adapter) return null;
      const destination = adapter.resolveDestination();
      return { ...destination, recipientRef, revision: destination.version };
    },
    async mailTransport(payload: unknown) {
      // Resolve again just before dispatch; changed verifier/address config is
      // rejected by the original transport instead of redirecting an old task.
      const adapter = prepare(env, options);
      if (!adapter) return { status: 'not-dispatched' };
      return adapter.transport(payload);
    }
  };
}
