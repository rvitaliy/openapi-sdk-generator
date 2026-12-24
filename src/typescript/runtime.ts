export type Client = Readonly<{
  baseUrl: string;
  fetch: typeof globalThis.fetch;
  abortBeforeFetch?: boolean;
  responseDiagnostics?: boolean;
  beforeRequest?: (context: RequestContext) => void | Promise<void>;
  readResponseBody?: (context: ResponseContext) => Promise<Uint8Array<ArrayBuffer>>;
}>;

export type RequestContext = {
  readonly operationId: string;
  readonly request: Request;
  readonly serializedBody?: string;
};

export type ResponseContext = RequestContext & { readonly response: Response };

export type CallOptions = Omit<RequestInit, 'method' | 'body'>;

export type OperationInput = {
  readonly path?: Readonly<Record<string, unknown>>;
  readonly query?: Readonly<Record<string, unknown>>;
  readonly headers?: Readonly<Record<string, unknown>>;
  readonly body?: unknown;
};

type Parameter = {
  readonly name: string;
  readonly in: 'path' | 'query' | 'header';
  readonly required: boolean;
};

type Representation = {
  readonly mediaType?: string;
  readonly validate?: {
    (this: ResponseDecodeOptions | undefined, body: unknown): boolean;
    readonly errors?: readonly { readonly keyword: string; readonly schemaPath: string }[] | null;
  };
};

type FormDefinition = {
  readonly fields: readonly Pick<Parameter, 'name' | 'required'>[];
  readonly minProperties: number;
  readonly maxProperties: number;
};

export type RequestDefinition = {
  readonly id: string;
  readonly method: string;
  readonly path: string;
  readonly parameters: readonly Parameter[];
  readonly requestBody?: {
    readonly required: boolean;
    readonly form?: FormDefinition;
  };
};

export type OperationDefinition = RequestDefinition & {
  readonly responses: Readonly<Record<string, readonly Representation[]>>;
};

/** A response body already decoded using the representation selected by the caller. */
export type ResponseInput = {
  readonly status: number;
  readonly headers: Headers;
  readonly mediaType: string | undefined;
  readonly body: unknown;
};

export type ResponseDecodeOptions = {
  /** Exact names of JSON Schema formats validated by the caller. */
  readonly delegateFormats?: readonly string[];
  /** Include a redacted diagnostic on response schema validation failures. */
  readonly responseDiagnostics?: boolean;
};

/** A bare response has an unknown body and media type. Declared operation variants default to JSON. */
export type HttpResponse<
  Status extends number | string = string,
  Body = unknown,
  MediaType extends string | undefined = string extends Status
    ? string | undefined
    : 'application/json',
> = {
  [Variant in Status]: {
    readonly kind: 'http';
    readonly variant: `${Variant}`;
    readonly status: Variant extends number ? Variant : number;
    readonly headers: Headers;
    readonly mediaType: MediaType;
    readonly body: Body;
  };
}[Status];

export type InvalidResponse = {
  readonly kind: 'invalid-response';
  readonly status: number;
  readonly headers: Headers;
  readonly reason: 'status' | 'media-type' | 'json' | 'schema' | 'unexpected-body';
  readonly diagnostic?: {
    readonly operationId: string;
    readonly keyword: string;
    /** Local to the failing schema. Omitted for paths outside the safe identifier subset. */
    readonly schemaPath?: string;
  };
};

export function createClient(config: {
  readonly baseUrl: string | URL;
  readonly fetch?: typeof globalThis.fetch;
  /** Set to false when the injected transport owns dispatch of an already-aborted request. */
  readonly abortBeforeFetch?: boolean;
  /** Include a redacted diagnostic on checked response schema validation failures. */
  readonly responseDiagnostics?: boolean;
  readonly beforeRequest?: NonNullable<Client['beforeRequest']>;
  readonly readResponseBody?: NonNullable<Client['readResponseBody']>;
}): Client {
  const url = new URL(config.baseUrl);
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new TypeError('Expected an HTTP base URL without credentials');
  }
  return {
    ...config,
    baseUrl: url.href,
    fetch: config.fetch ?? globalThis.fetch.bind(globalThis),
  };
}

