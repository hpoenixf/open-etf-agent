import { isDeepStrictEqual } from 'node:util';
import type { GatewayInput } from './contracts.mts';

// Validate only the common wire representation. Do not choose tools, rewrite
// names or attempt to repair a schema: those decisions belong upstream.
export function wireToolDefinitions(tools: GatewayInput['tools']): GatewayInput['tools'] {
  try {
    const wire = JSON.parse(JSON.stringify(tools)) as GatewayInput['tools'];
    const names = new Set<string>();
    if (
      Array.isArray(wire) &&
      isDeepStrictEqual(wire, tools) &&
      wire.every((tool) => {
        const { name, description, parameters } = tool;
        if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/u.test(name) || names.has(name))
          return false;
        names.add(name);
        return (
          (description === undefined || typeof description === 'string') &&
          (parameters === undefined ||
            (typeof parameters === 'object' &&
              parameters !== null &&
              !Array.isArray(parameters))) &&
          Object.keys(tool).every((field) => ['name', 'description', 'parameters'].includes(field))
        );
      })
    )
      return wire;
  } catch {
    // Never report tool contents or errors thrown by custom serializers.
  }
  const code = 'PROVIDER_TOOL_MAPPING_INVALID';
  throw Object.assign(new Error(code), { code });
}
