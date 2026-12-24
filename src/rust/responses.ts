import { isDeepStrictEqual } from 'node:util';
import type { Operation, Representation, StatusResponse } from '../core/model.ts';
import type { RustOperation } from '../index.ts';
import { literalValues, rustString } from './literals.ts';
import { isRustObject, object, type rustModels, snake, UnsupportedRustModel } from './models.ts';
import type { rustValidation } from './validation.ts';

type Validation = Pick<ReturnType<typeof rustValidation>, 'strict' | 'string' | 'response'>;

// Ranges and default are not assertions about any one status. Leave those
// responses to the caller, as in the original success-only decoder.
export function exactResponses({ id, responses }: Operation): StatusResponse[] {
  const exact = responses.filter(({ status }) => /^[1-5]\d\d$/u.test(status));
  if (!exact.some(({ status }) => status.startsWith('2') || status === '303')) {
    const codes = responses.map(({ status }) => status).join(', ');
    throw new Error(`Missing success response or redirect for ${id} (responses: ${codes})`);
  }
  return exact;
}

export function decoder(selected: readonly Operation[]): string {
  const kinds = new Set(
    selected
      .flatMap(exactResponses)
      .flatMap(({ representations }) => representations.map(({ kind }) => kind)),
  );
  const errors = ['Status(u16)', 'Json(serde_json::Error)'];
  if (kinds.has('empty')) errors.push('UnexpectedBody(u16)');
  if (kinds.has('text')) errors.push('Text(std::str::Utf8Error)', 'UnexpectedText(u16)');
  return `#[derive(Debug)]
pub(crate) enum DecodeError {
    Status(u16),
    Json(serde_json::Error),
}

#[derive(Debug)]
pub(crate) enum OutcomeDecodeError {
    ${errors.join(',\n    ')},
}

impl std::convert::From<DecodeError> for OutcomeDecodeError {
    fn from(error: DecodeError) -> Self {
        match error {
            DecodeError::Status(status) => Self::Status(status),
            DecodeError::Json(error) => Self::Json(error),
        }
    }
}

pub(crate) struct RawResponse<'a> {
    pub(crate) status: u16,
    pub(crate) headers: &'a [(&'a str, &'a [u8])],
    pub(crate) bytes: &'a [u8],
}

impl<'a> RawResponse<'a> {
    pub(crate) fn header(&self, name: &str) -> Option<&'a [u8]> {
        self.headers.iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| *value)
    }
}`;
}

function representation(id: string, { status, representations }: StatusResponse) {
  const [body] = representations;
  if (representations.length !== 1 || body === undefined) {
    if (/^[45]/u.test(status)) return undefined;
    throw new Error(`Expected one Rust representation for ${id} responses/${status}/content`);
  }
  if (body.kind === 'empty' || body.kind === 'json') return body;
  if (body.kind === 'text' && (body.mediaType === 'text/plain' || body.mediaType === 'text/html'))
    return body;
  if (/^[45]/u.test(status)) return undefined;
  throw new Error(
    `Unsupported Rust representation for ${id} responses/${status}/content/${body.mediaType}`,
  );
}

function textDecoder(
  { validation, mediaType }: Representation,
  id: string,
  checks: Validation | undefined,
) {
  const utf8 = 'std::str::from_utf8(bytes).map_err(OutcomeDecodeError::Text)';
  const plain = utf8 + '.map(str::to_owned)';
  if (!validation) return plain;
  const at = `${id} at ${validation.pointer}`;
  const schema = object(validation.schema, at);
  const allowed = ['type', 'enum', 'const', 'title', 'description', 'examples'];
  if (checks?.strict) allowed.push('minLength', 'maxLength', 'pattern', 'format');
  const keyword = Object.keys(schema).find((key) => !allowed.includes(key));
  if (keyword !== undefined)
    throw new UnsupportedRustModel(`Unsupported ${mediaType} keyword ${keyword} for ${at}`);
  const values = literalValues(schema, at);
  if (!values && schema.type !== 'string')
    throw new UnsupportedRustModel(`Expected a string for ${at}`);
  if (values && !values.every((value) => typeof value === 'string'))
    throw new UnsupportedRustModel(`Expected a string literal for ${at}`);
  if (checks?.strict) {
    const check = checks.string(schema, at);
    return `${utf8}.and_then(|value| {
            ${check}.map_err(|keyword| match keyword {
                "schema" => OutcomeDecodeError::Json(<serde_json::Error as serde::de::Error>::custom("Unsupported text schema")),
                _ => OutcomeDecodeError::UnexpectedText(status),
            })?;
            Ok(value.to_owned())
        })`;
  }
  if (!values) return plain;
  return `${utf8}.and_then(|value| {
            if !matches!(value, ${values.map(rustString).join(' | ')}) {
                return Err(OutcomeDecodeError::UnexpectedText(status));
            }
            Ok(value.to_owned())
        })`;
}

type Body = { status: string; body: Representation | undefined };
type Context = {
  id: string;
  names: RustOperation['names'];
  models: ReturnType<typeof rustModels>;
  validation: Validation | undefined;
};

