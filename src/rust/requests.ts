import { formUrlEncoded } from '../core/contract.ts';
import type { Operation } from '../core/model.ts';
import type { RustOptions } from '../index.ts';
import { headerKeys } from './headers.ts';
import { rustString } from './literals.ts';
import { rustField, rustIdentifier, snake } from './models.ts';
import type { rustValidation } from './validation.ts';

// Portable requests own the bytes so a synchronous adapter can retry after the
// borrowed DTO has gone out of scope. Never derive Debug for headers or bodies.
const prepared = `pub(crate) struct PreparedRequest {
    pub(crate) method: &'static str,
    pub(crate) path: String,
    pub(crate) headers: Vec<(&'static str, String)>,
    pub(crate) body: Option<Vec<u8>>,
}`;

const ureqAdapter = `impl PreparedRequest {
    /// Borrow this request for one attempt. Add authentication before calling send_ureq.
    pub(crate) fn as_ureq_request(
        &self,
        base: &ureq::http::Uri,
    ) -> Result<ureq::http::Request<Option<&[u8]>>, PrepareError> {
        let scheme = match base.scheme_str() {
            Some(scheme @ ("http" | "https")) => scheme,
            _ => return Err(PrepareError::InvalidBase),
        };
        let authority = base.authority().ok_or(PrepareError::InvalidBase)?;
        if authority.as_str().contains('@') || authority.host().is_empty()
            || (authority.as_str() != authority.host() && authority.port().is_none())
        {
            return Err(PrepareError::InvalidBase);
        }
        let uri = ureq::http::Uri::builder()
            .scheme(scheme)
            .authority(authority.clone())
            .path_and_query(self.path.as_str())
            .build()
            .map_err(PrepareError::Http)?;
        let mut request = ureq::http::Request::builder().method(self.method).uri(uri);
        for (name, value) in &self.headers {
            let mut header = ureq::http::HeaderValue::try_from(value.as_str())
                .map_err(|_| PrepareError::InvalidHeader(name))?;
            header.set_sensitive(true);
            request = request.header(*name, header);
        }
        if self.body.is_some()
            && !self.headers.iter().any(|(name, _)| name.eq_ignore_ascii_case("content-type"))
        {
            request = request.header(ureq::http::header::CONTENT_TYPE, "application/json");
        }
        request.body(self.body.as_deref()).map_err(PrepareError::Http)
    }
}

/// Pass () for a bodyless request. An empty byte slice would force a body on GET.
pub(crate) fn send_ureq(
    agent: &ureq::Agent,
    request: ureq::http::Request<Option<&[u8]>>,
) -> Result<ureq::http::Response<ureq::Body>, ureq::Error> {
    let (parts, body) = request.into_parts();
    match body {
        Some(bytes) => agent.run(ureq::http::Request::from_parts(parts, bytes)),
        None => agent.run(ureq::http::Request::from_parts(parts, ())),
    }
}`;

// Match the application/x-www-form-urlencoded encoding used by url::Url.
const pairEncoder = `fn _append_pair(target: &mut String, name: &str, value: &str) {
    fn encode(target: &mut String, text: &str) {
        const HEX: &[u8] = b"0123456789ABCDEF";
        for byte in text.bytes() {
            match byte {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'*' | b'-' | b'.' | b'_' => target.push(byte as char),
                b' ' => target.push('+'),
                _ => {
                    target.push('%');
                    target.push(HEX[(byte >> 4) as usize] as char);
                    target.push(HEX[(byte & 15) as usize] as char);
                }
            }
        }
    }
    encode(target, name);
    target.push('=');
    encode(target, value);
}`;

const queryEncoder = `fn append_query(path: &mut String, name: &str, value: &str) {
    path.push(if path.contains('?') { '&' } else { '?' });
    _append_pair(path, name, value);
}`;

const formEncoder = `fn _append_form_field(body: &mut String, name: &str, value: impl std::convert::AsRef<str>) {
    if !body.is_empty() {
        body.push('&');
    }
    _append_pair(body, name, value.as_ref());
}`;

