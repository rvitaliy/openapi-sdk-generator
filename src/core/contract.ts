import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { readStreamEvents } from './stream.ts';
import { projectSchema } from './schema-projection.ts';
import {
  checkFields,
  checkParameterShape,
  compareNames,
  componentReference,
  createSchemaProfile,
  fail,
  isRecord,
  isList,
  pointer,
} from './profile.ts';
import type { CheckSchema } from './profile.ts';
import type {
  OpenApiDocument,
  Operation,
  Parameter,
  ParameterLocation,
  RequestBody,
  Representation,
  Schema,
  SchemaComponents,
  SchemaObject,
  StatusResponse,
} from './model.ts';

const httpMethods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
export const parameterLocations: readonly ParameterLocation[] = ['path', 'query', 'header'];
const runtimeExports = new Set([
  'readResponseBytes',
  'CallOptions',
  'Client',
  'HttpResponse',
  'InvalidResponse',
  'OperationDefinition',
  'OperationInput',
  'ResponseDecodeOptions',
  'ResponseInput',
  'Schemas',
  'buildRequestTarget',
  'createClient',
  'decodeResponse',
  'execute',
  'executeRaw',
  'operation',
  'request',
  'validators',
  'arguments',
  'eval',
  'await',
  'yield',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
]);
export const applicationJson = 'application/json';
export const formUrlEncoded = 'application/x-www-form-urlencoded';
export const bodylessStatuses = ['204', '205', '304'];
const fieldName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u;
const ignoredHeaderParameters = new Set(['accept', 'authorization', 'content-type']);
const forbiddenHeaders = new Set([
  'accept-charset',
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'via',
  'x-http-method',
  'x-http-method-override',
  'x-method-override',
]);

function operationName(value: unknown): string | undefined {
  return isRecord(value) === true && typeof value.operationId === 'string'
    ? value.operationId
    : undefined;
}

