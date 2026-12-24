import type { Schema, SchemaObject } from '../core/model.ts';

// Unsupported wire shapes may fall back to raw HTTP errors. Configuration and
// identifier conflicts must still fail generation for every status.
export class UnsupportedRustModel extends Error {}

// JSON's \uXXXX, \b and \f escapes are not valid Rust escapes.
export function rustString(value: string) {
  if (!value.isWellFormed()) throw new Error('Invalid Unicode in Rust string literal');
  return (
    '"' +
    value.replaceAll(/[\p{Cc}\p{Cf}"\\]/gu, (char) => {
      if (char === '"' || char === '\\') return '\\' + char;
      return '\\u{' + char.codePointAt(0)!.toString(16) + '}';
    }) +
    '"'
  );
}

export function variantName(value: string) {
  // Encode the whole spelling so both the characters and their positions survive.
  if (/\P{ASCII}/u.test(value) || !/[A-Za-z0-9]/u.test(value)) {
    const points = Array.from(
      value,
      (char) => 'U' + char.codePointAt(0)!.toString(16).toUpperCase(),
    );
    return 'Value' + points.join('');
  }
  const name = value
    .split(/[^A-Za-z0-9]+/u)
    .map(
      (word) =>
        word.slice(0, 1).toUpperCase() +
        (word === word.toUpperCase() ? word.slice(1).toLowerCase() : word.slice(1)),
    )
    .join('');
  if (name === 'Self') return 'ValueSelf';
  return /^\d/u.test(name) ? 'V' + name : name;
}

export function literals(value: Schema | undefined): readonly unknown[] | undefined {
  if (typeof value !== 'object') return undefined;
  if (value.const !== undefined) return [value.const];
  if (value.enum !== undefined) return value.enum;
  const choices = value.anyOf ?? value.oneOf;
  if (choices?.every((part) => typeof part === 'object' && part.const !== undefined) === true)
    return choices.map((part) => (typeof part === 'object' ? part.const : undefined));
  return undefined;
}

// Overlap is checked separately. A pattern branch keeps the set of strings
// open, so a finite Rust enum cannot represent this union.
export function patternedStrings(branches: readonly Schema[]): boolean {
  let pattern = false;
  for (const branch of branches) {
    if (typeof branch !== 'object') return false;
    const values = literals(branch);
    if (values) {
      if (!values.every((value) => typeof value === 'string')) return false;
    } else if (branch.type === 'string' && branch.pattern !== undefined) {
      pattern = true;
    } else return false;
  }
  return pattern;
}

export function literalValues(schema: SchemaObject, name: string) {
  const values = literals(schema);
  if (!values) return undefined;
  if (
    !values.length ||
    new Set(values).size !== values.length ||
    (schema.const !== undefined && schema.enum !== undefined)
  )
    throw new Error(`Invalid Rust enum or const at ${name}`);
  const types = typeof schema.type === 'string' ? [schema.type] : schema.type;
  for (const value of values) {
    const type = value === null ? 'null' : typeof value;
    if (
      (types !== undefined &&
        !types.some(
          (declared) => declared === type || (declared === 'integer' && type === 'number'),
        )) ||
      (type === 'number' && !Number.isSafeInteger(value)) ||
      !['number', 'string', 'boolean', 'null'].includes(type) ||
      typeof value !== typeof values[0]
    )
      throw new UnsupportedRustModel(
        `Unsupported Rust enum or const value ${JSON.stringify(value)} at ${name}`,
      );
  }
  return values;
}

export function variants(values: readonly unknown[], name: string, seen = new Set<string>()) {
  return values.map((value) => {
    const variant =
      typeof value === 'number' && value < 0 ? 'Negative' + -value : variantName(String(value));
    if (seen.has(variant)) throw new Error(`Conflicting Rust variant ${name}::${variant}`);
    seen.add(variant);
    const wire = typeof value === 'string' ? rustString(value) : String(value);
    return { wire, variant };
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

        impl std::convert::AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                match self { $(Self::$variant => $wire,)+ }
            }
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

// Serde's enum representation is string-based. Integer and boolean literals
// need the original primitive on the wire, in both directions.
const scalarEnum = `macro_rules! scalar_enum {
    ($name:ident, $ty:ty { $($variant:ident => $wire:literal,)+ }) => {
        #[derive(Clone, Copy, PartialEq, Eq)]
        pub(crate) enum $name { $($variant,)+ }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, output: S) -> Result<S::Ok, S::Error> {
                let value: $ty = match self { $(Self::$variant => $wire,)+ };
                serde::Serialize::serialize(&value, output)
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
                let value = <$ty as serde::Deserialize>::deserialize(input)?;
                $(if value == $wire { return Ok(Self::$variant); })+
                Err(serde::de::Error::custom("unexpected scalar literal"))
            }
        }
    };
}`;

export function emitLiterals(declarations: string[], name: string, values: readonly unknown[]) {
  const strings = typeof values[0] === 'string';
  const helper = strings ? stringEnum : scalarEnum;
  if (!declarations.includes(helper)) declarations.push(helper);
  const cases = variants(values, name).map(({ wire, variant }) => `    ${variant} => ${wire},`);
  const scalar = typeof values[0] === 'boolean' ? 'bool' : 'i64';
  const header = strings ? `string_enum! { ${name}` : `scalar_enum! { ${name}, ${scalar}`;
  declarations.push(`${header} {
${cases.join('\n')}
} }`);
}