export function requestHelpers(
  selected: readonly Operation[],
  transport: Exclude<RustOptions['transport'], 'external' | undefined>,
  strict: boolean,
) {
  const portable = transport !== 'reqwest';
  const helpers = portable ? [prepared] : [];
  if (portable || strict) {
    const errors = ['Json(serde_json::Error)', "InvalidHeader(&'static str)"];
    if (strict) errors.push("InvalidParameter(&'static str, &'static str)");
    if (transport === 'ureq') errors.push('InvalidBase', 'Http(ureq::http::Error)');
    helpers.push(`#[derive(Debug)]
pub(crate) enum PrepareError {
    ${errors.join(',\n    ')},
}`);
  }
  if (transport === 'ureq') helpers.push(ureqAdapter);
  const query = portable && selected.some((op) => op.parameters.some((p) => p.in === 'query'));
  const form = selected.some((op) => op.requestBody?.formFields !== undefined);
  if (query || form) helpers.push(pairEncoder);
  if (query) helpers.push(queryEncoder);
  if (form) helpers.push(formEncoder);
  return helpers;
}

type Binding = { name: string; field: string; optional: boolean };

function queryParameters(operation: Operation): Binding[] {
  const fields = new Set<string>();
  return operation.parameters
    .filter((p) => p.in === 'query')
    .map(({ name, required, schema }) => {
      if (typeof schema !== 'object' || schema.type !== 'string')
        throw new Error(
          `Unsupported Rust operation ${operation.id}: expected string query parameter ${name}`,
        );
      const field = rustField(snake(name.replaceAll(/[^a-zA-Z0-9_]/gu, '_')));
      if (!/^[a-z_][a-z0-9_]*$/u.test(field) || field === '_' || fields.has(field))
        throw new Error(`Invalid or conflicting Rust query field ${operation.id}.${name}`);
      fields.add(field);
      return { name, field, optional: !required };
    });
}

function parameterStruct(type: string, values: readonly Binding[]) {
  const fields = values.map(
    ({ field, optional }) =>
      `    pub(crate) ${field}: ${optional ? "Option<&'a str>" : "&'a str"},`,
  );
  return `#[derive(Clone, Copy)]
pub(crate) struct ${type}<'a> {
${fields.join('\n')}
}`;
}

function bindings(source: string, values: readonly Binding[], emit: (literal: string) => string) {
  return values.map(({ name, field, optional }) => {
    const access = `${source}.${field}`;
    const start = optional
      ? `if let Some(value) = ${access} {`
      : `{\n        let value = ${access};`;
    return `    ${start}
        ${emit(rustString(name))}
    }`;
  });
}

function validateParameters(
  operation: Operation,
  query: Binding[],
  headers: Binding[],
  validation: ReturnType<typeof rustValidation>,
) {
  const checks: string[] = [];
  for (const parameter of operation.parameters) {
    if (typeof parameter.schema !== 'object') continue;
    const header = parameter.in === 'header';
    const name = header ? parameter.name.toLowerCase() : parameter.name;
    const check = validation.string(parameter.schema, operation.id + '.' + name);
    const field = (header ? headers : query).find((p) => p.name === name);
    if (!field) throw new Error(`Missing Rust parameter ${name} for ${operation.id}`);
    checks.push(
      ...bindings(
        header ? 'headers' : 'query',
        [field],
        (key) => `${check}.map_err(|keyword| PrepareError::InvalidParameter(${key}, keyword))?;`,
      ),
    );
  }
  return checks;
}

