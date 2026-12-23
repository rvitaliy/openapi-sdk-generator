import { isDeepStrictEqual } from 'node:util';
import type { Schema, SchemaObject } from '../core/model.ts';

export function object(schema: Schema | undefined, at: string): SchemaObject {
  if (schema === undefined || typeof schema === 'boolean')
    throw new Error(`Expected an inline Rust schema at ${at}`);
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
    throw new Error(`Expected a closed Rust DTO with required fields at ${at}`);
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

export function variantName(value: string) {
  return value
    .split('_')
    .map((word) => word.slice(0, 1) + word.slice(1).toLowerCase())
    .join('');
}

function variants(values: readonly unknown[], name: string) {
  const seen = new Set<string>();
  return values.map((value) => {
    if (typeof value !== 'string' || /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u.test(value) === false)
      throw new Error(`Unsupported Rust enum value in ${name}`);
    const variant = variantName(value);
    if (seen.has(variant) === true || variant === 'Self')
      throw new Error(`Invalid Rust variant ${name}::${variant}`);
    seen.add(variant);
    return { value, variant };
  });
}

// A derived unit enum also accepts {"WIRE_NAME":null}. Literal fields and
// rejection codes must be JSON strings, even inside untagged result wrappers.
const stringEnum = `macro_rules! string_enum {
    ($name:ident { $($variant:ident => $wire:literal,)+ }) => {
        #[derive(Clone, Copy, serde::Serialize, PartialEq, Eq)]
        pub(crate) enum $name {
            $(#[serde(rename = $wire)] $variant,)+
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
                match <String as serde::Deserialize>::deserialize(input)?.as_str() {
                    $($wire => Ok(Self::$variant),)+
                    _ => Err(serde::de::Error::custom("unexpected string literal")),
                }
            }
        }
    };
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
export function rustModels() {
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
    const literals =
      schema.enum ??
      (schema.const !== undefined
        ? [schema.const]
        : schema.anyOf?.every((part) => object(part, name).const !== undefined) === true
          ? schema.anyOf.map((part) => object(part, name).const)
          : undefined);
    // A numeric-only request must not declare an unused Rust lifetime.
    const modelType = (members: string[]) => {
      const type =
        request && members.some((member) => member.includes("'a")) ? name + "<'a>" : name;
      types.set(name, type);
      return type;
    };
    if (models.has(name) === true) {
      if (isDeepStrictEqual(models.get(name), entry) === false)
        throw new Error(`Conflicting Rust DTO ${name}`);
      return types.get(name) ?? name;
    }
    models.set(name, entry);
    if (literals !== undefined) {
      if (declarations.includes(stringEnum) === false) declarations.push(stringEnum);
      const cases = variants(literals, name).map(
        ({ value, variant }) => `    ${variant} => "${value}",`,
      );
      declarations.push(`string_enum! { ${name} {
${cases.join('\n')}
} }`);
      return name;
    }
    const derive = request === true ? 'serde::Serialize' : 'serde::Deserialize, serde::Serialize';

    function fieldType(key: string, item: SchemaObject): string {
      const nested = name + key.slice(0, 1).toUpperCase() + key.slice(1);
      if (
        item.type === 'object' ||
        item.anyOf !== undefined ||
        item.enum !== undefined ||
        typeof item.const === 'string'
      ) {
        return add(names[nested] ?? nested, item, request, names);
      }
      if (item.const !== undefined && item.const !== false)
        throw new Error(`Unsupported Rust constant ${nested}`);
      if (item.type === 'string') return request === true ? "&'a str" : 'String';
      if (
        item.type === 'integer' &&
        item.minimum !== undefined &&
        item.minimum >= -2147483648 &&
        item.maximum !== undefined &&
        item.maximum <= 2147483647
      )
        return 'i32';
      if (item.type === 'boolean') return 'bool';
      if (item.type === 'null' && request === false) return '()';
      if (item.type === 'array') {
        function element(value: Schema | undefined, model: string) {
          const itemSchema = object(value, model);
          if (itemSchema.type !== 'object' || request === true)
            throw new Error(`Unsupported Rust array element ${model}`);
          requireJsonObject();
          return `JsonObject<${add(names[model] ?? model, itemSchema, false, names)}>`;
        }

        const prefix = item.prefixItems;
        if (prefix !== undefined) {
          if (
            prefix.length === 0 ||
            prefix.length > 16 || // Serde implements tuples up to arity 16.
            item.items !== false ||
            item.minItems !== prefix.length ||
            item.maxItems !== prefix.length
          )
            throw new Error(`Expected a fixed Rust tuple at ${nested}`);
          const types = prefix.map((part, index) => element(part, nested + index));
          return `(${types.join(', ')}${types.length === 1 ? ',' : ''})`;
        }
        if (object(item.items, nested).type === 'string')
          return request === true ? "&'a [String]" : 'Vec<String>';
        return `Vec<${element(item.items, nested + 'Item')}>`;
      }
      throw new Error(`Unsupported Rust field ${name}.${key}`);
    }

    function member(key: string, item: SchemaObject, indent: string, tagged: boolean) {
      const parts = item.anyOf?.map((part) => object(part, name));
      const nullable = parts?.length === 2 && parts.some((part) => part.type === 'null') === true;
      const inner = nullable === true ? parts.find((part) => part.type !== 'null') : item;
      if (inner === undefined) throw new Error(`Unsupported Rust nullable field ${name}.${key}`);
      let field = fieldType(key, inner);
      // Large successful results share a tagged envelope with short error variants.
      if (tagged === true && inner.type === 'object' && (inner.required?.length ?? 0) > 1)
        field = `Box<${field}>`;
      if (nullable === true) field = `Option<${field}>`;
      let attribute = '';
      if (request === false && (nullable === true || item.type === 'null'))
        attribute = `${indent}#[serde(deserialize_with = "serde::Deserialize::deserialize")]\n`;
      if (request === false && inner.type === 'object') {
        if (declarations.includes(requireObject) === false) declarations.push(requireObject);
        if (nullable === true) {
          requireJsonObject();
          if (declarations.includes(nullableObject) === false) declarations.push(nullableObject);
        }
        const decoder = nullable === true ? 'nullable_object' : 'require_object';
        attribute = `${indent}#[serde(deserialize_with = "${decoder}")]\n`;
      }
      if (item.const === false) {
        if (request === true) throw new Error(`Unsupported Rust request constant ${name}.${key}`);
        if (declarations.includes(requireFalse) === false) declarations.push(requireFalse);
        attribute = `${indent}#[serde(deserialize_with = "require_false")]\n`;
      }
      return `${attribute}${indent}${tagged === true ? '' : 'pub(crate) '}${rustIdentifier(snake(key))}: ${field},`;
    }

    if (schema.anyOf !== undefined) {
      const branches = schema.anyOf.map((part) => object(part, name));
      const discriminator =
        branches.every((part) => part.properties?.kind !== undefined) === true ? 'kind' : 'status';
      const tags = variants(
        branches.map((part) => object(part.properties?.[discriminator], name).const),
        name,
      );
      const cases = branches.map((part, index) => {
        const tag = tags[index];
        if (tag === undefined) throw new Error(`Missing Rust tag in ${name}`);
        const header = `    #[serde(rename = "${tag.value}")]\n    ${tag.variant}`;
        const members = fields(part, name)
          .filter(([key]) => key !== discriminator)
          .map(([key, item]) => member(key, item, '        ', true));
        if (members.length === 0) return `${header} {},`;
        if (members.length === 1 && members[0]?.includes('\n') === false)
          return `${header} { ${members[0]?.trim().slice(0, -1)} },`;
        return `${header} {\n${members.join('\n')}\n    },`;
      });
      declarations.push(`#[derive(${derive})]
#[serde(tag = "${discriminator}", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(crate) enum ${modelType(cases)} {
${cases.join('\n')}
}`);
    } else {
      const members = fields(schema, name).map(([key, item]) => member(key, item, '    ', false));
      declarations.push(`#[derive(${derive})]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ${modelType(members)} {
${members.join('\n')}
}`);
    }
    return types.get(name) ?? name;
  }
  return { add, declarations, requireJsonObject, has: (name: string) => models.has(name) };
}
