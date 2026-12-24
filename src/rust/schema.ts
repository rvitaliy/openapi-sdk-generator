import { isDeepStrictEqual } from 'node:util';
import { applicationJson, formUrlEncoded } from '../core/contract.ts';
import type {
  Operation,
  Schema,
  SchemaComponents,
  SchemaObject,
  SchemaType,
} from '../core/model.ts';
import { componentReference, fail, pointer } from '../core/profile.ts';
import { projectSchema } from '../core/schema-projection.ts';
import { literals, patternedStrings, UnsupportedRustModel } from './literals.ts';

const lower = ['minimum', 'exclusiveMinimum', 'minItems', 'minLength', 'minProperties'] as const;
const upper = ['maximum', 'exclusiveMaximum', 'maxItems', 'maxLength', 'maxProperties'] as const;
const merged = new Set([
  ...lower,
  ...upper,
  'uniqueItems',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'const',
  'enum',
  'title',
  'description',
  'default',
  'examples',
  'deprecated',
  'readOnly',
  'writeOnly',
]);

function types(type: SchemaObject['type']): readonly SchemaType[] {
  return typeof type === 'string' ? [type] : (type ?? []);
}

function unsupported(message: string, at: string, id: string): never {
  fail(message, at, id, { cause: new UnsupportedRustModel(message) });
}

function isNull(schema: SchemaObject) {
  return schema.type === 'null' || schema.const === null;
}

function property(value: SchemaObject, key: string): Schema | undefined {
  return value.properties !== undefined && Object.hasOwn(value.properties, key)
    ? value.properties[key]
    : value.additionalProperties;
}

function disjoint(left: SchemaObject, right: SchemaObject): boolean {
  const a = literals(left);
  const b = literals(right);
  if (a !== undefined && b !== undefined) return a.every((value) => b.includes(value) === false);
  if (isNull(left) || isNull(right)) {
    const [nil, other] = isNull(left) ? [left, right] : [right, left];
    const choices = other.oneOf ?? other.anyOf;
    if (choices) return choices.every((part) => typeof part === 'object' && disjoint(nil, part));
    return other.type !== undefined
      ? types(other.type).includes('null') === false
      : literals(other)?.includes(null) === false;
  }
  // Only test finite alternatives. Never try to infer the intersection of two patterns.
  const values = a ?? b;
  const other = a === undefined ? left : right;
  if (values && other.type === 'string' && other.pattern !== undefined) {
    const pattern = new RegExp(other.pattern, 'u');
    return values.every((value) => typeof value === 'string' && !pattern.test(value));
  }
  if (left.type !== 'object' || right.type !== 'object') return false;
  // A required property must be accepted by both branches, even if optional on one side.
  for (const key of [...(left.required ?? []), ...(right.required ?? [])]) {
    const x = property(left, key);
    const y = property(right, key);
    if (x === false || y === false) return true;
    const first = literals(x);
    const second = literals(y);
    if (first !== undefined && second !== undefined && first.every((v) => !second.includes(v)))
      return true;
  }
  return false;
}

function acceptsLiteral(schema: SchemaObject, value: unknown): boolean {
  const allowed = types(schema.type);
  const kind = value === null ? 'null' : typeof value;
  if (
    allowed.length > 0 &&
    !allowed.some((type) => type === kind || (type === 'integer' && Number.isInteger(value)))
  )
    return false;
  if (typeof value !== 'number') return true;
  return (
    value >= (schema.minimum ?? -Infinity) &&
    value <= (schema.maximum ?? Infinity) &&
    value > (schema.exclusiveMinimum ?? -Infinity) &&
    value < (schema.exclusiveMaximum ?? Infinity)
  );
}