export function requestBuilder(
  operation: Operation,
  model: string,
  request: string | undefined,
  portable: boolean,
  validation: ReturnType<typeof rustValidation>,
) {
  const name = rustIdentifier(snake(operation.id));
  const path = rustString(operation.path);
  const query = queryParameters(operation);
  const keys = headerKeys({
    ...operation,
    parameters: operation.parameters.filter((p) => p.in !== 'query'),
  });
  const headers = keys.map((key) => {
    const name = key.replace('?', '');
    return { name, field: name.replaceAll('-', '_'), optional: key.endsWith('?') };
  });
  const parameters = portable ? [] : ['client: &reqwest::Client', 'base: &reqwest::Url'];
  if (request !== undefined) parameters.push(`body: &${request.replace("<'a>", "<'_>")}`);
  const declarations = [];
  if (headers.length) {
    parameters.push(`headers: ${model}Headers<'_>`);
    declarations.push(parameterStruct(model + 'Headers', headers));
  }
  if (query.length) {
    parameters.push(`query: ${model}Query<'_>`);
    declarations.push(parameterStruct(model + 'Query', query));
  }
  const { strict } = validation;
  const lines: string[] = strict ? validateParameters(operation, query, headers, validation) : [];
  if (strict && operation.requestBody) {
    const check = validation.json(operation.requestBody.schema, model + 'Request', '&json');
    lines.push('    let json = serde_json::to_vec(body).map_err(PrepareError::Json)?;');
    lines.push(`    ${check}.map_err(PrepareError::Json)?;`);
  }
  const form = operation.requestBody?.formFields;
  if (form) {
    const fields = form.map(({ name, required }) => ({
      name,
      field: rustField(snake(name)),
      optional: !required,
    }));
    lines.push('    let mut form = String::new();');
    lines.push(
      ...bindings('body', fields, (key) => `_append_form_field(&mut form, ${key}, value);`),
    );
  }
  let result: string;
  if (portable) {
    result = 'Result<PreparedRequest, PrepareError>';
    lines.push(`    let ${query.length ? 'mut ' : ''}path = String::from(${path});`);
    lines.push(...bindings('query', query, (key) => `append_query(&mut path, ${key}, value);`));
    const initialHeaders = form
      ? `vec![("content-type", String::from("${formUrlEncoded}"))]`
      : 'Vec::new()';
    if (headers.length) {
      lines.push(`    let mut fields = ${initialHeaders};`);
      lines.push(
        ...bindings(
          'headers',
          headers,
          (key) => `if value.bytes().any(|b| (b < 32 && b != 9) || b == 127) {
            return Err(PrepareError::InvalidHeader(${key}));
        }
        fields.push((${key}, value.to_owned()));`,
        ),
      );
    }
    const bytes = form
      ? 'form.into_bytes()'
      : strict
        ? 'json'
        : 'serde_json::to_vec(body).map_err(PrepareError::Json)?';
    lines.push(`    Ok(PreparedRequest {
        method: "${operation.method}",
        path,
        headers: ${headers.length ? 'fields' : initialHeaders},
        body: ${request === undefined ? 'None' : `Some(${bytes})`},
    })`);
  } else {
    result = strict
      ? 'Result<reqwest::RequestBuilder, PrepareError>'
      : headers.length
        ? 'Result<reqwest::RequestBuilder, reqwest::header::InvalidHeaderValue>'
        : 'reqwest::RequestBuilder';
    lines.push(`    let mut url = base.clone();
    url.set_path(${path});
    url.set_query(None);
    url.set_fragment(None);`);
    lines.push(
      ...bindings('query', query, (key) => `url.query_pairs_mut().append_pair(${key}, value);`),
    );
    const body =
      request === undefined
        ? ''
        : form
          ? `.header(reqwest::header::CONTENT_TYPE, "${formUrlEncoded}").body(form)`
          : strict
            ? '.header(reqwest::header::CONTENT_TYPE, "application/json").body(json)'
            : '.json(body)';
    const build = `client.${operation.method.toLowerCase()}(url)${body}`;
    if (headers.length) {
      lines.push(`    let mut request = ${build};`);
      lines.push(
        ...bindings(
          'headers',
          headers,
          (
            key,
          ) => `let mut value = reqwest::header::HeaderValue::try_from(value)${strict ? `.map_err(|_| PrepareError::InvalidHeader(${key}))` : ''}?;
        value.set_sensitive(true);
        request = request.header(${key}, value);`,
        ),
      );
      lines.push('    Ok(request)');
    } else lines.push(strict ? `    Ok(${build})` : '    ' + build);
  }
  const args = parameters.length ? `\n    ${parameters.join(',\n    ')},\n` : '';
  declarations.push(`pub(crate) fn ${name}(${args}) -> ${result} {
${lines.join('\n')}
}`);
  return declarations.join('\n\n');
}
