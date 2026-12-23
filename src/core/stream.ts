import type { OpenApiDocument, StreamEvent } from './model.ts';
import { checkFields, componentReference, fail, isList, pointer } from './profile.ts';

// EventSource owns framing. This profile only accepts named events whose data
// is a JSON string referring to a response component, with no ignored constraints.
export function readStreamEvents(
  document: OpenApiDocument,
  item: unknown,
  location: string,
  operationId: string,
): readonly StreamEvent[] {
  checkFields(item, ['oneOf'], location, operationId);
  const variants = pointer(location, 'oneOf');
  if (isList(item.oneOf) === false || item.oneOf.length === 0)
    fail('Expected named SSE variants', variants, operationId);

  const names = new Set<string>();
  return item.oneOf.map((variant, index) => {
    const branch = pointer(variants, index);
    checkFields(variant, ['type', 'properties', 'required'], branch, operationId);
    if (
      variant.type !== 'object' ||
      isList(variant.required) === false ||
      variant.required.length !== 2 ||
      variant.required.includes('event') === false ||
      variant.required.includes('data') === false
    )
      fail('Expected SSE object requiring event and data', branch, operationId);
    const properties = pointer(branch, 'properties');
    checkFields(variant.properties, ['event', 'data'], properties, operationId);
    const { event, data } = variant.properties;
    const eventLocation = pointer(properties, 'event');
    checkFields(event, ['type', 'const'], eventLocation, operationId);
    const name = event.const;
    if (
      event.type !== 'string' ||
      typeof name !== 'string' ||
      name.length === 0 ||
      /[\r\n]/u.test(name) === true ||
      names.has(name) === true
    )
      fail('Expected unique SSE event name', eventLocation, operationId);
    names.add(name);

    const dataLocation = pointer(properties, 'data');
    checkFields(data, ['type', 'contentMediaType', 'contentSchema'], dataLocation, operationId);
    if (data.type !== 'string' || data.contentMediaType !== 'application/json')
      fail('Expected JSON-encoded SSE data', dataLocation, operationId);
    const schema = pointer(dataLocation, 'contentSchema');
    checkFields(data.contentSchema, ['$ref'], schema, operationId);
    const component = componentReference(
      document,
      'schemas',
      data.contentSchema.$ref,
      pointer(schema, '$ref'),
      operationId,
    );
    return {
      name,
      pointer: component.location,
    };
  });
}
