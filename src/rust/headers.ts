import type { Operation } from '../core/model.ts';
import { rustIdentifier } from './models.ts';

export function headerKeys({ id, parameters }: Operation) {
  const keys = parameters
    .map(({ in: location, name, required, schema }) => {
      if (
        location !== 'header' ||
        /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/iu.test(name) === false ||
        typeof schema === 'boolean' ||
        schema.type !== 'string'
      )
        throw new Error(`Unsupported Rust operation ${id}: expected string headers`);
      return name.toLowerCase() + (required === true ? '' : '?');
    })
    .sort();

  for (const key of keys) rustIdentifier(key.replaceAll('-', '_').replace('?', ''));
  return keys;
}

// An adapter must explicitly opt in to each supported set of headers.
export function rustHeaders(signatures: Readonly<Record<string, string>> = {}) {
  const declarations = new Map<string, string>();
  if (new Set(Object.values(signatures)).size !== Object.keys(signatures).length)
    throw new Error('Conflicting Rust header aliases');

  function add(operation: Operation): string {
    const { id, parameters } = operation;
    if (parameters.length === 0) return 'Endpoint';
    const keys = headerKeys(operation);
    const signature = keys.join(',');
    const name = Object.hasOwn(signatures, signature) ? signatures[signature] : undefined;
    if (name === undefined || !/^[A-Z][A-Za-z0-9]*$/u.test(name))
      throw new Error(`Unsupported Rust operation ${id}: unexpected header signature`);
    if (declarations.has(name) === false) {
      const fields = [];
      const bindings = [];
      for (const key of keys) {
        const optional = key.endsWith('?');
        const header = optional === true ? key.slice(0, -1) : key;
        const field = header.replaceAll('-', '_');
        fields.push(
          `    pub(crate) ${field}: ${optional === true ? "Option<&'a str>" : "&'a str"},`,
        );
        bindings.push(
          optional === true
            ? `        if let Some(value) = self.${field} {
            request = super::sensitive_header(request, "${header}", value)?;
        }`
            : `        request = super::sensitive_header(request, "${header}", self.${field})?;`,
        );
      }
      const defaults = parameters.every((p) => p.required === false) === true ? ', Default' : '';
      declarations.set(
        name,
        `pub(crate) type ${name}Route = Endpoint<${name}Headers<'static>>;

#[derive(Clone, Copy${defaults})]
pub(crate) struct ${name}Headers<'a> {
${fields.join('\n')}
}

impl super::RequestHeaders for ${name}Headers<'_> {
    fn apply(
        self,
        mut request: reqwest::RequestBuilder,
    ) -> Result<reqwest::RequestBuilder, super::Failure> {
${bindings.join('\n')}
        Ok(request)
    }
}`,
      );
    }
    return `${name}Route`;
  }

  return { add, declarations };
}
