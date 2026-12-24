import { isDeepStrictEqual } from 'node:util';
import type { Schema, SchemaObject } from '../core/model.ts';
import {
  emitLiterals,
  literals,
  literalValues,
  patternedStrings,
  rustString,
  UnsupportedRustModel,
  variants,
} from './literals.ts';

export { UnsupportedRustModel, variantName } from './literals.ts';

export function object(schema: Schema | undefined, at: string): SchemaObject {
  if (schema === undefined || typeof schema === 'boolean')
    throw new UnsupportedRustModel(`Expected an inline Rust schema at ${at}`);
  return schema;
}

export function fields(schema: SchemaObject, at: string) {
  const { properties, required } = schema;
  if (
    schema.type !== 'object' ||
    schema.additionalProperties !== false ||
    properties === undefined ||
    required === undefined ||
    new Set(required).size !== required.length ||
    required.length !== Object.keys(properties).length ||
    required.some(
      (key) =>
        /^[a-z][a-zA-Z0-9]*$/u.test(key) === false || Object.hasOwn(properties, key) === false,
    ) === true
  )
    throw new UnsupportedRustModel(`Expected a closed Rust DTO with required fields at ${at}`);
  return required.map((key) => [key, object(properties[key], at + '.' + key)] as const);
}

export const snake = (name: string) => name.replaceAll(/[A-Z]/gu, '_$&').toLowerCase();

const reserved = new Set(
  'as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self static struct super trait true type unsafe use where while async await dyn abstract become box do final gen macro override priv try typeof unsized virtual yield'.split(
    ' ',
  ),
);

export function rustIdentifier(value: string): string {
  if (reserved.has(value)) throw new Error('Reserved Rust identifier: ' + value);
  return value;
}

export function rustField(name: string) {
  return reserved.has(name) ? name + '_' : name;
}

function dtoFields(schema: SchemaObject, at: string, request: boolean) {
  const { properties = {}, required = [] } = schema;
  if (
    schema.type !== 'object' ||
    !isRustObject(schema) ||
    (request && schema.additionalProperties !== false) ||
    new Set(required).size !== required.length ||
    required.some((key) => !Object.hasOwn(properties, key))
  )
    throw new UnsupportedRustModel(
      `Expected a ${request ? 'closed ' : ''}Rust DTO with declared properties at ${at}`,
    );
  const seen = new Map<string, string>();
  // Serde writes fields in declaration order. Preserve the released DTO order.
  const keys = Object.keys(properties);
  return (required.length === keys.length ? required : keys).map((key) => {
    if (!/^[a-z][a-zA-Z0-9_]*$/u.test(key))
      throw new UnsupportedRustModel(`Invalid Rust field ${at}.${key}`);
    const field = rustField(snake(key));
    if (seen.has(field))
      throw new Error(`Conflicting Rust fields ${at}.${seen.get(field)} and ${key}`);
    seen.set(field, key);
    return [key, object(properties[key], at + '.' + key)] as const;
  });
}

function integerType(schema: SchemaObject, name: string) {
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema;
  if (
    [minimum, maximum, exclusiveMinimum, exclusiveMaximum].some(
      (bound) => bound !== undefined && !Number.isSafeInteger(bound),
    )
  )
    throw new Error(`Invalid Rust integer minimum or maximum at ${name}`);
  const min = Math.max(minimum ?? -Infinity, (exclusiveMinimum ?? -Infinity) + 1);
  const max = Math.min(maximum ?? Infinity, (exclusiveMaximum ?? Infinity) - 1);
  if (min > max) throw new Error(`Invalid Rust integer minimum or maximum at ${name}`);
  if (min >= -2147483648 && max <= 2147483647) return 'i32';
  if (min >= 0) return max <= 4294967295 ? 'u32' : 'u64';
  return 'i64';
}

function nonNull(schema: SchemaObject, at: string): SchemaObject | undefined {
  const { type } = schema;
  if (typeof type === 'object') {
    const inner = type.find((value) => value !== 'null');
    if (inner === undefined || type.length !== 2 || !type.includes('null'))
      throw new UnsupportedRustModel(`Unsupported Rust type array at ${at}`);
    // An enum or const can narrow the type array to only non-null values.
    if (schema.const !== undefined) return undefined;
    if (schema.enum) {
      if (!schema.enum.includes(null) || schema.enum.length === 1) return undefined;
      return { ...schema, type: inner, enum: schema.enum.filter((value) => value !== null) };
    }
    return { ...schema, type: inner };
  }
  const parts = schema.anyOf ?? schema.oneOf;
  if (parts?.length !== 2) return undefined;
  const branches = parts.map((part) => object(part, at));
  const values = branches.filter((part) => part.type !== 'null' && part.const !== null);
  return values.length === 1 ? values[0] : undefined;
}

