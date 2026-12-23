import type { Operation, Schema, SchemaComponents, SchemaObject } from '../core/model.ts';
import { componentReference } from '../core/profile.ts';
import type { ProjectionBranch, ProjectionNode, ProjectionPlan } from './projection-runtime.ts';

const annotations = new Set([
  '$comment',
  'default',
  'description',
  'deprecated',
  'example',
  'examples',
  'readOnly',
  'title',
  'writeOnly',
]);

const hasOnlyAssertion = (schema: SchemaObject, assertion: string): boolean =>
  Object.keys(schema).every((key) => key === assertion || annotations.has(key) === true);

function resolveShape(
  schema: Schema | undefined,
  components: SchemaComponents,
  { unwrapNullable = true } = {},
): SchemaObject | undefined {
  const visited = new Set<SchemaObject>();
  while (typeof schema === 'object' && visited.has(schema) === false) {
    visited.add(schema);
    if (schema.$ref !== undefined) {
      if (hasOnlyAssertion(schema, '$ref') === false) return undefined;
      const { location } = componentReference(
        { components: { schemas: components } },
        'schemas',
        schema.$ref,
        '#',
      );
      schema = components[location.slice('#/components/schemas/'.length)];
      continue;
    }
    if (schema.allOf !== undefined) {
      if (schema.allOf.length !== 1 || hasOnlyAssertion(schema, 'allOf') === false)
        return undefined;
      [schema] = schema.allOf;
      continue;
    }
    if (schema.anyOf !== undefined || schema.oneOf !== undefined) {
      const operator = schema.anyOf === undefined ? 'oneOf' : 'anyOf';
      const branches = schema[operator];
      if (branches === undefined || hasOnlyAssertion(schema, operator) === false) return undefined;
      if (branches.length !== 2 || unwrapNullable === false) return schema;
      const isNull = (branch: Schema): boolean =>
        typeof branch === 'object' && branch.type === 'null';
      const nonNull = branches.filter((branch) => isNull(branch) === false);
      if (nonNull.length !== 1) return schema;
      [schema] = nonNull;
      continue;
    }
    if (
      schema.enum !== undefined ||
      Object.hasOwn(schema, 'const') === true ||
      schema.not !== undefined ||
      schema.if !== undefined ||
      schema.then !== undefined ||
      schema.else !== undefined ||
      schema.dependentSchemas !== undefined ||
      schema.unevaluatedItems !== undefined ||
      schema.unevaluatedProperties !== undefined
    )
      return undefined;
    return schema;
  }
  return undefined;
}

function isContainer(schema: SchemaObject, type: 'array' | 'object'): boolean {
  const declared = schema.type;
  return (
    declared === type ||
    (typeof declared === 'object' &&
      declared.includes(type) === true &&
      declared.every((entry) => entry === type || entry === 'null') === true)
  );
}

function stringConstant(schema: Schema | undefined): string | undefined {
  if (
    typeof schema === 'object' &&
    typeof schema.const === 'string' &&
    (schema.type === undefined || schema.type === 'string') &&
    Object.keys(schema).every(
      (key) => key === 'const' || key === 'type' || annotations.has(key) === true,
    ) === true
  )
    return schema.const;
  return undefined;
}

function discriminatorValues(schema: Schema | undefined): readonly string[] {
  const literal = stringConstant(schema);
  if (literal !== undefined) return [literal];
  if (
    typeof schema !== 'object' ||
    schema.anyOf === undefined ||
    hasOnlyAssertion(schema, 'anyOf') === false
  )
    return [];
  const values = schema.anyOf.map(stringConstant);
  return values.every((value) => value !== undefined) === true ? [...new Set(values)] : [];
}

function discriminateBranches(branches: readonly Schema[], components: SchemaComponents) {
  const shapes = branches.map((branch) =>
    resolveShape(branch, components, { unwrapNullable: false }),
  );
  if (
    shapes.length < 2 ||
    shapes.every(
      (shape): shape is SchemaObject =>
        shape?.type === 'object' &&
        shape.additionalProperties === false &&
        shape.patternProperties === undefined,
    ) === false
  )
    return undefined;

  for (const discriminator of shapes[0]?.required ?? []) {
    const variants = shapes.map((shape) => {
      const values =
        shape.required?.includes(discriminator) === true
          ? discriminatorValues(shape.properties?.[discriminator])
          : [];
      return { values, shape };
    });
    if (variants.some(({ values }) => values.length === 0) === true) continue;
    const values = variants.flatMap((variant) => variant.values);
    if (new Set(values).size === values.length) return { discriminator, variants };
  }
  return undefined;
}

