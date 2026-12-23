import { Ajv2020 } from 'ajv/dist/2020.js';
import type { OpenApiDocument, Schema } from './model.ts';

export type CheckSchema = (
  schema: unknown,
  location: string,
  operationId?: string,
) => asserts schema is Schema;

const schemaValidator = new Ajv2020({ allErrors: false, validateFormats: false });
const schemaMaps = ['properties'];
const schemaArrays = ['allOf', 'anyOf', 'oneOf', 'prefixItems'];
const singleSchemas = ['additionalProperties', 'items', 'not'];
const schemaKeywords = new Set<string>([
  ...schemaMaps,
  ...schemaArrays,
  ...singleSchemas,
  '$ref',
  'const',
  'default',
  'deprecated',
  'description',
  'enum',
  'examples',
  'exclusiveMaximum',
  'exclusiveMinimum',
  'format',
  'maximum',
  'maxItems',
  'maxLength',
  'maxProperties',
  'minimum',
  'minItems',
  'minLength',
  'minProperties',
  'multipleOf',
  'pattern',
  'readOnly',
  'required',
  'title',
  'type',
  'uniqueItems',
  'writeOnly',
]);
const formats = new Set(['date', 'date-time', 'email', 'uri', 'uuid']);
type ShapeKind =
  | 'scalar'
  | 'flat-array'
  | 'flat-object'
  | 'nested-array'
  | 'nested-object'
  | 'null';
const scalarKinds = new Set<ShapeKind>(['scalar']);
const serializableKinds = new Set<ShapeKind>(['scalar', 'flat-array', 'flat-object']);
const allKinds = new Set<ShapeKind>([
  ...serializableKinds,
  'nested-array',
  'nested-object',
  'null',
]);

export const compareNames = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Array.isArray(value) === false;
}

export function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function pointer(parent: string, key: string | number): string {
  return `${parent}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`;
}

export function fail(
  message: string,
  location: string,
  operationId?: string,
  options?: ErrorOptions,
): never {
  const operation = operationId === undefined ? '' : ` (operationId: ${operationId})`;
  throw new Error(`${message} at ${location}${operation}`, options);
}

export function checkFields(
  value: unknown,
  supported: readonly string[],
  location: string,
  operationId?: string,
): asserts value is Record<string, unknown> {
  if (isRecord(value) === false) fail('Expected an object', location, operationId);
  for (const key of Object.keys(value)) {
    if (supported.includes(key) === false && key.startsWith('x-') === false) {
      fail(`Unsupported OpenAPI field ${key}`, pointer(location, key), operationId);
    }
  }
}

export function componentReference(
  document: Pick<OpenApiDocument, 'components'>,
  section: string,
  reference: unknown,
  location: string,
  operationId?: string,
): { value: unknown; location: string } {
  if (typeof reference !== 'string' || reference.startsWith('#/') === false) {
    fail(`Unsupported reference ${String(reference)}`, location, operationId);
  }
  let decoded;
  try {
    decoded = decodeURIComponent(reference);
  } catch (error) {
    fail(`Invalid reference ${reference}`, location, operationId, { cause: error });
  }
  const [, components, group, name, extra] = decoded.split('/');
  if (
    components !== 'components' ||
    group !== section ||
    typeof name !== 'string' ||
    /^[A-Za-z0-9._-]+$/u.test(name) === false ||
    extra !== undefined
  ) {
    fail(
      `Unsupported reference ${reference}, expected a local ${section} component`,
      location,
      operationId,
    );
  }
  const definitions = document.components?.[section];
  if (isRecord(definitions) === false || Object.hasOwn(definitions, name) === false) {
    fail(`Unresolved reference ${reference}`, location, operationId);
  }
  return { value: definitions[name], location: decoded };
}

