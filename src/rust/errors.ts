import { isDeepStrictEqual } from 'node:util';
import type { Operation } from '../core/model.ts';
import { object, type rustModels, variantName } from './models.ts';

type Codes = Map<string, number>;

function errorCodes(operation: Operation): Codes {
  const codes: Codes = new Map();
  for (const { status, representations } of operation.responses) {
    if (/^2\d\d$/u.test(status) === true) continue;
    const at = operation.id + ' ' + status;
    const [json] = representations;
    if (
      /^[45]\d\d$/u.test(status) === false ||
      representations.length !== 1 ||
      json?.mediaType !== 'application/json'
    )
      throw new Error(`Unsupported Rust error response for ${at}`);
    const schema = object(json.validation?.schema, at);
    const values = object(schema.properties?.code, at).enum;
    if (schema.required?.includes('code') !== true || values === undefined || values.length === 0)
      throw new Error(`Expected required Rust error codes for ${at}`);
    for (const code of values) {
      if (typeof code !== 'string' || codes.has(code) === true)
        throw new Error(`Invalid or ambiguous Rust error code for ${at}`);
      codes.set(code, Number(status));
    }
  }
  if (codes.size === 0) throw new Error(`Missing Rust error codes for ${operation.id}`);
  return codes;
}

// Sharing an enum between endpoints must not broaden the accepted status/code pairs.
export function rustErrors() {
  const groups = new Map<string, { command?: Codes; lookup?: Codes }>();
  function add(name: string, operation: Operation, lookup: boolean) {
    const group = groups.get(name) ?? {};
    const member = lookup === true ? 'lookup' : 'command';
    const codes = errorCodes(operation);
    if (group[member] !== undefined && isDeepStrictEqual(group[member], codes) === false)
      throw new Error(`Incompatible Rust error codes for ${name} in ${operation.id}`);
    group[member] = codes;
    groups.set(name, group);
  }
  function render(models: ReturnType<typeof rustModels>) {
    return [...groups].map(([name, { command, lookup }]) => {
      const values = [...new Set([...(command?.keys() ?? []), ...(lookup?.keys() ?? [])])].sort();
      models.add(name, { type: 'string', enum: values }, false);
      const arms = values.map((code) => {
        const original = command?.get(code);
        const result = lookup?.get(code);
        if (original !== undefined && result !== undefined && original !== result)
          throw new Error(`Conflicting Rust status for ${name}::${code}`);
        const guard =
          original === undefined ? 'lookup && ' : result === undefined ? '!lookup && ' : '';
        return `            Self::${variantName(code)} => ${guard}status == ${original ?? result},`;
      });
      const argument = isDeepStrictEqual(command, lookup) === true ? '_lookup' : 'lookup';
      return `impl ${name} {
    pub(super) fn accepts(self, status: u16, ${argument}: bool) -> bool {
        match self {
${arms.join('\n')}
        }
    }
}`;
    });
  }
  return { add, render };
}
