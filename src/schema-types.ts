import type { Schema, SchemaComponents, SchemaObject, SchemaType } from './model.ts';
import { projectSchema } from './schema-projection.ts';

type Projection = {
  readonly name: 'Schemas' | 'RequestSchemas';
  readonly components: SchemaComponents;
};
export { projectResponseDocument, projectSchema } from './schema-projection.ts';

function union(types: readonly string[]): string {
  const distinct = [...new Set(types)].filter((type) => type !== 'never');
  if (distinct.includes('unknown') === true) {
    return 'unknown';
  }
  if (distinct.length === 0) {
    return 'never';
  }
  return distinct.length === 1 ? (distinct[0] ?? 'never') : `(${distinct.join(' | ')})`;
}

function intersection(types: readonly string[]): string {
  const distinct = [...new Set(types)].filter((type) => type !== 'unknown');
  if (distinct.includes('never') === true) {
    return 'never';
  }
  if (distinct.length === 0) {
    return 'unknown';
  }
  return distinct.length === 1 ? (distinct[0] ?? 'unknown') : `(${distinct.join(' & ')})`;
}

function componentName(reference: string): string {
  if (reference.startsWith('#') === true) {
    const pointer = decodeURIComponent(reference.slice(1));
    const match = /^\/components\/schemas\/((?:[^~/]|~[01])+)$/u.exec(pointer);
    const name = match?.[1];
    if (name !== undefined) return name.replaceAll('~1', '/').replaceAll('~0', '~');
  }
  throw new Error(`Unsupported schema reference: ${reference}. Expected a local component schema.`);
}

function renderReference(reference: string, projection: Projection): string {
  return `${projection.name}[${JSON.stringify(componentName(reference))}]`;
}