function payload(
  { status, body }: Body,
  name: string,
  errorType: string,
  { id, names, models, validation }: Context,
) {
  const raw = { type: 'Vec<u8>', decode: 'Ok(bytes.to_vec())' };
  if (!body) return raw;
  if (body.kind === 'empty') return undefined;
  const httpError = /^[45]/u.test(status);
  if (body.kind === 'text') {
    try {
      return { type: 'String', decode: textDecoder(body, id, validation) };
    } catch (error) {
      if (httpError && error instanceof UnsupportedRustModel) return raw;
      throw error;
    }
  }
  if (body.validation === undefined) {
    if (httpError)
      return {
        type: 'serde_json::Value',
        decode: 'serde_json::from_slice(bytes).map_err(OutcomeDecodeError::Json)',
      };
    throw new Error(`Missing JSON schema for ${id} responses/${status}/content/${body.mediaType}`);
  }
  const at = `${id} at ${body.validation.pointer}`;
  try {
    // Probe before adding any nested types to the module. A raw fallback must
    // not reserve names or leave declarations for a partially modeled error.
    if (httpError) models.probe(name, body.validation.schema, false, names);
    const schema = object(body.validation.schema, at);
    const type = models.add(name, schema, false, names);
    let decode = `serde_json::from_slice::<${type}>(bytes)`;
    if (isRustObject(schema)) {
      models.requireJsonObject();
      decode = `serde_json::from_slice::<JsonObject<${type}>>(bytes).map(|JsonObject(body)| body)`;
    }
    decode += `.map_err(${errorType}::Json)`;
    return { type, decode: validation?.response(schema, name, decode, errorType, names) ?? decode };
  } catch (error) {
    if (httpError && error instanceof UnsupportedRustModel) return raw;
    if (error instanceof Error) throw new Error(`${error.message} for ${at}`, { cause: error });
    throw error;
  }
}

export function rustResponses(
  operation: Operation,
  options: RustOperation,
  models: ReturnType<typeof rustModels>,
  validation?: Validation,
): string {
  const { id } = operation;
  const model = id.charAt(0).toUpperCase() + id.slice(1);
  const outcome = model + 'Outcome';
  const decode = 'decode_' + snake(id);
  const responses = exactResponses(operation).map((response) => ({
    status: response.status,
    body: representation(id, response),
  }));
  const success = responses.filter(({ status }) => status.startsWith('2'));
  if (success.length === 0) success.push(...responses.filter(({ status }) => status === '303'));
  const first = success[0]!;

  // Keep the original result type when every success shares one JSON schema.
  // With mixed responses the exact status selects the corresponding payload.
  const shared =
    first.body !== undefined &&
    first.body.kind !== 'empty' &&
    success.every(
      ({ body }) =>
        body?.kind === first.body?.kind &&
        isDeepStrictEqual(body?.validation?.schema, first.body?.validation?.schema),
    );
  const legacy = shared && first.body?.kind === 'json';
  if (options.response !== undefined && !legacy)
    throw new Error(
      `A named Rust response model requires one shared JSON success schema for ${id}`,
    );
  const variants: string[] = [];
  const arms: string[] = [];
  const errorType = legacy ? 'DecodeError' : 'OutcomeDecodeError';
  const context = { id, names: options.names, models, validation };
  const common = shared
    ? payload(first, options.response ?? model + 'Response', errorType, context)
    : undefined;
  const result = common?.type ?? outcome;
  const parse = common?.decode ?? `${decode}_outcome(&RawResponse { status, headers: &[], bytes })`;
  for (const response of responses) {
    const { status } = response;
    const sharedSuccess = common && success.includes(response);
    const data = sharedSuccess
      ? common
      : payload(response, model + 'Response' + status, 'OutcomeDecodeError', context);
    const variant = 'Status' + status;
    const constructor = `${outcome}::${variant}`;
    if (data === undefined) {
      variants.push(`    ${variant},`);
      arms.push(`        ${status} if bytes.is_empty() => Ok(${constructor}),`);
      arms.push(`        ${status} => Err(OutcomeDecodeError::UnexpectedBody(${status})),`);
    } else {
      variants.push(`    ${variant}(${data.type}),`);
      const read = sharedSuccess
        ? `${decode}(${status}, bytes)${legacy ? '.map_err(OutcomeDecodeError::from)' : ''}`
        : data.decode;
      arms.push(`        ${status} => ${read}.map(${constructor}),`);
    }
  }
  return `pub(crate) enum ${outcome} {
${variants.join('\n')}
}

pub(crate) fn ${decode}_outcome(response: &RawResponse<'_>) -> Result<${outcome}, OutcomeDecodeError> {
    let bytes = response.bytes;
    let status = response.status;
    match status {
${arms.join('\n')}
        _ => Err(OutcomeDecodeError::Status(status)),
    }
}

pub(crate) fn ${decode}(status: u16, bytes: &[u8]) -> Result<${result}, ${errorType}> {
    match status {
        ${success.map(({ status }) => status).join(' | ')} => ${parse},
        _ => Err(${errorType}::Status(status)),
    }
}`;
}