export function responseProjection(
  operation: Operation,
  components: SchemaComponents,
  projectDiscriminatedUnions: boolean,
): ProjectionPlan {
  const nodes: ProjectionNode[] = [];
  const byShape = new Map<SchemaObject, number>();

  function objectNode(shape: SchemaObject): number {
    const known = byShape.get(shape);
    if (known !== undefined) return known;
    const index = nodes.length;
    const properties: Record<string, number | null> = Object.create(null);
    byShape.set(shape, index);
    nodes.push({ properties, closed: shape.additionalProperties === false });
    for (const [key, property] of Object.entries(shape.properties ?? {})) {
      properties[key] = nodeFor(property);
    }
    return index;
  }

  function nodeFor(schema: Schema | undefined): number | null {
    const shape = resolveShape(schema, components);
    if (shape === undefined) return null;
    const known = byShape.get(shape);
    if (known !== undefined) return known;
    const index = nodes.length;
    const alternatives = shape.anyOf ?? shape.oneOf;
    if (alternatives !== undefined) {
      if (projectDiscriminatedUnions === false) return null;
      const selection = discriminateBranches(alternatives, components);
      if (selection === undefined) return null;
      const { discriminator, variants } = selection;
      const branches: Record<string, ProjectionBranch> = Object.create(null);
      const keys = new Set(variants.flatMap(({ shape }) => Object.keys(shape.properties ?? {})));
      const children = new Map<string, number | null>();
      const preserveKeys = new Set<string>();
      byShape.set(shape, index);
      nodes.push({ discriminator, branches });
      for (const { values, shape: variant } of variants) {
        const properties = variant.properties ?? {};
        const branch = {
          node: objectNode(variant),
          siblingKeys: [...keys].filter((key) => Object.hasOwn(properties, key) === false),
        };
        for (const value of values) branches[value] = branch;
        // Shared child nodes are safe to project only when they resolve to the same shape.
        for (const [key, property] of Object.entries(properties)) {
          const child = nodeFor(property);
          const previous = children.get(key);
          if (previous === undefined) children.set(key, child);
          else if (previous !== child) preserveKeys.add(key);
        }
      }
      if (preserveKeys.size !== 0)
        nodes[index] = { discriminator, branches, preserveKeys: [...preserveKeys] };
      return index;
    }
    if (isContainer(shape, 'object') === true && shape.patternProperties === undefined)
      return objectNode(shape);
    if (
      isContainer(shape, 'array') === true &&
      shape.prefixItems === undefined &&
      shape.contains === undefined &&
      typeof shape.items === 'object'
    ) {
      byShape.set(shape, index);
      nodes.push({ items: index });
      const items = nodeFor(shape.items);
      if (items === null) {
        byShape.delete(shape);
        nodes.pop();
        return null;
      }
      nodes[index] = { items };
      return index;
    }
    return null;
  }

  const responses: Record<string, Record<string, number>> = Object.create(null);
  for (const response of operation.responses) {
    const media: Record<string, number> = Object.create(null);
    responses[response.status] = media;
    for (const representation of response.representations) {
      const { mediaType } = representation;
      if (mediaType !== 'application/json' && mediaType?.endsWith('+json') !== true) continue;
      const node = nodeFor(representation.validation?.schema);
      if (node !== null) media[mediaType] = node;
    }
  }
  return { method: operation.method, responses, nodes };
}

export function renderResponseProjection(
  operation: Operation,
  components: SchemaComponents,
  decoder: string,
  typeName: string,
  generationHeader: string,
  projectDiscriminatedUnions: boolean,
): string {
  const { method, responses, nodes } = responseProjection(
    operation,
    components,
    projectDiscriminatedUnions,
  );
  const projector = `project${typeName}Response`;
  if (nodes.length === 0) {
    return `${generationHeader}export { ${decoder} as ${projector} } from '../operations/${operation.id}.js';\n`;
  }
  const quote = JSON.stringify;
  const renderNode = (node: ProjectionNode) => {
    if ('items' in node) return `{ items: ${node.items} }`;
    if ('discriminator' in node) {
      const branches = Object.entries(node.branches).map(
        ([value, branch]) => `[${quote(value)}]: ${quote(branch)}`,
      );
      const preserveKeys =
        node.preserveKeys === undefined ? '' : `, preserveKeys: ${quote(node.preserveKeys)}`;
      return `{ discriminator: ${quote(node.discriminator)}, branches: { ${branches.join(', ')} }${preserveKeys} }`;
    }
    const properties = Object.entries(node.properties).map(
      ([key, child]) => `[${quote(key)}]: ${child}`,
    );
    return `{ properties: { ${properties.join(', ')} }, closed: ${node.closed} }`;
  };
  return `${generationHeader}import { ${decoder}, type ${typeName}Result } from '../operations/${operation.id}.js';
import { projectResponseInput, type ProjectionPlan } from '../projection-runtime.js';
import type { ResponseDecodeOptions, ResponseInput } from '../runtime.js';

const plan: ProjectionPlan = {
  method: ${quote(method)},
  responses: ${quote(responses)},
  nodes: [
${nodes.map((node) => `    ${renderNode(node)},`).join('\n')}
  ],
};

export const ${projector} = (input: ResponseInput, options?: ResponseDecodeOptions): ${typeName}Result =>
  ${decoder}(projectResponseInput(input, plan), options);
`;
}