export function isRustObject(schema: SchemaObject) {
  const parts = schema.anyOf ?? schema.oneOf;
  if (parts) return parts.every((part) => typeof part === 'object' && part.type === 'object');
  return (
    schema.type === 'object' &&
    (schema.additionalProperties === false ||
      (schema.additionalProperties === undefined && schema.properties !== undefined))
  );
}

function discriminator(branches: SchemaObject[], name: string) {
  for (const key of ['kind', 'status', 'event']) {
    if (!branches.every((branch) => branch.required?.includes(key))) continue;
    const groups = branches.map((branch) => literals(branch.properties?.[key]) ?? []);
    const tags = groups.flat();
    if (
      groups.some((group) => !group.length) ||
      !tags.every((value) => typeof value === 'string') ||
      new Set(tags).size !== tags.length
    )
      continue;
    const seen = new Set<string>();
    return { key, branches: groups.map((group) => variants(group, name, seen)) };
  }
  return undefined;
}

// Only absence invokes default. Passing null to a non-nullable T is an error,
// and passing it to Option<T> produces Some(None) instead of an omitted field.
const deserializePresent = `fn _deserialize_present<'de, D, T>(input: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    T::deserialize(input).map(Some)
}`;

// A derived struct also accepts a positional array. In particular a selector
// decoded that way must not compare equal to the original object after re-encoding.
const requireObject = `pub(crate) fn require_object<'de, D, T>(input: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    struct Object<T>(std::marker::PhantomData<T>);

    impl<'de, T: serde::Deserialize<'de>> serde::de::Visitor<'de> for Object<T> {
        type Value = T;

        fn expecting(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            out.write_str("a JSON object")
        }

        fn visit_map<A: serde::de::MapAccess<'de>>(self, map: A) -> Result<T, A::Error> {
            T::deserialize(serde::de::value::MapAccessDeserializer::new(map))
        }
    }

    input.deserialize_map(Object(std::marker::PhantomData))
}`;

const jsonObject = `#[derive(serde::Deserialize, serde::Serialize)]
#[serde(bound(deserialize = "T: serde::Deserialize<'de>"))]
pub(crate) struct JsonObject<T>(#[serde(deserialize_with = "require_object")] pub(crate) T);`;

const nullableObject = `fn nullable_object<'de, D, T>(input: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    let object = <Option<JsonObject<T>> as serde::Deserialize>::deserialize(input)?;
    Ok(object.map(|JsonObject(value)| value))
}`;

const requireFalse = `fn require_false<'de, D: serde::Deserializer<'de>>(input: D) -> Result<bool, D::Error> {
    if <bool as serde::Deserialize>::deserialize(input)? {
        return Err(serde::de::Error::custom("expected false"));
    }
    Ok(false)
}`;

