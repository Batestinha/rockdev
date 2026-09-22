import projection from './platform-integration-operations.v1.json' with { type: 'json' };

// Diagnostic lookup only. This pinned projection cannot authorize a request or
// add a permission; Platform independently checks the authoritative catalogue.
const patterns = projection.operations.map(operation => ({ id: operation.id, method: operation.method,
  pattern: new RegExp('^' + operation.routeTemplate.split(/(:[A-Za-z][A-Za-z0-9]*)/u).map(part => part.startsWith(':')
    ? '(?:' + (operation.parameterPatterns as Record<string, string>)[part.slice(1)] + ')'
    : part.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('') + '$', 'u') }));

export function platformOperationId(method: string, url: string): string {
  const pathname = url.split('?', 1)[0]!;
  return patterns.find(operation => operation.method === method && operation.pattern.test(pathname))?.id ?? 'rockdev.unregistered';
}