function renderLiteral(value: unknown): string {
  if (Array.isArray(value) === true) {
    return `readonly [${value.map(renderLiteral).join(', ')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const properties = Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(
        ([key, child]: [string, unknown]) =>
          `readonly ${JSON.stringify(key)}: ${renderLiteral(child)};`,
      );
    return properties.length === 0
      ? 'Readonly<Record<string, never>>'
      : `{ ${properties.join(' ')} }`;
  }
  return JSON.stringify(value);
}

function renderArray(schema: SchemaObject, projection: Projection): string {
  const maximum = schema.maxItems ?? Number.POSITIVE_INFINITY;
  const minimum = schema.minItems ?? 0;
  const prefix = (schema.prefixItems ?? []).slice(0, maximum);
  const itemType = renderSchema(schema.items, projection);
  if (minimum > maximum || (itemType === 'never' && minimum > prefix.length)) {
    return 'never';
  }
  // Keep the same repetition limit as positional tuples, and bound expansion
  // of nested fixed arrays with inline object items.
  const fixed = minimum === maximum && minimum <= 32 && itemType.length * minimum <= 8192;
  if (prefix.length === 0 && fixed === false && itemType !== 'never') {
    return `ReadonlyArray<${itemType}>`;
  }
  const tuple = prefix.map((item, index) => {
    const type = renderSchema(item, projection);
    return index < minimum ? type : `(${type})?`;
  });
  // Bound required repetitions after the positional prefix. Runtime validation
  // enforces the exact minimum and maximum from the OpenAPI contract.
  const projectedMinimum = Math.min(minimum, prefix.length + 32);
  for (let index = prefix.length; index < projectedMinimum; index += 1) {
    tuple.push(itemType);
  }
  if (itemType !== 'never' && maximum > tuple.length) {
    tuple.push(`...ReadonlyArray<${itemType}>`);
  }
  return `readonly [${tuple.join(', ')}]`;
}

function renderObject(
  schema: SchemaObject,
  explicitObject: boolean,
  projection: Projection,
  inheritedProperties: SchemaComponents | undefined,
): string {
  const properties = schema.properties ?? {};
  const required = new Set(schema.required ?? []);
  const keys = [...new Set([...Object.keys(properties), ...required])].sort();
  const hasPatterns = Object.keys(schema.patternProperties ?? {}).length !== 0;
  const closed = schema.additionalProperties === false && hasPatterns === false;
  if (
    closed === true &&
    [...required].some((key) => Object.hasOwn(properties, key) === false) === true
  ) {
    return 'never';
  }
  const extraType =
    hasPatterns === true ? 'unknown' : renderSchema(schema.additionalProperties, projection);
  const fields = keys.map((key) => ({
    key: JSON.stringify(key),
    type:
      Object.hasOwn(properties, key) === true
        ? renderSchema(properties[key], projection)
        : inheritedProperties !== undefined && Object.hasOwn(inheritedProperties, key) === true
          ? renderSchema(inheritedProperties[key], projection)
          : extraType,
    required: required.has(key),
  }));
  const members = fields.map(
    (field) => `readonly ${field.key}${field.required === true ? '' : '?'}: ${field.type};`,
  );

  if (
    closed === false &&
    (explicitObject === true || schema.additionalProperties !== undefined || hasPatterns === true)
  ) {
    // A string index also covers named keys. Include their types so the index
    // never conflicts with a valid declared property.
    const indexType = union([extraType, ...fields.map((field) => field.type)]);
    members.push(`readonly [key: string]: ${indexType};`);
  }
  if (members.length === 0) {
    return closed === true ? 'Readonly<Record<string, never>>' : 'unknown';
  }

  const shape = `{ ${members.join(' ')} }`;
  if (closed === true && schema.minProperties === 1 && required.size === 0) {
    const nonempty = union(fields.map((field) => `{ readonly ${field.key}: ${field.type}; }`));
    return intersection([shape, nonempty]);
  }
  return shape;
}

function declaredTypes(schema: SchemaObject): readonly SchemaType[] {
  if (schema.type === undefined) {
    return [];
  }
  const types = typeof schema.type === 'string' ? [schema.type] : schema.type;
  return schema.nullable === true ? [...types, 'null'] : types;
}

function renderPrimitiveChoices(
  schema: SchemaObject,
  types: readonly SchemaType[],
): string | undefined {
  if (types.length === 0 || types.includes('object') === true || types.includes('array') === true)
    return undefined;
  const hasConst = Object.hasOwn(schema, 'const');
  const values = hasConst === true ? [schema.const] : schema.enum;
  if (values === undefined) return undefined;
  if (
    hasConst === true &&
    schema.enum !== undefined &&
    schema.enum.includes(schema.const) === false
  )
    return 'never';

  const allowed = values.filter(
    (value) =>
      types.some((type) => {
        if (type === 'integer') return Number.isInteger(value) === true;
        if (type === 'null') return value === null;
        return typeof value === type;
      }) === true,
  );
  return union(allowed.map(renderLiteral));
}

function renderDeclaredType(
  schema: SchemaObject,
  type: SchemaType,
  projection: Projection,
  inheritedProperties: SchemaComponents | undefined,
): string {
  switch (type) {
    case 'object':
      return renderObject(schema, schema.type !== undefined, projection, inheritedProperties);
    case 'array':
      return renderArray(schema, projection);
    case 'integer':
    case 'number':
      return 'number';
    case 'string':
    case 'boolean':
    case 'null':
      return type;
    default:
      throw new Error(`Unsupported schema type: ${type}.`);
  }
}

type ObjectFields = {
  readonly keys: ReadonlySet<string>;
  readonly closedKeys?: ReadonlySet<string>;
};

function objectFields(
  schema: Schema | undefined,
  inheritedType: SchemaType | undefined,
  projection: Projection,
  visited = new Set<SchemaObject>(),
): ObjectFields {
  if (typeof schema !== 'object' || visited.has(schema) === true)
    return { keys: new Set<string>() };
  visited.add(schema);
  const referenced =
    schema.$ref === undefined
      ? undefined
      : objectFields(
          projection.components[componentName(schema.$ref)],
          inheritedType,
          projection,
          visited,
        );
  const keys = new Set([...Object.keys(schema.properties ?? {}), ...(schema.required ?? [])]);
  const types = declaredTypes(schema);
  const isObject =
    types.length === 0 ? inheritedType === 'object' : types.length === 1 && types[0] === 'object';
  const closed =
    isObject === true &&
    schema.additionalProperties === false &&
    Object.keys(schema.patternProperties ?? {}).length === 0;
  const allKeys = keys.union(referenced?.keys ?? new Set<string>());
  if (closed === true) {
    const allowed = new Set(Object.keys(schema.properties ?? {}));
    return {
      keys: allKeys,
      closedKeys:
        referenced?.closedKeys === undefined
          ? allowed
          : allowed.intersection(referenced.closedKeys),
    };
  }
  return referenced?.closedKeys === undefined
    ? { keys: allKeys }
    : { keys: allKeys, closedKeys: referenced.closedKeys };
}

function renderAlternatives(
  schemas: readonly Schema[],
  inheritedType: SchemaType | undefined,
  projection: Projection,
  inheritedProperties: SchemaComponents | undefined,
): string {
  const branches = schemas.map((schema) => ({
    type: renderSchema(schema, projection, inheritedType, inheritedProperties),
    fields: objectFields(schema, inheritedType, projection),
  }));
  const keys = new Set(branches.flatMap(({ fields }) => [...fields.keys]));
  return union(
    branches.map(({ type, fields }) => {
      if (fields.closedKeys === undefined) return type;
      // Closed object variants reject the fields of sibling variants even when
      // mixed through a variable or a component reference.
      const siblings = [...keys.difference(fields.closedKeys)].sort();
      if (siblings.length === 0) return type;
      const excluded = siblings.map((key) => `readonly ${JSON.stringify(key)}?: never;`);
      return intersection([type, `{ ${excluded.join(' ')} }`]);
    }),
  );
}

function renderSchema(
  schema: Schema | undefined,
  projection: Projection,
  inheritedType?: SchemaType,
  inheritedProperties?: SchemaComponents,
): string {
  if (schema === false) {
    return 'never';
  }
  if (schema === true || schema === undefined) {
    return 'unknown';
  }

  const constraints = [];
  const ownTypes = declaredTypes(schema);
  const applicableTypes =
    ownTypes.length === 0 && inheritedType !== undefined ? [inheritedType] : ownTypes;
  // Keywords such as required apply only to instances of their kind. A
  // branch without type can use a type established by its composition parent.
  const branchType = applicableTypes.length === 1 ? applicableTypes[0] : undefined;
  const choices = renderPrimitiveChoices(schema, applicableTypes);
  if (choices !== undefined) {
    constraints.push(choices);
  } else if (applicableTypes.length !== 0) {
    constraints.push(
      union(
        applicableTypes.map((type) =>
          renderDeclaredType(schema, type, projection, inheritedProperties),
        ),
      ),
    );
  }
  if (schema.$ref !== undefined) {
    constraints.push(renderReference(schema.$ref, projection));
  }
  if (choices === undefined && Object.hasOwn(schema, 'const') === true) {
    constraints.push(renderLiteral(schema.const));
  }
  if (choices === undefined && schema.enum !== undefined) {
    constraints.push(union(schema.enum.map(renderLiteral)));
  }
  for (const alternatives of [schema.anyOf, schema.oneOf]) {
    if (alternatives !== undefined) {
      constraints.push(
        renderAlternatives(
          alternatives,
          branchType,
          projection,
          schema.properties ?? inheritedProperties,
        ),
      );
    }
  }
  if (schema.allOf !== undefined) {
    constraints.push(...schema.allOf.map((part) => renderSchema(part, projection, branchType)));
  }
  if (
    schema.not === true ||
    (typeof schema.not === 'object' && Object.keys(schema.not).length === 0)
  ) {
    constraints.push('never');
  }
  return intersection(constraints);
}

export function renderType(schema: Schema | undefined, components: SchemaComponents = {}): string {
  return renderSchema(schema, { name: 'Schemas', components });
}

export function renderRequestType(schema: Schema, components: SchemaComponents = {}): string {
  return renderSchema(schema, { name: 'RequestSchemas', components });
}

export function renderSchemas(components: SchemaComponents = {}): string {
  const entries = Object.entries(components);
  if (entries.length === 0)
    return 'export type Schemas = Record<never, never>;\nexport type RequestSchemas = Schemas;\n';

  const members = entries
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, schema]) => {
      const location = `#/components/schemas/${name}`;
      const response = projectSchema(schema, 'response', components, { location });
      const request = projectSchema(schema, 'request', components, { location });
      return { name, response, request };
    });
  const result = members.map(
    ({ name, response }) =>
      `  readonly ${JSON.stringify(name)}: ${renderType(response, components)};`,
  );
  const request =
    members.every(
      (member) => JSON.stringify(member.response) === JSON.stringify(member.request),
    ) === true
      ? 'export type RequestSchemas = Schemas;'
      : `export interface RequestSchemas {\n${members.map(({ name, request }) => `  readonly ${JSON.stringify(name)}: ${renderRequestType(request, components)};`).join('\n')}\n}`;
  const aliases = new Map<string, string | undefined>([
    ['Schemas', undefined],
    ['RequestSchemas', undefined],
  ]);
  for (const { name } of members) {
    const alias = name
      .split(/[.-]/u)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join('');
    if (/^[A-Z_][A-Za-z0-9_]*$/u.test(alias) === false) continue;
    aliases.set(alias, aliases.has(alias) === true ? undefined : name);
  }
  const named = [...aliases].flatMap(([alias, name]) =>
    name === undefined ? [] : [`export type ${alias} = Schemas[${JSON.stringify(name)}];`],
  );
  return ['export interface Schemas {', ...result, '}', request, ...named, ''].join('\n');
}
