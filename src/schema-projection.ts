import type { OpenApiDocument, Schema, SchemaComponents, SchemaObject } from './model.ts';
import { componentReference, fail, isRecord, pointer } from './profile.ts';

type ProjectionOptions = { readonly location?: string; readonly operationId?: string };
type ObjectContext = {
  readonly schemas: ReadonlyMap<SchemaObject, string>;
  readonly forbidden: ReadonlySet<string>;
  readonly required: ReadonlySet<string>;
  readonly objectType: SchemaObject['type'];
};
type Direction = 'request' | 'response';

// Project only JSON Schema positions. Examples, enum values and defaults are instance data.
const childMaps = ['properties', 'patternProperties', '$defs', 'dependentSchemas'] as const;
const choices = ['anyOf', 'oneOf'] as const;
const childLists = ['prefixItems', 'allOf', ...choices] as const;
const singleChildren = [
  'items',
  'additionalProperties',
  'contains',
  'propertyNames',
  'if',
  'then',
  'else',
  'unevaluatedItems',
  'unevaluatedProperties',
] as const;

function mapValues<Input, Output>(
  object: Readonly<Record<string, Input>>,
  mapper: (value: Input, key: string) => Output,
): Record<string, Output> {
  return Object.fromEntries(
    Object.entries(object).map(([name, value]) => [name, mapper(value, name)]),
  );
}

export function projectSchema(
  schema: Schema,
  direction: Direction,
  components?: SchemaComponents,
  options?: ProjectionOptions,
): Schema;
export function projectSchema(
  schema: Schema | undefined,
  direction: Direction,
  components?: SchemaComponents,
  options?: ProjectionOptions,
): Schema | undefined;
export function projectSchema(
  schema: Schema | undefined,
  direction: Direction,
  components: SchemaComponents = {},
  { location = '#', operationId }: ProjectionOptions = {},
): Schema | undefined {
  const annotation = direction === 'request' ? 'readOnly' : 'writeOnly';
  const document = { components: { schemas: components } };
  const resolve = (reference: string, at: string) => {
    const { location } = componentReference(
      document,
      'schemas',
      reference,
      pointer(at, '$ref'),
      operationId,
    );
    const name = location.slice('#/components/schemas/'.length);
    const value = components[name];
    if (value === undefined) fail(`Unresolved reference ${reference}`, at, operationId);
    return { value, location };
  };

  function instanceSchemas(
    value: Schema | undefined,
    at: string,
    includeChoices = false,
    visited = new Map<SchemaObject, string>(),
  ): Map<SchemaObject, string> {
    if (typeof value !== 'object' || visited.has(value) === true) return visited;
    visited.set(value, at);
    if (value.$ref !== undefined) {
      const target = resolve(value.$ref, at);
      instanceSchemas(target.value, target.location, includeChoices, visited);
    }
    const keys = includeChoices === true ? (['allOf', ...choices] as const) : (['allOf'] as const);
    for (const key of keys) {
      for (const [index, branch] of (value[key] ?? []).entries())
        instanceSchemas(branch, pointer(pointer(at, key), index), includeChoices, visited);
    }
    return visited;
  }

  function objectContext(value: Schema, at: string): ObjectContext {
    const schemas = instanceSchemas(value, at);
    const forbidden = new Set<string>();
    const required = new Set<string>();
    let objectType: SchemaObject['type'];
    for (const [current, currentLocation] of schemas) {
      const types =
        typeof current.type === 'string' || current.type === undefined
          ? [current.type]
          : current.type;
      if (
        types.includes('object') === true &&
        types.every((type) => type === 'object' || type === 'null') === true
      )
        objectType = current.type;
      for (const name of current.required ?? []) required.add(name);
      for (const [name, property] of Object.entries(current.properties ?? {})) {
        const propertyLocation = pointer(pointer(currentLocation, 'properties'), name);
        const directs = (instances: ReadonlyMap<SchemaObject, string>) =>
          [...instances.keys()].some((candidate) => candidate[annotation] === true);
        if (directs(instanceSchemas(property, propertyLocation)) === true) {
          forbidden.add(name);
        } else if (directs(instanceSchemas(property, propertyLocation, true)) === true) {
          fail(
            `Conditional ${annotation} in a property schema is unsupported`,
            propertyLocation,
            operationId,
          );
        }
      }
    }
    return { schemas, forbidden, required, objectType };
  }

  function hasDirectionalAnnotation(
    value: Schema | undefined,
    at: string,
    visited = new Set<SchemaObject>(),
  ): boolean {
    if (typeof value !== 'object' || visited.has(value) === true) return false;
    if (value[annotation] === true) return true;
    visited.add(value);
    const nested = (child: Schema | undefined) => hasDirectionalAnnotation(child, at, visited);
    if (value.$ref !== undefined) {
      const target = resolve(value.$ref, at);
      if (hasDirectionalAnnotation(target.value, target.location, visited) === true) return true;
    }
    return (
      [...childMaps, ...childLists].some(
        (key) => Object.values(value[key] ?? {}).some(nested) === true,
      ) === true ||
      ([...singleChildren, 'not'] as const).some((key) => nested(value[key]) === true) === true
    );
  }

  function project(
    value: Schema,
    at: string,
    context?: ObjectContext,
    activeRefs = new Set<Schema>(),
  ): Schema {
    if (typeof value !== 'object') return value;
    const group = context ?? objectContext(value, at);
    const { forbidden, objectType } = group;
    const projected = { ...value };
    const removesRequired = (value.required ?? []).some((name) => forbidden.has(name) === true);
    const properties = Object.keys(value.properties ?? {});
    const forbidsProperty = properties.some((name) => forbidden.has(name) === true);
    if (forbidsProperty === true || removesRequired === true) {
      if (objectType === undefined)
        fail(
          `Cannot project ${annotation} without an explicit object type in the same composition`,
          at,
          operationId,
        );
      // Another conjunct already establishes this type. Keep directional fields visible in the TS intersection.
      projected.type ??= objectType;
    }
    if (removesRequired === true)
      projected.required = (value.required ?? []).filter((name) => forbidden.has(name) === false);

    // Both additional fields and items validate their own instances, so they start a new projection scope.
    for (const key of childMaps) {
      const map = value[key];
      if (map === undefined) continue;
      projected[key] = mapValues(map, (child, name) =>
        key === 'properties' && forbidden.has(name) === true
          ? false
          : project(child, pointer(pointer(at, key), name)),
      );
    }
    if (value.allOf !== undefined)
      projected.allOf = value.allOf.map((part, index) =>
        project(part, pointer(pointer(at, 'allOf'), index), group, activeRefs),
      );
    if (value.$ref !== undefined && forbidden.size !== 0) {
      const target = resolve(value.$ref, at);
      const own = objectContext(target.value, target.location);
      const external = forbidden.difference(own.forbidden);
      const targetSchemas = instanceSchemas(target.value, target.location, true);
      if (
        [...targetSchemas.keys()].some(
          (part) => (part.required ?? []).some((name) => external.has(name) === true) === true,
        ) === true
      ) {
        if (activeRefs.has(target.value) === true)
          fail(
            `Cannot apply ${annotation} across a recursive reference to the same instance`,
            pointer(at, '$ref'),
            operationId,
          );
        const specialized = project(
          target.value,
          target.location,
          group,
          new Set([...activeRefs, target.value]),
        );
        delete projected.$ref;
        projected.allOf = [...(projected.allOf ?? []), specialized];
      }
    }
    for (const key of choices) {
      const branches = value[key];
      if (branches === undefined) continue;
      const externalRequired = new Set(group.required);
      for (const [peer, peerLocation] of group.schemas) {
        for (const choice of choices) {
          if (peer === value && choice === key) continue;
          for (const branch of peer[choice] ?? []) {
            for (const nested of instanceSchemas(
              branch,
              pointer(peerLocation, choice),
              true,
            ).keys()) {
              for (const name of nested.required ?? []) externalRequired.add(name);
            }
          }
        }
      }
      projected[key] = branches.map((branch, index) => {
        const branchLocation = pointer(pointer(at, key), index);
        const own = objectContext(branch, branchLocation);
        if (own.forbidden.difference(forbidden).isDisjointFrom(externalRequired) === false)
          fail(
            `Cannot apply conditional ${annotation} to a property required outside the branch`,
            branchLocation,
            operationId,
          );
        return project(
          branch,
          branchLocation,
          {
            ...own,
            forbidden: forbidden.union(own.forbidden),
            required: externalRequired.union(own.required),
            objectType: own.objectType ?? objectType,
          },
          activeRefs,
        );
      });
    }
    if (value.not !== undefined && hasDirectionalAnnotation(value.not, pointer(at, 'not')) === true)
      fail(`Cannot apply ${annotation} under not`, pointer(at, 'not'), operationId);
    if (value.prefixItems !== undefined)
      projected.prefixItems = value.prefixItems.map((child, index) =>
        project(child, pointer(pointer(at, 'prefixItems'), index)),
      );
    for (const key of singleChildren) {
      const child = value[key];
      if (child !== undefined) projected[key] = project(child, pointer(at, key));
    }
    return projected;
  }

  return schema === undefined ? undefined : project(schema, location);
}

