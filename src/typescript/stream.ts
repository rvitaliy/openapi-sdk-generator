import type { Operation } from '../core/model.ts';
import { renderType } from './schema-types.ts';
import type { ValidatorRegistry } from './validators.ts';

export function renderStreamDecoder(
  operation: Operation,
  typeName: string,
  registry: ValidatorRegistry,
  validators: Set<string>,
): string {
  const events = operation.responses.flatMap(({ representations }) =>
    representations.flatMap(({ events }) => events ?? []),
  );
  if (events.length === 0) return '';
  const variants = [];
  const cases = [];
  for (const { name, pointer } of events) {
    const dataType = renderType({ $ref: pointer });
    const event = JSON.stringify(name);
    const validator = registry.register(pointer, operation.id);
    validators.add(validator);
    variants.push(`  | { readonly event: ${event}; readonly data: ${dataType} }`);
    cases.push(
      `    case ${event}: return ${validator}(value) ? { event, data: value as ${dataType} } : null;`,
    );
  }
  return `
export type ${typeName}Event =
${variants.join('\n')};

export function decode${typeName}Event(event: string, data: unknown): ${typeName}Event | null {
  if (typeof data !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  // Each standalone validator checks the response component used by its event.
  switch (event) {
${cases.join('\n')}
    default: return null;
  }
}
`;
}