function parameterValue(
  values: Readonly<Record<string, unknown>> | undefined,
  name: string,
): unknown {
  return values !== undefined && Object.hasOwn(values, name) === true ? values[name] : undefined;
}

function serializePrimitive(value: unknown, name: string): string {
  if (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value) === true)
  ) {
    return String(value);
  }
  throw new TypeError(`Parameter "${name}" must contain only strings, finite numbers, or booleans`);
}

const objectConstructorSource = Function.prototype.toString.call(Object);

export function isRecordPrototype(prototype: object | null): boolean {
  if (prototype === null || prototype === Object.prototype) return true;
  if (Reflect.getPrototypeOf(prototype) !== null) return false;

  // A foreign Object.prototype belongs to its own native Object constructor.
  // Descriptors let us check that relationship without invoking accessors.
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
  return (
    typeof constructor === 'function' &&
    Object.getOwnPropertyDescriptor(constructor, 'prototype')?.value === prototype &&
    Function.prototype.toString.call(constructor) === objectConstructorSource
  );
}

function isFlatRecord(
  value: unknown,
  realm: 'local' | 'any' = 'local',
): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value) === true) {
    return false;
  }
  const prototype = Reflect.getPrototypeOf(value);
  if (realm === 'any') return isRecordPrototype(prototype);
  return prototype === null || prototype === Object.prototype;
}

function encodeUriValue(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function queryPairs(value: unknown, name: string): readonly (readonly [string, string])[] {
  if (Array.isArray(value) === true) {
    return Array.from(value, (item) => [name, serializePrimitive(item, name)] as const);
  }
  if (isFlatRecord(value) === true) {
    return Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, serializePrimitive(item, name)] as const);
  }
  return [[name, serializePrimitive(value, name)]];
}

function serializeSimple(
  value: unknown,
  name: string,
  location: 'path' | 'header',
): string | undefined {
  if (Array.isArray(value) === true) {
    return value.length === 0
      ? undefined
      : Array.from(value, (item) => encodeUriValue(serializePrimitive(item, name))).join(',');
  }
  if (isFlatRecord(value) === true) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return undefined;
    return entries
      .flatMap(([key, item]) => [
        encodeUriValue(key),
        encodeUriValue(serializePrimitive(item, name)),
      ])
      .join(',');
  }
  const serialized = serializePrimitive(value, name);
  // Scalar HTTP headers carry the literal value, including opaque tokens and keys.
  return location === 'header' ? serialized : encodeUriValue(serialized);
}