function mergeKeywords(
  schemas: readonly SchemaObject[],
  at: string,
  id: string,
): SchemaObject | false {
  const result: SchemaObject = {};
  let allowed: readonly SchemaType[] | undefined;
  let values: readonly unknown[] | undefined;
  for (const schema of schemas) {
    for (const [name, value] of Object.entries(schema)) {
      if (
        !merged.has(name) &&
        Object.hasOwn(result, name) &&
        !isDeepStrictEqual(result[name as keyof SchemaObject], value)
      )
        unsupported(`Unsupported Rust allOf intersection of ${name}`, pointer(at, name), id);
    }
    if (schema.type !== undefined) {
      const current = types(schema.type);
      if (allowed === undefined) allowed = current;
      else {
        const common = allowed.filter((type) => current.includes(type));
        if (
          (allowed.includes('integer') && current.includes('number')) ||
          (allowed.includes('number') && current.includes('integer'))
        )
          common.push('integer');
        allowed = [...new Set(common)];
        if (allowed.length === 0) return false;
      }
    }
    for (const set of [schema.enum, schema.const === undefined ? undefined : [schema.const]]) {
      if (set === undefined) continue;
      if (set.some((value) => value !== null && typeof value === 'object'))
        unsupported('Unsupported Rust object or array in const or enum', at, id);
      values = values === undefined ? set : values.filter((v) => set.includes(v));
    }
    Object.assign(result, schema);
  }
  if (allowed !== undefined)
    result.type = allowed.length === 1 && allowed[0] !== undefined ? allowed[0] : allowed;
  for (const key of lower) {
    if (result[key] !== undefined)
      result[key] = Math.max(...schemas.map((part) => part[key] ?? -Infinity));
  }
  for (const key of upper) {
    if (result[key] !== undefined)
      result[key] = Math.min(...schemas.map((part) => part[key] ?? Infinity));
  }
  if (result.uniqueItems !== undefined)
    result.uniqueItems = schemas.some((part) => part.uniqueItems === true);
  if (values !== undefined) {
    values = values.filter((value) => acceptsLiteral(result, value));
    if (values.length === 0) return false;
    if (result.const !== undefined) delete result.enum;
    else result.enum = values;
  }
  if (result.type === 'integer' || result.type === 'number') {
    const min = result.minimum ?? -Infinity;
    const max = result.maximum ?? Infinity;
    const above = result.exclusiveMinimum ?? -Infinity;
    const below = result.exclusiveMaximum ?? Infinity;
    if (min > max || above >= max || below <= min || above >= below) return false;
  }
  if (
    (result.type === 'array' && (result.minItems ?? 0) > (result.maxItems ?? Infinity)) ||
    (result.type === 'object' &&
      (result.minProperties ?? 0) > (result.maxProperties ?? Infinity)) ||
    (result.type === 'string' && (result.minLength ?? 0) > (result.maxLength ?? Infinity))
  )
    return false;
  return result;
}