// A name shared between operations is a contract assertion, including for
// nested models. Adapters still own bounded values, signatures and proofs.
export function rustModels({
  standalone = false,
  preserveStringArrays = true,
  wireStringArrays = false,
} = {}) {
  const models = new Map<string, { schema: SchemaObject; request: boolean }>();
  const declarations: string[] = [];
  const types = new Map<string, string>();
  function requireJsonObject() {
    if (declarations.includes(requireObject) === false) declarations.push(requireObject);
    if (declarations.includes(jsonObject) === false) declarations.push(jsonObject);
  }

  function add(
    name: string,
    value: Schema | undefined,
    request: boolean,
    names: Readonly<Record<string, string>> = {},
  ): string {
    if (
      !/^[A-Z][A-Za-z0-9]*$/u.test(name) ||
      [
        'Self',
        'Some',
        'None',
        'Ok',
        'Err',
        'String',
        'Option',
        'Vec',
        'Box',
        'Result',
        'JsonObject',
        'DecodeError',
        'LookupResult',
        'Method',
        'Endpoint',
      ].includes(name)
    )
      throw new Error(`Invalid Rust model ${name}`);
    const schema = object(value, name);
    const entry = { schema, request };
    // A numeric-only request must not declare an unused Rust lifetime.
    let borrowed = false;
    const modelType = () => {
      const type = borrowed ? name + "<'a>" : name;
      types.set(name, type);
      return type;
    };
    if (models.has(name) === true) {
      if (isDeepStrictEqual(models.get(name), entry) === false)
        throw new Error(`Conflicting Rust DTO ${name}`);
      return types.get(name) ?? name;
    }
    models.set(name, entry);
    const derive = request ? 'serde::Serialize' : 'serde::Deserialize, serde::Serialize';

    // Elements have no field attribute, so wrap object values here instead.
    function element(value: Schema | undefined, model: string): string {
      const item = object(value, model);
      const inner = nonNull(item, model);
      if (inner) return `Option<${element(inner, model)}>`;
      const type = fieldType(item, model);
      if (request || !isRustObject(item)) return type;
      requireJsonObject();
      return `JsonObject<${type}>`;
    }

    function fieldType(item: SchemaObject, nested: string): string {
      if (item.const === null || (item.enum?.length === 1 && item.enum[0] === null)) {
        literalValues(item, nested);
        return '()';
      }
      if (item.enum || item.const !== undefined || item.anyOf || item.oneOf || isRustObject(item))
        return add(names[nested] ?? nested, item, request, names);
      if (item.type === 'string') return request ? "&'a str" : 'String';
      if (item.type === 'integer') return integerType(item, nested);
      if (item.type === 'boolean') return 'bool';
      if (item.type === 'null') return '()';
      if (item.type === 'object') {
        if (
          !standalone ||
          typeof item.additionalProperties !== 'object' ||
          Object.keys(item.properties ?? {}).length ||
          item.required?.length
        )
          throw new UnsupportedRustModel(
            `Expected a closed Rust DTO or typed additionalProperties at ${nested}`,
          );
        return `std::collections::BTreeMap<String, ${element(item.additionalProperties, nested + 'Value')}>`;
      }
      if (item.type === 'array') {
        const prefix = item.prefixItems;
        if (prefix !== undefined) {
          if (
            prefix.length === 0 ||
            prefix.length > 16 || // Serde implements tuples up to arity 16.
            item.items !== false ||
            item.minItems !== prefix.length ||
            item.maxItems !== prefix.length
          )
            throw new UnsupportedRustModel(`Expected a fixed Rust tuple at ${nested}`);
          const types = prefix.map((part, index) => element(part, nested + index));
          return `(${types.join(', ')}${types.length === 1 ? ',' : ''})`;
        }
        // Released reqwest and external clients use String even for enum items.
        if (
          preserveStringArrays &&
          typeof item.items === 'object' &&
          item.items.type === 'string'
        ) {
          const allowed = wireStringArrays && literals(item.items);
          if (allowed && allowed.every((value) => typeof value === 'string')) {
            // Independent ordinals preserve wire values such as "RED" and "red".
            const literal = '_Item' + declarations.length;
            const cases = allowed.map(
              (value, i) => `    #[serde(rename = ${rustString(value)})] V${i},`,
            );
            declarations.push(`#[derive(serde::Deserialize, serde::Serialize)]
pub(crate) enum ${literal} {
${cases.join('\n')}
}`);
            return `Vec<${literal}>`;
          }
          return request ? "&'a [String]" : 'Vec<String>';
        }
        const type = element(item.items, nested + 'Item');
        if (request) return `&'a [${type === "&'a str" ? 'String' : type}]`;
        return `Vec<${type}>`;
      }
      throw new UnsupportedRustModel(
        `Unsupported Rust field ${nested} (type: ${String(item.type)})`,
      );
    }

    function members(part: SchemaObject, owner: string, tagged: boolean, tag?: string) {
      const indent = tagged ? '        ' : '    ';
      const entries = standalone ? dtoFields(part, owner, request) : fields(part, owner);
      return entries
        .filter(([key]) => key !== tag)
        .map(([key, item]) => {
          const nested =
            owner +
            key
              .split('_')
              .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
              .join('');
          const field = rustField(snake(key));
          const optional = !part.required?.includes(key);
          const inner = nonNull(item, nested);
          const shape = inner ?? item;
          const legacyFalse = !request && !optional && item.const === false;
          let type = legacyFalse ? 'bool' : fieldType(shape, nested);
          borrowed ||= type.includes("'a");
          const attributes: string[] = [];
          if (key.includes('_') || field !== snake(key)) attributes.push(`rename = "${key}"`);
          // Large successful results share a tagged envelope with short error variants.
          if (tagged && shape.type === 'object' && (shape.required?.length ?? 0) > 1)
            type = `Box<${type}>`;
          if (!request && isRustObject(shape)) {
            if (optional) {
              requireJsonObject();
              type = `JsonObject<${type}>`;
            } else if (inner) {
              requireJsonObject();
              if (!declarations.includes(nullableObject)) declarations.push(nullableObject);
              attributes.push('deserialize_with = "nullable_object"');
            } else {
              if (!declarations.includes(requireObject)) declarations.push(requireObject);
              attributes.push('deserialize_with = "require_object"');
            }
          } else if (!request && !optional && (inner || type === '()')) {
            attributes.push('deserialize_with = "serde::Deserialize::deserialize"');
          } else if (legacyFalse) {
            if (!declarations.includes(requireFalse)) declarations.push(requireFalse);
            attributes.push('deserialize_with = "require_false"');
          }
          if (inner) type = `Option<${type}>`;
          if (optional) {
            if (!request) {
              if (!declarations.includes(deserializePresent)) declarations.push(deserializePresent);
              attributes.push('default', 'deserialize_with = "_deserialize_present"');
            }
            attributes.push('skip_serializing_if = "Option::is_none"');
            type = `Option<${type}>`;
          }
          const attribute = attributes.length
            ? `${indent}#[serde(${attributes.join(', ')})]\n`
            : '';
          return `${attribute}${indent}${tagged ? '' : 'pub(crate) '}${field}: ${type},`;
        });
    }

    const inner = nonNull(schema, name);
    const values = inner ? undefined : literalValues(schema, name);
    if (values && values[0] !== null) {
      emitLiterals(declarations, name, values);
      return name;
    }
    const parts = schema.anyOf ?? schema.oneOf;
    const stringChoice = standalone && parts !== undefined && patternedStrings(parts);
    if (inner || values || stringChoice || (!parts && !isRustObject(schema))) {
      if (!standalone)
        throw new UnsupportedRustModel(
          `Expected a closed Rust DTO with required fields at ${name}`,
        );
      const type = values
        ? '()'
        : element(stringChoice ? { type: 'string' } : schema, name + 'Value');
      borrowed = type.includes("'a");
      declarations.push(`pub(crate) type ${modelType()} = ${type};`);
    } else if (parts) {
      const branches = parts.map((part) => object(part, name));
      const tag = discriminator(branches, name);
      if (!standalone && !tag)
        throw new UnsupportedRustModel(`Unsupported Rust discriminator at ${name}`);
      const closed = branches.every((part) => part.additionalProperties === false);
      if (!closed && branches.some((part) => part.additionalProperties === false))
        throw new UnsupportedRustModel(
          `Unsupported mixed Rust additionalProperties policies at ${name}`,
        );
      const cases = branches.flatMap((part, index) => {
        const choices = tag?.branches[index];
        const fallback = 'Variant' + (index + 1);
        const owner =
          standalone && schema.oneOf ? name + (choices?.[0]?.variant ?? fallback) : name;
        const entries = members(part, owner, true, tag?.key);
        const body =
          entries.length === 0
            ? '{}'
            : entries.length === 1 && entries[0]?.includes('\n') === false
              ? `{ ${entries[0].trim().slice(0, -1)} }`
              : `{\n${entries.join('\n')}\n    }`;
        if (!choices) return [`    ${fallback} ${body},`];
        return choices.map(
          ({ wire, variant }) => `    #[serde(rename = ${wire})]\n    ${variant} ${body},`,
        );
      });
      const tagging = tag ? `tag = "${tag.key}"` : 'untagged';
      declarations.push(`#[derive(${derive})]
#[serde(${tagging}, rename_all_fields = "camelCase"${closed ? ', deny_unknown_fields' : ''})]
pub(crate) enum ${modelType()} {
${cases.join('\n')}
}`);
    } else {
      const entries = members(schema, name, false);
      declarations.push(`#[derive(${derive})]
#[serde(rename_all = "camelCase"${schema.additionalProperties === false ? ', deny_unknown_fields' : ''})]
pub(crate) struct ${modelType()} {
${entries.join('\n')}
}`);
    }
    return types.get(name) ?? name;
  }
  // A failed probe must not reserve names or leave partial declarations behind.
  function probe(...args: Parameters<typeof add>): void {
    rustModels({ standalone, preserveStringArrays }).add(...args);
  }
  return { add, probe, declarations, requireJsonObject, has: (name: string) => models.has(name) };
}