export function operationTypeName(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

export function decoderName(id: string): string {
  return `decode${operationTypeName(id)}Response`;
}

function isParameterLocation(value: unknown): value is ParameterLocation {
  return parameterLocations.some((location) => location === value);
}

function resolveReference(
  document: OpenApiDocument,
  section: string,
  value: unknown,
  location: string,
  operationId: string,
): { value: unknown; location: string } {
  const visited = new Set<string>();
  while (isRecord(value) === true && value.$ref !== undefined) {
    checkFields(value, ['$ref', 'summary', 'description'], location, operationId);
    const reference = value.$ref;
    const target = componentReference(
      document,
      section,
      reference,
      pointer(location, '$ref'),
      operationId,
    );
    if (visited.has(target.location) === true) {
      fail(`Cyclic OpenAPI reference ${reference}`, pointer(location, '$ref'), operationId);
    }
    visited.add(target.location);
    ({ value, location } = target);
  }
  return { value, location };
}

function getParameters(
  document: OpenApiDocument,
  checkSchema: CheckSchema,
  schemas: SchemaComponents,
  path: string,
  pathItem: Record<string, unknown>,
  operation: Record<string, unknown>,
  pathPointer: string,
  location: string,
  operationId: string,
): Parameter[] {
  const parameters = new Map<string, Parameter>();
  for (const [list, parent] of [
    [pathItem.parameters, pathPointer],
    [operation.parameters, location],
  ] as const) {
    const listPointer = pointer(parent, 'parameters');
    if (list === undefined) continue;
    if (isList(list) === false) fail('Expected a parameter list', listPointer, operationId);
    const seen = new Set<string>();
    for (const [index, parameter] of list.entries()) {
      const { value, location: at } = resolveReference(
        document,
        'parameters',
        parameter,
        pointer(listPointer, index),
        operationId,
      );
      checkFields(
        value,
        [
          'name',
          'in',
          'description',
          'required',
          'deprecated',
          'style',
          'explode',
          'allowReserved',
          'allowEmptyValue',
          'schema',
          'content',
          'example',
          'examples',
        ],
        at,
        operationId,
      );
      if (typeof value.name !== 'string' || value.name.length === 0) {
        fail('Expected a parameter name', pointer(at, 'name'), operationId);
      }
      if (isParameterLocation(value.in) === false) {
        fail(`Unsupported parameter location ${String(value.in)}`, pointer(at, 'in'), operationId);
      }
      const query = value.in === 'query';
      const header = value.in === 'header';
      const headerName = value.name.toLowerCase();
      if (header === true && ignoredHeaderParameters.has(headerName) === true) continue;
      if (
        header === true &&
        (fieldName.test(value.name) === false ||
          /^(?:proxy-|sec-)/u.test(headerName) === true ||
          forbiddenHeaders.has(headerName) === true)
      )
        fail(`Unsupported request header ${value.name}`, pointer(at, 'name'), operationId);
      if (value.content !== undefined) {
        fail(
          'Unsupported parameter content, expected a schema',
          pointer(at, 'content'),
          operationId,
        );
      }
      if (
        value.in === 'path'
          ? value.required !== true
          : value.required !== undefined && typeof value.required !== 'boolean'
      ) {
        fail('Invalid parameter required flag', pointer(at, 'required'), operationId);
      }
      const defaults = {
        style: query === true ? 'form' : 'simple',
        explode: query,
        allowReserved: query === true ? false : undefined,
        allowEmptyValue: query === true ? false : undefined,
      };
      for (const [name, expected] of Object.entries(defaults)) {
        if (value[name] !== undefined && value[name] !== expected) {
          fail(`Unsupported parameter ${name} for ${value.name}`, pointer(at, name), operationId);
        }
      }
      const schemaLocation = pointer(at, 'schema');
      const schema = value.schema;
      checkSchema(schema, schemaLocation, operationId);
      checkParameterShape(document, schema, schemaLocation, operationId, checkSchema);
      const key = `${value.in}:${header === true ? headerName : value.name}`;
      if (seen.has(key) === true) {
        fail(
          `Duplicate ${value.in} parameter ${value.name}`,
          pointer(listPointer, index),
          operationId,
        );
      }
      seen.add(key);
      parameters.set(key, {
        name: value.name,
        in: value.in,
        required: value.required === true,
        schema: projectSchema(schema, 'request', schemas, {
          location: schemaLocation,
          operationId,
        }),
      });
    }
  }
  const supplied = new Set(
    [...parameters.values()].filter((item) => item.in === 'path').map((item) => item.name),
  );
  const names = new Set([...path.matchAll(/\{([^{}]+)\}/gu)].flatMap((match) => match[1] ?? []));
  if (
    supplied.size !== names.size ||
    [...names].some((name) => supplied.has(name) === false) === true
  )
    fail(`Path parameters do not match ${path}`, pointer(location, 'parameters'), operationId);
  return [...parameters.entries()]
    .sort(([left], [right]) => compareNames(left, right))
    .map(([, parameter]) => parameter);
}

function isSimpleSchema(schema: Schema): schema is SchemaObject {
  return (
    typeof schema === 'object' &&
    schema.allOf === undefined &&
    schema.oneOf === undefined &&
    schema.anyOf === undefined &&
    schema.not === undefined
  );
}

function getFormDefinition(
  document: OpenApiDocument,
  checkSchema: CheckSchema,
  schemas: SchemaComponents,
  schema: Schema,
  location: string,
  operationId: string,
) {
  const root = resolveReference(document, 'schemas', schema, location, operationId);
  checkSchema(root.value, root.location, operationId);
  const form =
    root.value === schema
      ? schema
      : projectSchema(root.value, 'request', schemas, { location: root.location, operationId });
  if (
    !isSimpleSchema(form) ||
    form.type !== 'object' ||
    form.additionalProperties !== false ||
    form.properties === undefined ||
    form.const !== undefined ||
    form.enum !== undefined
  )
    fail('Expected a closed form object with declared string fields', root.location, operationId);

  const required = new Set(form.required);
  const fields = [];
  for (const [name, field] of Object.entries(form.properties)) {
    if (field === false) continue; // Request projection removes read-only properties.
    if (!name.isWellFormed())
      fail('Invalid Unicode in form field name', pointer(root.location, 'properties'), operationId);
    const at = pointer(pointer(root.location, 'properties'), name);
    const target = resolveReference(document, 'schemas', field, at, operationId);
    checkSchema(target.value, target.location, operationId);
    const value = target.value;
    if (
      !isSimpleSchema(value) ||
      (value.type !== undefined && value.type !== 'string') ||
      (value.const !== undefined && typeof value.const !== 'string') ||
      (value.enum !== undefined && !value.enum.every((item) => typeof item === 'string')) ||
      (value.type === undefined && value.const === undefined && value.enum === undefined)
    )
      fail('Expected a string form field', at, operationId);
    if (
      (typeof value.const === 'string' && !value.const.isWellFormed()) ||
      value.enum?.some((item) => typeof item === 'string' && !item.isWellFormed())
    )
      fail('Invalid Unicode in form literal', at, operationId);
    fields.push({ name, required: required.has(name) });
    required.delete(name);
  }
  if (fields.length === 0 || required.size !== 0)
    fail(
      'Expected a non-empty form with every required property declared',
      root.location,
      operationId,
    );
  const { minProperties = 0, maxProperties = fields.length } = form;
  if (
    minProperties > maxProperties ||
    minProperties > fields.length ||
    maxProperties < (form.required?.length ?? 0)
  )
    fail('Invalid form field counts', root.location, operationId);
  return { fields, minProperties, maxProperties };
}

function getRequestBody(
  document: OpenApiDocument,
  checkSchema: CheckSchema,
  schemas: SchemaComponents,
  value: unknown,
  location: string,
  operationId: string,
  method: string,
): RequestBody | undefined {
  if (value === undefined) return undefined;
  if (method === 'get' || method === 'head') {
    fail(`Fetch does not permit a request body for ${method.toUpperCase()}`, location, operationId);
  }
  const { value: body, location: at } = resolveReference(
    document,
    'requestBodies',
    value,
    location,
    operationId,
  );
  checkFields(body, ['content', 'description', 'required'], at, operationId);
  if (body.required !== undefined && typeof body.required !== 'boolean') {
    fail('Invalid request body required flag', pointer(at, 'required'), operationId);
  }
  const contentLocation = pointer(at, 'content');
  if (isRecord(body.content) === false)
    fail('Expected request content', contentLocation, operationId);
  const mediaTypes = Object.keys(body.content);
  const [mediaType] = mediaTypes;
  const form = mediaType?.toLowerCase() === formUrlEncoded;
  if (
    mediaTypes.length !== 1 ||
    mediaType === undefined ||
    (!form && mediaType.toLowerCase() !== applicationJson)
  ) {
    fail(
      `Unsupported request media type, expected ${applicationJson} or ${formUrlEncoded}`,
      contentLocation,
      operationId,
    );
  }
  if (form && (method !== 'post' || body.required !== true))
    fail('Only required POST bodies support form encoding', contentLocation, operationId);
  const representation = body.content[mediaType];
  const mediaLocation = pointer(contentLocation, mediaType);
  checkFields(representation, ['schema', 'example', 'examples'], mediaLocation, operationId);
  const schemaLocation = pointer(mediaLocation, 'schema');
  const schema = representation.schema;
  checkSchema(schema, schemaLocation, operationId);
  const projected = projectSchema(schema, 'request', schemas, {
    location: schemaLocation,
    operationId,
  });
  if (!form) return { required: body.required === true, schema: projected };
  const definition = getFormDefinition(
    document,
    checkSchema,
    schemas,
    projected,
    schemaLocation,
    operationId,
  );
  return { required: true, schema: projected, form: definition };
}

function getResponses(
  document: OpenApiDocument,
  checkSchema: CheckSchema,
  schemas: SchemaComponents,
  value: unknown,
  location: string,
  operationId: string,
  method: string,
): StatusResponse[] {
  if (isRecord(value) === false) fail('Missing response contract', location, operationId);
  const statuses = Object.keys(value)
    .filter((key) => key.startsWith('x-') === false)
    .sort(compareNames);
  if (statuses.length === 0) fail('Missing response contract', location, operationId);

  return statuses.map((status) => {
    const statusLocation = pointer(location, status);
    if (/^(?:[1-5](?:[0-9]{2}|XX)|default)$/u.test(status) === false)
      fail(`Invalid HTTP response status ${status}`, statusLocation, operationId);
    const { value: resolved, location: responsePointer } = resolveReference(
      document,
      'responses',
      value[status],
      statusLocation,
      operationId,
    );
    checkFields(
      resolved,
      ['description', 'headers', 'content', 'links'],
      responsePointer,
      operationId,
    );
    const contentLocation = pointer(responsePointer, 'content');
    if (resolved.content !== undefined && isRecord(resolved.content) === false) {
      fail('Expected response content', contentLocation, operationId);
    }
    const content = isRecord(resolved.content) === true ? resolved.content : {};
    const mediaTypes = Object.keys(content).sort(compareNames);
    if (
      mediaTypes.length !== 0 &&
      (method === 'head' ||
        status.startsWith('1') === true ||
        bodylessStatuses.includes(status) === true)
    )
      fail(
        `Response cannot have content for ${method.toUpperCase()} status ${status}`,
        contentLocation,
        operationId,
      );
    const normalizedTypes = new Set<string>();
    const representations = mediaTypes.map((mediaType): Representation => {
      const mediaLocation = pointer(contentLocation, mediaType);
      const [type, subtype, extra] = mediaType.split('/');
      if (
        type === undefined ||
        subtype === undefined ||
        extra !== undefined ||
        fieldName.test(type) === false ||
        fieldName.test(subtype) === false ||
        mediaType.includes('*') === true
      ) {
        fail(`Unsupported response media type ${mediaType}`, mediaLocation, operationId);
      }
      const normalized = mediaType.toLowerCase();
      if (normalizedTypes.has(normalized) === true) {
        fail(`Ambiguous response media type ${mediaType}`, mediaLocation, operationId);
      }
      normalizedTypes.add(normalized);
      const representation = content[mediaType];
      const stream = normalized === 'text/event-stream';
      const supportsItems = stream === true && document.openapi?.startsWith('3.2.') === true;
      checkFields(
        representation,
        ['schema', 'example', 'examples', ...(supportsItems === true ? ['itemSchema'] : [])],
        mediaLocation,
        operationId,
      );
      const schema = representation.schema;
      const schemaLocation = pointer(mediaLocation, 'schema');
      const isJson = normalized === applicationJson || normalized.endsWith('+json') === true;
      const binary = normalized === 'application/octet-stream';
      const raw = binary === true || stream === true;
      const rawSchema =
        schema === undefined ||
        (isRecord(schema) === true &&
          schema.type === 'string' &&
          (binary === true ? schema.format === 'binary' : schema.format === undefined) &&
          Object.keys(schema).every(
            (key) => ['type', 'format', 'title', 'description'].includes(key) === true,
          ) === true);
      if (
        (isJson === false && raw === false && normalized.startsWith('text/') === false) ||
        (raw === true && rawSchema === false)
      )
        fail(`Unsupported response representation ${mediaType}`, mediaLocation, operationId);
      let projected: Schema | undefined;
      if (representation.itemSchema !== undefined && (schema !== undefined || status !== '200')) {
        fail('Expected SSE itemSchema alone on status 200', mediaLocation, operationId);
      }
      if (schema !== undefined && raw === false) {
        checkSchema(schema, schemaLocation, operationId);
        projected = projectSchema(schema, 'response', schemas, {
          location: schemaLocation,
          operationId,
        });
      }
      return {
        mediaType: normalized,
        ...(representation.itemSchema === undefined
          ? {}
          : {
              events: readStreamEvents(
                document,
                representation.itemSchema,
                pointer(mediaLocation, 'itemSchema'),
                operationId,
              ),
            }),
        ...(projected === undefined
          ? {}
          : { validation: { pointer: schemaLocation, schema: projected } }),
        kind: binary ? 'binary' : stream ? 'stream' : isJson ? 'json' : 'text',
      };
    });
    return {
      status,
      representations: representations.length === 0 ? [{ kind: 'empty' }] : representations,
    };
  });
}

function collectOperations(
  document: OpenApiDocument,
  checkSchema: CheckSchema,
  schemas: SchemaComponents,
  selected?: ReadonlySet<string>,
): Operation[] {
  const names = new Set(['index', ...[...runtimeExports].map((name) => name.toLowerCase())]);
  const operations: Operation[] = [];
  for (const path of Object.keys(document.paths).sort(compareNames)) {
    if (path.startsWith('x-') === true) continue;
    const pathItem = document.paths[path];
    const pathPointer = pointer('#/paths', path);
    const include = (id: string | undefined) =>
      selected === undefined || (id !== undefined && selected.has(id));
    const firstOperation =
      isRecord(pathItem) === true
        ? [...httpMethods, 'connect', 'track']
            .map((method) => operationName(pathItem[method]))
            .find((candidate) => candidate !== undefined && include(candidate))
        : undefined;
    if (selected !== undefined && firstOperation === undefined) continue;
    if (
      path.startsWith('/') === false ||
      path.startsWith('//') === true ||
      /[?#\\\s]/u.test(path) === true ||
      /[{}]/u.test(path.replace(/\{[^/{}]+\}/gu, '')) === true ||
      /(?:^|\/)(?:\.|%2e){1,2}(?=\/|$)/iu.test(path) === true ||
      /%(?![\da-f]{2})/iu.test(path) === true
    )
      fail(`Unsupported path item ${path}`, pathPointer, firstOperation);
    if (isRecord(pathItem) === false) fail('Expected a path item', pathPointer);
    for (const method of ['connect', 'trace', 'track']) {
      if (Object.hasOwn(pathItem, method) === true && include(operationName(pathItem[method]))) {
        fail(
          `Fetch does not permit method ${method.toUpperCase()}`,
          pointer(pathPointer, method),
          operationName(pathItem[method]),
        );
      }
    }
    checkFields(
      pathItem,
      ['summary', 'description', 'servers', 'parameters', ...httpMethods, 'connect', 'track'],
      pathPointer,
      firstOperation,
    );
    for (const method of httpMethods) {
      const operation = pathItem[method];
      const operationId = operationName(operation);
      if (operation === undefined || !include(operationId)) continue;
      const location = pointer(pathPointer, method);
      const id = operationId;
      checkFields(
        operation,
        [
          'operationId',
          'tags',
          'summary',
          'description',
          'externalDocs',
          'parameters',
          'requestBody',
          'responses',
          'security',
          'deprecated',
          'servers',
        ],
        location,
        operationId,
      );
      if (
        typeof id !== 'string' ||
        /^[a-z][A-Za-z0-9_$]*$/u.test(id) === false ||
        /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/iu.test(id) === true ||
        id.length > 200 ||
        [id, `${id}Raw`, `${id}Url`, decoderName(id)].some(
          (name) => names.has(name.toLowerCase()) === true,
        ) === true
      )
        fail(
          `Invalid or duplicate operationId ${String(operation.operationId)}`,
          pointer(location, 'operationId'),
          operationId,
        );
      names.add(id.toLowerCase());
      names.add(`${id.toLowerCase()}raw`);
      names.add(`${id.toLowerCase()}url`);
      names.add(decoderName(id).toLowerCase());
      const requestBody = getRequestBody(
        document,
        checkSchema,
        schemas,
        operation.requestBody,
        pointer(location, 'requestBody'),
        id,
        method,
      );
      operations.push({
        id,
        path,
        method: method.toUpperCase(),
        parameters: getParameters(
          document,
          checkSchema,
          schemas,
          path,
          pathItem,
          operation,
          pathPointer,
          location,
          id,
        ),
        ...(requestBody === undefined ? {} : { requestBody }),
        responses: getResponses(
          document,
          checkSchema,
          schemas,
          operation.responses,
          pointer(location, 'responses'),
          id,
          method,
        ),
      });
    }
  }
  return operations;
}

function readSchemas(
  document: OpenApiDocument,
  check: CheckSchema,
  components: Record<string, Schema>,
): void {
  const schemas = document.components?.schemas;
  if (schemas === undefined) return;
  if (isRecord(schemas) === false) fail('Expected component schemas', '#/components/schemas');
  for (const [name, schema] of Object.entries(schemas)) {
    const location = pointer('#/components/schemas', name);
    if (/^[A-Za-z0-9._-]+$/u.test(name) === false) fail('Invalid component schema name', location);
    check(schema, location);
    components[name] = schema;
  }
}

// Object order is immaterial in a JSON document. Normalize it before type and validator emission.
function orderedDocument(
  value: unknown,
  visiting = new Set<object>(),
  completed = new Map<object, unknown>(),
): unknown {
  if (isList(value) === false && isRecord(value) === false) return value;
  if (visiting.has(value) === true)
    throw new Error('An OpenAPI document cannot contain cyclic YAML aliases');
  if (completed.has(value) === true) return completed.get(value);
  visiting.add(value);
  const ordered =
    isList(value) === true
      ? value.map((item) => orderedDocument(item, visiting, completed))
      : Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, orderedDocument(value[key], visiting, completed)]),
        );
  visiting.delete(value);
  completed.set(value, ordered);
  return ordered;
}

