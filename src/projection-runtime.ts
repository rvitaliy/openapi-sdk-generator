import {
  normalizedMediaType,
  permitsBody,
  selectResponseVariant,
  type ResponseInput,
} from './runtime.js';

export type ProjectionBranch = {
  readonly node: number;
  readonly siblingKeys: readonly string[];
};

export type ProjectionNode =
  | {
      readonly properties: Readonly<Record<string, number | null>>;
      readonly closed: boolean;
    }
  | { readonly items: number }
  | {
      readonly discriminator: string;
      readonly branches: Readonly<Record<string, ProjectionBranch>>;
      readonly preserveKeys?: readonly string[];
    };

export type ProjectionPlan = {
  readonly method: string;
  readonly responses: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly nodes: readonly ProjectionNode[];
};

const objectConstructorSource = Function.prototype.toString.call(Object);

function isRecordPrototype(prototype: object | null): boolean {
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

function projectObject(
  body: object,
  { properties, closed }: Extract<ProjectionNode, { properties: unknown }>,
  nodes: readonly ProjectionNode[],
  preserveKeys?: readonly string[],
): object {
  const prototype = Reflect.getPrototypeOf(body);
  if (isRecordPrototype(prototype) === false) return body;

  let descriptors: PropertyDescriptorMap | undefined;
  for (const key of Object.keys(body)) {
    if (Object.hasOwn(properties, key) === false) {
      if (closed === true) {
        descriptors ??= Object.getOwnPropertyDescriptors(body);
        Reflect.deleteProperty(descriptors, key);
      }
      continue;
    }
    const node = properties[key];
    if (node === null || node === undefined || preserveKeys?.includes(key) === true) continue;
    const property = Object.getOwnPropertyDescriptor(body, key);
    if (property === undefined || 'value' in property === false) continue;
    const value: unknown = property.value;
    const projected = projectValue(value, node, nodes);
    if (Object.is(projected, value) === false) {
      descriptors ??= Object.getOwnPropertyDescriptors(body);
      descriptors[key] = { ...property, value: projected };
    }
  }
  return descriptors === undefined ? body : Object.create(prototype, descriptors);
}

function projectArray(
  body: readonly unknown[],
  items: number,
  nodes: readonly ProjectionNode[],
): readonly unknown[] {
  let descriptors: PropertyDescriptorMap | undefined;
  for (let index = 0; index < body.length; index++) {
    const property = Object.getOwnPropertyDescriptor(body, index);
    if (property === undefined || 'value' in property === false) continue;
    const value: unknown = property.value;
    const projected = projectValue(value, items, nodes);
    if (Object.is(projected, value) === false) {
      descriptors ??= Object.getOwnPropertyDescriptors<object>(body);
      descriptors[index] = { ...property, value: projected };
    }
  }
  return descriptors === undefined ? body : Object.defineProperties([], descriptors);
}

function projectValue(body: unknown, index: number, nodes: readonly ProjectionNode[]): unknown {
  const node = nodes[index];
  if (node === undefined || typeof body !== 'object' || body === null) return body;
  if ('items' in node)
    return Array.isArray(body) === true ? projectArray(body, node.items, nodes) : body;
  if (Array.isArray(body) === true) return body;
  if ('discriminator' in node) {
    const descriptor = Object.getOwnPropertyDescriptor(body, node.discriminator);
    if (descriptor === undefined || 'value' in descriptor === false) return body;
    const value: unknown = descriptor.value;
    if (typeof value !== 'string' || Object.hasOwn(node.branches, value) === false) return body;
    const branch = node.branches[value];
    if (
      branch === undefined ||
      branch.siblingKeys.some((key) => Object.hasOwn(body, key) === true) === true
    )
      return body;
    const selected = nodes[branch.node];
    return selected !== undefined && 'properties' in selected
      ? projectObject(body, selected, nodes, node.preserveKeys)
      : body;
  }
  return projectObject(body, node, nodes);
}

export function projectResponseInput(input: ResponseInput, plan: ProjectionPlan): ResponseInput {
  const variant = selectResponseVariant(input.status, plan.responses);
  const mediaType = normalizedMediaType(input.mediaType);
  if (
    variant === undefined ||
    mediaType === undefined ||
    permitsBody(plan.method, input.status) === false
  )
    return input;
  const response = plan.responses[variant];
  if (response === undefined || Object.hasOwn(response, mediaType) === false) return input;
  const node = response[mediaType];
  if (node === undefined) return input;
  const body = projectValue(input.body, node, plan.nodes);
  return Object.is(body, input.body) === true ? input : { ...input, body };
}
