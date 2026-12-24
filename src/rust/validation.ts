import type { Schema, SchemaObject } from '../core/model.ts';
import { pointer } from '../core/profile.ts';
import { literals, rustString } from './literals.ts';
import { rustModels } from './models.ts';

// Keep annotations out of the generated module. A property named "examples"
// or "default" is data and must remain in the schema.
const annotations = new Set([
  'title',
  'description',
  'default',
  'examples',
  'deprecated',
  'readOnly',
  'writeOnly',
]);

function wireSchema(schema: Schema, at: string): Schema {
  if (typeof schema === 'boolean') return schema;
  const result: SchemaObject = {};
  for (const [key, value] of Object.entries(schema)) {
    if (annotations.has(key)) continue;
    if (key === 'properties' && schema.properties) {
      result.properties = Object.fromEntries(
        Object.entries(schema.properties).map(([field, child]) => [
          field,
          wireSchema(child, pointer(at, field)),
        ]),
      );
    } else if (key === 'oneOf' || key === 'anyOf' || key === 'prefixItems') {
      result[key] = schema[key]!.map((part, i) => wireSchema(part, pointer(at + '/' + key, i)));
    } else if (key === 'items' || key === 'additionalProperties') {
      result[key] = wireSchema(schema[key]!, at + '/' + key);
    } else {
      // Reject precision loss before converting generator numbers to JSON.
      if (
        typeof value === 'number' &&
        (!Number.isSafeInteger(value) ||
          (/^(min|max)(Length|Items|Properties)$/u.test(key) && value < 0) ||
          (key === 'multipleOf' && value <= 0))
      )
        throw new Error(`Invalid Rust ${key} at ${at}`);
      Object.assign(result, { [key]: value });
    }
  }
  return result;
}

const compiler = `type _Schema = std::sync::LazyLock<Result<jsonschema::Validator, &'static str>>;

fn _compile_schema(source: &str) -> Result<jsonschema::Validator, &'static str> {
    let schema = serde_json::from_str(source).map_err(|_| "Invalid JSON schema")?;
    jsonschema::draft202012::options()
        .offline()
        .should_validate_formats(true)
        .should_ignore_unknown_formats(false)
        .build(&schema)
        .map_err(|_| "Unsupported JSON schema")
}`;

// Report only schema locations and keywords. The engine's full error can
// include the input, including credentials or other sensitive values.
const valueCheck = `fn _validate_value(schema: &_Schema, value: &serde_json::Value) -> Result<(), serde_json::Error> {
    use jsonschema::error::ValidationErrorKind;
    use serde::de::Error as _;
    let validator = schema.as_ref().map_err(serde_json::Error::custom)?;
    validator.validate(value).map_err(|error| {
        let mut message = format!("Invalid {} at #{}", error.kind().keyword(), error.schema_path());
        if let ValidationErrorKind::OneOfNotValid { context } | ValidationErrorKind::AnyOf { context } = error.kind() {
            for cause in context.iter().flatten().take(8) {
                message.push_str(&format!(", {} at #{}", cause.kind().keyword(), cause.schema_path()));
            }
        }
        serde_json::Error::custom(message)
    })
}`;

const jsonCheck = `fn _validate_json(schema: &_Schema, bytes: &[u8]) -> Result<(), serde_json::Error> {
    _validate_value(schema, &serde_json::from_slice(bytes)?)
}`;

const stringCheck = `fn _validate_string(schema: &_Schema, value: &str) -> Result<(), &'static str> {
    let validator = schema.as_ref().map_err(|_| "schema")?;
    let instance = serde_json::Value::String(value.to_owned());
    validator.validate(&instance).map_err(|error| {
        ["minLength", "maxLength", "pattern", "format", "enum", "const"]
            .iter().copied().find(|&key| key == error.kind().keyword()).unwrap_or("string")
    })
}`;

function hasStringEnumArray(schema: Schema | undefined): boolean {
  if (typeof schema !== 'object') return false;
  const { items } = schema;
  return (
    (typeof items === 'object' && items.type === 'string' && literals(items) !== undefined) ||
    hasStringEnumArray(items) ||
    hasStringEnumArray(schema.additionalProperties) ||
    Object.values(schema.properties ?? {}).some(hasStringEnumArray) ||
    (schema.oneOf ?? schema.anyOf ?? schema.prefixItems ?? []).some(hasStringEnumArray)
  );
}

export function rustValidation(strict: boolean) {
  const declarations: string[] = [];
  const schemas = new Map<string, string>();

  function register(schema: Schema, at: string, helper: string) {
    const source = JSON.stringify(wireSchema(schema, at));
    if (!schemas.size) declarations.push(compiler);
    if (!declarations.includes(helper)) declarations.push(helper);
    let id = schemas.get(source);
    if (!id) {
      id = '_SCHEMA_' + schemas.size;
      schemas.set(source, id);
      declarations.push(
        `static ${id}: _Schema = std::sync::LazyLock::new(|| _compile_schema(${rustString(source)}));`,
      );
    }
    return id;
  }

  function string(schema: SchemaObject, at: string) {
    const id = register(schema, at, stringCheck);
    return `_validate_string(&${id}, value)`;
  }

  function value(schema: Schema, name: string, input: string) {
    const id = register(schema, name, valueCheck);
    return `_validate_value(&${id}, ${input})`;
  }

  function json(schema: Schema, name: string, bytes: string) {
    const id = register(schema, name, valueCheck);
    if (!declarations.includes(jsonCheck)) declarations.push(jsonCheck);
    return `_validate_json(&${id}, ${bytes})`;
  }

  function response(
    schema: SchemaObject,
    name: string,
    decode: string,
    errorType: string,
    names?: Readonly<Record<string, string>>,
  ) {
    let check: string;
    if (strict) {
      check = json(schema, name, 'bytes');
    } else {
      // The released reqwest model exposes Vec<String> even for enum items.
      // Let Serde decode the literal type privately without changing that API.
      if (!hasStringEnumArray(schema)) return decode;
      const module = '_wire_' + declarations.length;
      const wire = rustModels({ standalone: true, wireStringArrays: true });
      const type = wire.add(name, schema, false, names);
      declarations.push(`mod ${module} {\n${wire.declarations.join('\n\n')}\n}`);
      check = `serde_json::from_slice::<${module}::${type}>(bytes)`;
    }
    return `${check}.map_err(${errorType}::Json).and_then(|_| ${decode})`;
  }
  return { strict, json, value, string, response, declarations };
}