export async function readContract(input: string, selected?: ReadonlySet<string>) {
  const parsed = orderedDocument(parse(await readFile(input, 'utf8')) as unknown);
  if (
    isRecord(parsed) === false ||
    typeof parsed.openapi !== 'string' ||
    /^3\.[12]\.[0-9]+$/u.test(parsed.openapi) === false ||
    parsed.paths === undefined
  )
    throw new Error('Expected an OpenAPI 3.1 or 3.2 document with paths');
  if (
    parsed.jsonSchemaDialect !== undefined &&
    [
      'https://json-schema.org/draft/2020-12/schema',
      'https://spec.openapis.org/oas/3.1/dialect/base',
      'https://spec.openapis.org/oas/3.2/dialect/2026-02-26',
    ].some((dialect) => dialect === parsed.jsonSchemaDialect) === false
  )
    throw new Error(`Unsupported JSON Schema dialect: ${String(parsed.jsonSchemaDialect)}`);
  if (isRecord(parsed.paths) === false) fail('Expected OpenAPI paths', '#/paths');
  const components = parsed.components;
  if (components !== undefined && isRecord(components) === false)
    fail('Expected OpenAPI components', '#/components');
  const document: OpenApiDocument = {
    ...parsed,
    paths: parsed.paths,
    ...(components === undefined ? {} : { components }),
  };
  const schemas: Record<string, Schema> = Object.create(null);
  const checkSchema = createSchemaProfile(document, schemas);
  const operations = collectOperations(document, checkSchema, schemas, selected);
  // The profile checker has already collected every reachable component.
  if (selected === undefined) readSchemas(document, checkSchema, schemas);
  return { document, operations, schemas };
}