// Intersect constraints on the same JSON instance. A false result can eliminate a
// union branch or forbid an optional property, but cannot satisfy a required field.
function intersect(parts: readonly Schema[], at: string, id: string): Schema {
  if (parts.includes(false)) return false;
  const schemas = parts.filter((part) => typeof part === 'object');
  if (schemas.length === 0) return true;
  for (const schema of schemas) {
    const keyword = schema.oneOf === undefined ? 'anyOf' : 'oneOf';
    const choices = schema[keyword];
    if (choices === undefined) continue;
    const outer = { ...schema };
    delete outer[keyword];
    const rest = schemas.map((part) => (part === schema ? outer : part));
    const location = pointer(at, keyword);
    const branches: SchemaObject[] = [];
    for (const [index, choice] of choices.entries()) {
      const branchAt = pointer(location, index);
      const branch = intersect([choice, ...rest], branchAt, id);
      if (branch === false) continue;
      if (branch === true)
        unsupported(`Ambiguous or unsupported Rust ${keyword} alternative`, branchAt, id);
      branches.push(branch);
    }
    if (branches.length === 0) return false;
    if (branches.length === 1 && choices.length > 1 && branches[0] !== undefined)
      return branches[0];
    // Keep an explicit string constraint on the union as well as its branches.
    // The released reqwest API uses it to expose string slices and vectors.
    if (schemas.some((part) => part.type === 'string'))
      return { type: 'string', [keyword]: branches };
    // Keep the nullable wrapper separate so Serde can represent absence,
    // explicit null and the inner alternatives.
    const nil = branches.find(isNull);
    if (nil && branches.length > 2) {
      const variants = branches.filter((branch) => branch !== nil);
      if (variants.every((branch) => branch.type === 'object') || patternedStrings(variants))
        return { [keyword]: [{ [keyword]: variants }, nil] };
    }
    return { [keyword]: branches };
  }

  const result = mergeKeywords(schemas, at, id);
  if (result === false) return false;
  if (result.required !== undefined)
    result.required = [...new Set(schemas.flatMap((part) => part.required ?? []))];
  for (const key of ['items', 'additionalProperties'] as const) {
    if (result[key] === undefined) continue;
    if (
      key === 'items' &&
      result.prefixItems !== undefined &&
      schemas.some((part) => part.items !== undefined && part.prefixItems === undefined)
    )
      unsupported('Unsupported Rust allOf intersection with prefixItems', pointer(at, key), id);
    if (schemas.length > 1)
      result[key] = intersect(
        schemas.map((part) => part[key] ?? true),
        pointer(at, key),
        id,
      );
  }
  // Each conjunct's additionalProperties applies only to keys it did not declare.
  if (result.properties !== undefined) {
    const names = new Set(schemas.flatMap((part) => Object.keys(part.properties ?? {})));
    const fields = new Map<string, Schema>();
    for (const key of names) {
      const child =
        schemas.length === 1
          ? result.properties[key]
          : intersect(
              schemas.map((part) => property(part, key) ?? true),
              pointer(pointer(at, 'properties'), key),
              id,
            );
      if (child !== undefined && (child !== false || result.additionalProperties !== false))
        fields.set(key, child);
    }
    result.properties = Object.fromEntries(fields);
  }
  if (
    result.type === 'object' &&
    (result.required?.some((key) => property(result, key) === false) === true ||
      (result.required?.length ?? 0) > (result.maxProperties ?? Infinity) ||
      (result.additionalProperties === false &&
        (result.minProperties ?? 0) > Object.keys(result.properties ?? {}).length))
  )
    return false;
  return result;
}