function serializeRequestTarget(
  operation: RequestDefinition,
  input: Pick<OperationInput, 'path' | 'query'>,
): { pathname: string; query: string } {
  const path = operation.path.replace(/\{([^{}]+)\}/gu, (_, name: string) => {
    const supplied = parameterValue(input.path, name);
    const value = supplied === undefined ? undefined : serializeSimple(supplied, name, 'path');
    if (value === undefined) {
      throw new TypeError(`Missing path parameter "${name}"`);
    }
    return value;
  });
  // URL parsing would normalize these segments into a different operation path.
  if (/(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/iu.test(path) === true) {
    throw new TypeError('Operation path cannot contain dot segments');
  }
  if (path.startsWith('//') === true) {
    throw new TypeError('Operation path cannot start with two slashes');
  }
  const query: string[] = [];
  for (const { name, in: location, required } of operation.parameters) {
    if (location !== 'query') {
      continue;
    }
    const value = parameterValue(input.query, name);
    const pairs = value === undefined ? [] : queryPairs(value, name);
    if (pairs.length === 0 && required === true) {
      throw new TypeError(`Missing query parameter "${name}"`);
    }
    for (const [key, item] of pairs) {
      query.push(`${encodeUriValue(key)}=${encodeUriValue(item)}`);
    }
  }
  return { pathname: path, query: query.join('&') };
}

export function buildRequestTarget(
  operation: RequestDefinition,
  input: Pick<OperationInput, 'path' | 'query'>,
): string {
  const { pathname, query } = serializeRequestTarget(operation, input);
  return query === '' ? pathname : `${pathname}?${query}`;
}

function createRequestUrl(
  baseUrl: string,
  operation: RequestDefinition,
  input: OperationInput,
): URL {
  const { pathname, query } = serializeRequestTarget(operation, input);
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(/\/+$/u, '')}${pathname}`;
  url.hash = '';
  if (query !== '') {
    url.search = url.search === '' ? query : `${url.search}&${query}`;
  }
  return url;
}

function createRequestHeaders(
  operation: RequestDefinition,
  input: OperationInput,
  overrides: RequestInit['headers'],
): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (value !== undefined) {
      const serialized = serializeSimple(value, name, 'header');
      if (serialized !== undefined) {
        headers.set(name, serialized);
      }
    }
  }
  new Headers(overrides).forEach((value, name) => {
    headers.set(name, value);
  });
  for (const { name, in: location, required } of operation.parameters) {
    if (location === 'header' && required === true && headers.has(name) === false) {
      throw new TypeError(`Missing header parameter "${name}"`);
    }
  }
  return headers;
}

function serializeForm(body: unknown, definition: FormDefinition): string {
  if (isFlatRecord(body, 'any') === false) throw new TypeError('Expected a form request body');
  const form = new URLSearchParams();
  let count = 0;
  for (const { name, required } of definition.fields) {
    const value = parameterValue(body, name);
    if (value === undefined && required === false) continue;
    if (typeof value !== 'string') throw new TypeError(`Form field "${name}" must be a string`);
    // In Unicode mode a valid pair matches a single supplementary code point.
    if (/[\uD800-\uDFFF]/u.test(value)) {
      throw new TypeError(`Form field "${name}" must be well-formed Unicode`);
    }
    form.append(name, value);
    count++;
  }
  if (count < definition.minProperties || count > definition.maxProperties) {
    throw new TypeError('Invalid number of form fields');
  }
  return form.toString();
}

function prepareRequest(
  client: Client,
  operation: RequestDefinition,
  input: OperationInput,
  options?: CallOptions,
): RequestContext {
  const { baseUrl } = client;
  const url = createRequestUrl(baseUrl, operation, input);
  const headers = createRequestHeaders(operation, input, options?.headers);
  const request: RequestInit = { ...options, method: operation.method, headers };
  const form = operation.requestBody?.form;
  if (form !== undefined) {
    const suppliedContentType = headers.get('content-type');
    if (
      suppliedContentType !== null &&
      /^application\/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/iu.test(
        suppliedContentType,
      ) === false
    ) {
      throw new TypeError(
        'Form request body requires an application/x-www-form-urlencoded Content-Type',
      );
    }
    headers.set('content-type', 'application/x-www-form-urlencoded');
    request.body = serializeForm(input.body, form);
  } else if (input.body === undefined) {
    if (operation.requestBody?.required === true) {
      throw new TypeError('Missing JSON request body');
    }
    delete request.body;
  } else {
    if (operation.requestBody === undefined) {
      throw new TypeError('Unexpected JSON request body');
    }
    const body = JSON.stringify(input.body);
    if (body === undefined) {
      throw new TypeError('Request body must be serializable as JSON');
    }
    request.body = body;
    const suppliedContentType = headers.get('content-type');
    if (suppliedContentType === null) {
      headers.set('content-type', 'application/json');
    } else if (suppliedContentType.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      throw new TypeError('JSON request body requires an application/json Content-Type');
    }
  }
  return {
    operationId: operation.id,
    request: new Request(url, request),
    ...(typeof request.body === 'string' ? { serializedBody: request.body } : {}),
  };
}

async function dispatch(client: Client, context: RequestContext): Promise<Response> {
  const preflight = client.beforeRequest?.(context);
  if (preflight !== undefined) await preflight;
  if (client.abortBeforeFetch !== false) context.request.signal.throwIfAborted();
  return client.fetch(context.request);
}

export async function executeRaw(
  client: Client,
  operation: RequestDefinition,
  input: OperationInput,
  options?: CallOptions,
): Promise<Response> {
  return dispatch(client, prepareRequest(client, operation, input, options));
}

export function selectResponseVariant(
  status: number,
  responses: Readonly<Record<string, unknown>>,
): string | undefined {
  if (Number.isInteger(status) === false || status < 100 || status > 599) return undefined;
  const exact = String(status);
  const range = `${Math.trunc(status / 100)}XX`;
  return [exact, range, 'default'].find((variant) => Object.hasOwn(responses, variant) === true);
}

export function permitsBody(method: string, status: number): boolean {
  return (
    method.toUpperCase() !== 'HEAD' &&
    (status < 100 || status >= 200) &&
    status !== 204 &&
    status !== 205 &&
    status !== 304
  );
}

type SelectedResponse = {
  readonly variant: string;
  readonly representation: Representation;
};

export function normalizedMediaType(value: string | undefined): string | undefined {
  return value?.split(';', 1)[0]?.trim().toLowerCase();
}

function selectResponse(
  operation: OperationDefinition,
  status: number,
  mediaType: string | undefined,
): SelectedResponse | 'status' | 'media-type' {
  const variant = selectResponseVariant(status, operation.responses);
  const representations = variant === undefined ? undefined : operation.responses[variant];
  if (variant === undefined || representations === undefined) return 'status';

  if (
    permitsBody(operation.method, status) === false ||
    representations.every((entry) => entry.mediaType === undefined) === true
  ) {
    return { variant, representation: {} };
  }

  const representation = representations.find((entry) => entry.mediaType === mediaType);
  return representation === undefined ? 'media-type' : { variant, representation };
}

function invalidResponse(
  { status, headers }: Pick<ResponseInput, 'status' | 'headers'>,
  reason: InvalidResponse['reason'],
): InvalidResponse {
  return { kind: 'invalid-response', status, headers, reason };
}

function isJson(mediaType: string): boolean {
  return mediaType === 'application/json' || mediaType.endsWith('+json') === true;
}

function hasWebIdlBrand(value: unknown, prototype: object, key: 'size' | 'status'): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
  if (descriptor?.get === undefined) return false;
  try {
    // Native getters check internal state across realms without reading the body.
    descriptor.get.call(value);
    return true;
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

function matchesBodyType(mediaType: string, body: unknown): boolean {
  if (isJson(mediaType) === true) return body !== undefined;
  if (mediaType === 'application/octet-stream') return hasWebIdlBrand(body, Blob.prototype, 'size');
  if (mediaType === 'text/event-stream') return hasWebIdlBrand(body, Response.prototype, 'status');
  return typeof body === 'string';
}

function validateResponseBody(
  input: ResponseInput,
  { variant, representation: { mediaType, validate } }: SelectedResponse,
  diagnosticOperationId?: string,
  options?: ResponseDecodeOptions,
): HttpResponse | InvalidResponse {
  const { status, headers, body } = input;
  if (mediaType === undefined) {
    if (body !== undefined) return invalidResponse(input, 'unexpected-body');
    if (input.mediaType !== undefined) return invalidResponse(input, 'media-type');
  } else if (matchesBodyType(mediaType, body) === false) {
    return invalidResponse(input, 'schema');
  } else if (validate?.call(options, body) === false) {
    // Shared standalone validators overwrite errors on every call. Read only this failure
    // and never copy instance paths or params, which may contain response keys and values.
    if (diagnosticOperationId === undefined) return invalidResponse(input, 'schema');
    const error = validate.errors?.[0];
    if (error === undefined) return invalidResponse(input, 'schema');
    const { keyword, schemaPath } = error;
    return {
      ...invalidResponse(input, 'schema'),
      diagnostic: {
        operationId: diagnosticOperationId,
        keyword,
        ...(/^#(?:\/[A-Za-z0-9_.-]+)+$/u.test(schemaPath) === true ? { schemaPath } : {}),
      },
    };
  }
  return { kind: 'http', status, variant, headers, mediaType, body };
}

export function decodeResponse(
  operation: OperationDefinition,
  input: ResponseInput,
  options?: ResponseDecodeOptions,
): HttpResponse | InvalidResponse {
  const selection = selectResponse(operation, input.status, normalizedMediaType(input.mediaType));
  if (typeof selection === 'string') return invalidResponse(input, selection);
  return validateResponseBody(
    input,
    selection,
    options?.responseDiagnostics === true ? operation.id : undefined,
    options,
  );
}

function discardUnreadBody(response: Response): void {
  if (response.bodyUsed === false) {
    void response.body?.cancel().catch(() => undefined);
  }
}

async function containsBody(response: Response, signal: AbortSignal): Promise<boolean> {
  const reader = response.body?.getReader();
  if (reader === undefined) return false;
  const cancel = (): void => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done === true) return false;
      if (chunk.value.byteLength !== 0) return true;
    }
  } finally {
    cancel();
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

/** Read the decoded Fetch body with an adapter-owned byte limit and the call's signal. */
export async function readResponseBytes(
  { request, response }: ResponseContext,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (Number.isSafeInteger(maxBytes) === false || maxBytes < 0)
    throw new RangeError('Expected a nonnegative safe integer response limit');
  const { signal } = request;
  const reader = response.body?.getReader();
  const cancel = (): void => {
    // Transport cleanup must not mask cancellation, a read failure or the size error.
    void reader?.cancel().catch(() => undefined);
  };
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    if (reader !== undefined) {
      for (;;) {
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (chunk.done === true) break;
        if (chunk.value.byteLength === 0) continue;
        length += chunk.value.byteLength;
        if (length > maxBytes) throw new RangeError('Response exceeds the configured byte limit');
        chunks.push(new Uint8Array(chunk.value));
      }
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader?.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function execute(
  client: Client,
  operation: OperationDefinition,
  input: OperationInput,
  options?: CallOptions,
): Promise<HttpResponse | InvalidResponse> {
  const context = prepareRequest(client, operation, input, options);
  const response = await dispatch(client, context);
  const { status, headers } = response;
  const invalid = (reason: InvalidResponse['reason']): InvalidResponse => {
    discardUnreadBody(response);
    return invalidResponse(response, reason);
  };
  const selection = selectResponse(
    operation,
    status,
    normalizedMediaType(headers.get('content-type') ?? undefined),
  );
  if (typeof selection === 'string') return invalid(selection);
  const { mediaType } = selection.representation;
  if (mediaType === undefined) {
    if (permitsBody(operation.method, status) === false) {
      discardUnreadBody(response);
    } else if ((await containsBody(response, context.request.signal)) === true) {
      return invalid('unexpected-body');
    }
    return validateResponseBody({ status, headers, mediaType, body: undefined }, selection);
  }

  let body: unknown;
  const bytes =
    client.readResponseBody === undefined || mediaType === 'text/event-stream'
      ? undefined
      : await client.readResponseBody({ ...context, response });
  if (isJson(mediaType) === true) {
    const text = bytes === undefined ? await response.text() : new TextDecoder().decode(bytes);
    try {
      body = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) {
        return invalid('json');
      }
      throw error;
    }
  } else if (mediaType === 'application/octet-stream') {
    body =
      bytes === undefined
        ? await response.blob()
        : new Blob([bytes], { type: headers.get('content-type') ?? mediaType });
  } else if (mediaType === 'text/event-stream') {
    body = response;
  } else {
    body = bytes === undefined ? await response.text() : new TextDecoder().decode(bytes);
  }

  const result = validateResponseBody(
    { status, headers, mediaType, body },
    selection,
    client.responseDiagnostics === true ? operation.id : undefined,
  );
  if (result.kind === 'invalid-response') discardUnreadBody(response);
  return result;
}