export function createSchemaProfile(
  document: OpenApiDocument,
  components: Record<string, Schema>,
): CheckSchema {
  const checked = new WeakSet<object>();
  const resolving = new WeakSet<object>();

  function walk(
    schema: unknown,
    location: string,
    operationId: string | undefined,
    ancestors: WeakSet<object>,
  ): void {
    if (typeof schema === 'boolean') return;
    if (isRecord(schema) === false) fail('Expected a JSON Schema', location, operationId);
    if (ancestors.has(schema) === true) fail('Cyclic YAML schema alias', location, operationId);
    ancestors.add(schema);
    for (const [key, value] of Object.entries(schema)) {
      const field = pointer(location, key);
      if (schemaKeywords.has(key) === false) {
        fail(`Unsupported JSON Schema keyword ${key}`, field, operationId);
      }
      if (key === '$ref') {
        const target = componentReference(document, 'schemas', value, field, operationId);
        const referenced = target.value;
        check(referenced, target.location, operationId);
        components[target.location.slice('#/components/schemas/'.length)] = referenced;
      }
      if (key === 'format' && (typeof value !== 'string' || formats.has(value) === false)) {
        fail(`Unsupported JSON Schema format ${String(value)}`, field, operationId);
      }
      if (key === 'pattern' && typeof value === 'string') {
        try {
          new RegExp(value, 'u');
        } catch (error) {
          fail('Invalid JSON Schema pattern', field, operationId, { cause: error });
        }
      }
      if (schemaMaps.includes(key) === true && isRecord(value) === true) {
        for (const [name, child] of Object.entries(value)) {
          walk(child, pointer(field, name), operationId, ancestors);
        }
      }
      if (schemaArrays.includes(key) === true && isList(value) === true) {
        value.forEach((child, index) => walk(child, pointer(field, index), operationId, ancestors));
      }
      if (singleSchemas.includes(key) === true) walk(value, field, operationId, ancestors);
    }
    ancestors.delete(schema);
  }

  function check(
    schema: unknown,
    location: string,
    operationId?: string,
  ): asserts schema is Schema {
    if (typeof schema === 'boolean') return;
    if (isRecord(schema) === false) fail('Expected a JSON Schema', location, operationId);
    if (checked.has(schema) === true || resolving.has(schema) === true) return;
    resolving.add(schema);
    walk(schema, location, operationId, new WeakSet());
    if (schemaValidator.validateSchema(schema) === false) {
      const invalid = schemaValidator.errors?.[0];
      fail(
        `Invalid JSON Schema: ${invalid?.message}`,
        `${location}${invalid?.instancePath ?? ''}`,
        operationId,
      );
    }
    resolving.delete(schema);
    checked.add(schema);
  }

  return check;
}

function literalKind(value: unknown): ShapeKind {
  if (value === null) return 'null';
  if (isList(value) === true) {
    return value.every((item) => literalKind(item) === 'scalar') === true
      ? 'flat-array'
      : 'nested-array';
  }
  if (isRecord(value) === true) {
    return Object.values(value).every((item) => literalKind(item) === 'scalar') === true
      ? 'flat-object'
      : 'nested-object';
  }
  return 'scalar';
}

function matchingKinds(
  document: OpenApiDocument,
  schema: Schema | undefined,
  location: string,
  operationId: string | undefined,
  active: WeakSet<object>,
  check: CheckSchema,
): Set<ShapeKind> {
  if (schema === false) return new Set();
  if (schema === true || schema === undefined || active.has(schema) === true) return allKinds;
  active.add(schema);
  const kindsOf = (child: Schema | undefined) =>
    matchingKinds(document, child, location, operationId, active, check);
  const types =
    typeof schema.type === 'string' || schema.type === undefined ? [schema.type] : schema.type;
  let matching = new Set<ShapeKind>();
  for (const type of types) {
    if (type === undefined || type === 'array') {
      matching.add('flat-array');
      const prefix = (schema.prefixItems ?? []).slice(0, schema.maxItems);
      const items =
        (schema.maxItems ?? Number.POSITIVE_INFINITY) <= prefix.length
          ? prefix
          : [...prefix, schema.items];
      if (items.every((item) => kindsOf(item).isSubsetOf(scalarKinds) === true) === false)
        matching.add('nested-array');
    }
    if (type === undefined || type === 'object') {
      matching.add('flat-object');
      if (
        schema.maxProperties !== 0 &&
        [schema.additionalProperties, ...Object.values(schema.properties ?? {})].every(
          (item) => kindsOf(item).isSubsetOf(scalarKinds) === true,
        ) === false
      )
        matching.add('nested-object');
    }
    if (type === undefined || type === 'null') matching.add('null');
    if (type === undefined || ['string', 'integer', 'number', 'boolean'].includes(type) === true) {
      matching.add('scalar');
    }
  }
  if (Object.hasOwn(schema, 'const') === true) {
    matching = matching.intersection(new Set([literalKind(schema.const)]));
  }
  if (schema.enum !== undefined)
    matching = matching.intersection(new Set(schema.enum.map(literalKind)));
  if (schema.$ref !== undefined) {
    const target = componentReference(document, 'schemas', schema.$ref, location, operationId);
    const value = target.value;
    check(value, target.location, operationId);
    matching = matching.intersection(kindsOf(value));
  }
  for (const alternatives of [schema.anyOf, schema.oneOf]) {
    if (alternatives === undefined) continue;
    let branches = new Set<ShapeKind>();
    for (const choice of alternatives) branches = branches.union(kindsOf(choice));
    matching = matching.intersection(branches);
  }
  for (const constraint of schema.allOf ?? [])
    matching = matching.intersection(kindsOf(constraint));
  active.delete(schema);
  return matching;
}

export function checkParameterShape(
  document: OpenApiDocument,
  schema: Schema,
  location: string,
  operationId: string,
  check: CheckSchema,
): void {
  const matching = matchingKinds(document, schema, location, operationId, new WeakSet(), check);
  if (matching.isSubsetOf(serializableKinds) === false) {
    fail(
      'Unsupported parameter schema shape, expected scalars, arrays of scalars, or flat objects',
      location,
      operationId,
    );
  }
}