function normalizer(schemas: SchemaComponents, id: string, direction: 'request' | 'response') {
  const active = new Set<string>();
  const cache = new Map<string, Schema>();
  const checked = new WeakSet<SchemaObject>();

  // An allOf sibling may supply the type or required discriminator, including
  // across a reference. Prove disjointness only on the final intersections.
  function checkAlternatives(schema: Schema | undefined, at: string): void {
    if (typeof schema !== 'object' || checked.has(schema)) return;
    for (const key of ['oneOf', 'anyOf', 'prefixItems'] as const) {
      const branches = schema[key];
      if (!branches) continue;
      const previous: SchemaObject[] = [];
      for (const [index, branch] of branches.entries()) {
        const branchAt = pointer(pointer(at, key), index);
        checkAlternatives(branch, branchAt);
        if (key === 'prefixItems' || typeof branch !== 'object') continue;
        if (previous.some((other) => !disjoint(branch, other)))
          unsupported(`Ambiguous or unsupported Rust ${key} alternative`, branchAt, id);
        previous.push(branch);
      }
    }
    for (const [name, child] of Object.entries(schema.properties ?? {}))
      checkAlternatives(child, pointer(pointer(at, 'properties'), name));
    for (const key of ['additionalProperties', 'items'] as const) {
      if (schema[key] !== undefined) checkAlternatives(schema[key], pointer(at, key));
    }
    checked.add(schema);
  }

  function resolve(reference: string, at: string): Schema {
    const { location } = componentReference(
      { components: { schemas } },
      'schemas',
      reference,
      at,
      id,
    );
    if (active.has(location)) fail(`Recursive Rust reference ${reference}`, at, id);
    const cached = cache.get(location);
    if (cached !== undefined) return cached;
    const target = schemas[location.slice('#/components/schemas/'.length)];
    if (target === undefined) fail(`Unresolved reference ${reference}`, at, id);
    active.add(location);
    try {
      const projected = projectSchema(target, direction, schemas, { location, operationId: id });
      const result = visit(projected, location);
      cache.set(location, result);
      return result;
    } finally {
      active.delete(location);
    }
  }

  function visit(value: Schema, at: string): Schema {
    if (typeof value === 'boolean') return value;
    const { $ref, allOf, ...schema } = value;
    if ($ref !== undefined && allOf === undefined && !Object.keys(schema).length)
      return resolve($ref, pointer(at, '$ref'));
    if (schema.not !== undefined)
      unsupported('Unsupported Rust keyword not', pointer(at, 'not'), id);
    if (schema.properties !== undefined)
      schema.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([name, child]) => [
          name,
          visit(child, pointer(pointer(at, 'properties'), name)),
        ]),
      );
    for (const key of ['additionalProperties', 'items'] as const) {
      const child = schema[key];
      if (child !== undefined) schema[key] = visit(child, pointer(at, key));
    }
    for (const key of ['oneOf', 'anyOf', 'prefixItems'] as const) {
      if (schema[key] !== undefined)
        schema[key] = schema[key].map((child, index) =>
          visit(child, pointer(pointer(at, key), index)),
        );
    }
    const parts: Schema[] = [schema];
    if ($ref !== undefined) parts.push(resolve($ref, pointer(at, '$ref')));
    for (const [index, part] of (allOf ?? []).entries())
      parts.push(visit(part, pointer(pointer(at, 'allOf'), index)));
    return intersect(parts, at, id);
  }
  return (schema: Schema, at: string) => {
    const result = visit(schema, at);
    if (typeof result === 'boolean')
      unsupported('Unsatisfiable or unsupported Rust schema (allOf, reference or boolean)', at, id);
    checkAlternatives(result, at);
    return result;
  };
}

export function requestSchemaPointer(operation: Operation) {
  const at = pointer(pointer('#/paths', operation.path), operation.method.toLowerCase());
  const media = operation.requestBody?.formFields ? formUrlEncoded : applicationJson;
  return pointer(at + '/requestBody/content', media) + '/schema';
}

export function normalizeRustOperation(operation: Operation, schemas: SchemaComponents): Operation {
  const request = normalizer(schemas, operation.id, 'request');
  const response = normalizer(schemas, operation.id, 'response');
  const at = pointer(pointer('#/paths', operation.path), operation.method.toLowerCase());
  const { requestBody } = operation;
  return {
    ...operation,
    parameters: operation.parameters.map((parameter, index) => ({
      ...parameter,
      schema: request(parameter.schema, `${at}/parameters/${index}/schema`),
    })),
    ...(requestBody === undefined
      ? {}
      : {
          requestBody: {
            ...requestBody,
            schema: request(requestBody.schema, requestSchemaPointer(operation)),
          },
        }),
    responses: operation.responses.map(({ status, representations }) => {
      const httpError = /^[45]\d\d$/u.test(status);
      const normalized = representations.flatMap((representation) => {
        const { validation } = representation;
        if (validation === undefined) return representation;
        try {
          const schema = response(validation.schema, validation.pointer);
          return { ...representation, validation: { ...validation, schema } };
        } catch (error) {
          if (httpError && error instanceof Error && error.cause instanceof UnsupportedRustModel)
            return [];
          throw error;
        }
      });
      // Check every reference even when multiple media types require raw bytes.
      return {
        status,
        representations: httpError && representations.length !== 1 ? [] : normalized,
      };
    }),
  };
}