export function projectResponseDocument(
  document: OpenApiDocument,
  schemas: SchemaComponents,
  responseSchemas: ReadonlyMap<string, Schema>,
): OpenApiDocument & { readonly components: { readonly schemas: SchemaComponents } } {
  const components = document.components ?? {};
  const response = (value: unknown, at: string): unknown => {
    if (isRecord(value) === false || isRecord(value.content) === false) return value;
    return {
      ...value,
      content: mapValues(value.content, (entry, media) => {
        if (isRecord(entry) === false) return entry;
        const schema = responseSchemas.get(
          pointer(pointer(pointer(at, 'content'), media), 'schema'),
        );
        return schema === undefined ? entry : { ...entry, schema };
      }),
    };
  };
  return {
    ...document,
    components: {
      ...components,
      schemas: mapValues(schemas, (schema, name) =>
        projectSchema(schema, 'response', schemas, {
          location: pointer('#/components/schemas', name),
        }),
      ),
      responses:
        isRecord(components.responses) === false
          ? {}
          : mapValues(components.responses, (value, name) =>
              response(value, pointer('#/components/responses', name)),
            ),
    },
    paths: mapValues(document.paths, (pathItem, path) =>
      path.startsWith('x-') === true || isRecord(pathItem) === false
        ? pathItem
        : mapValues(pathItem, (operation, method) => {
            if (
              ['get', 'post', 'patch', 'put', 'delete', 'options', 'head', 'trace'].includes(
                method,
              ) === false ||
              isRecord(operation) === false ||
              isRecord(operation.responses) === false
            )
              return operation;
            return {
              ...operation,
              responses: mapValues(operation.responses, (entry, status) =>
                status.startsWith('x-') === true
                  ? entry
                  : response(
                      entry,
                      pointer(
                        pointer(pointer(pointer('#/paths', path), method), 'responses'),
                        status,
                      ),
                    ),
              ),
            };
          }),
    ),
  };
}
