export type SchemaType = 'object' | 'array' | 'integer' | 'number' | 'string' | 'boolean' | 'null';

export type Schema = boolean | SchemaObject;

export type SchemaObject = {
  $ref?: string;
  title?: string;
  description?: string;
  default?: unknown;
  examples?: readonly unknown[];
  deprecated?: boolean;
  type?: SchemaType | readonly SchemaType[];
  nullable?: boolean;
  const?: unknown;
  enum?: readonly unknown[];
  properties?: SchemaComponents;
  patternProperties?: SchemaComponents;
  $defs?: SchemaComponents;
  dependentSchemas?: SchemaComponents;
  required?: readonly string[];
  allOf?: readonly Schema[];
  anyOf?: readonly Schema[];
  oneOf?: readonly Schema[];
  not?: Schema;
  additionalProperties?: Schema;
  items?: Schema;
  prefixItems?: readonly Schema[];
  minProperties?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  uniqueItems?: boolean;
  maxProperties?: number;
  minItems?: number;
  maxItems?: number;
  contains?: Schema;
  propertyNames?: Schema;
  if?: Schema;
  then?: Schema;
  else?: Schema;
  unevaluatedItems?: Schema;
  unevaluatedProperties?: Schema;
  readOnly?: boolean;
  writeOnly?: boolean;
};

export type SchemaComponents = Readonly<Record<string, Schema>>;

export type OpenApiDocument = Readonly<{
  openapi?: string;
  paths: Record<string, unknown>;
  components?: Record<string, unknown>;
}>;

export type ParameterLocation = 'path' | 'query' | 'header';
export type Parameter = Readonly<{
  name: string;
  in: ParameterLocation;
  required: boolean;
  schema: Schema;
}>;

export type RequestBody = Pick<Parameter, 'required' | 'schema'> & {
  readonly form?: {
    readonly fields: readonly Pick<Parameter, 'name' | 'required'>[];
    readonly minProperties: number;
    readonly maxProperties: number;
  };
};
export type StreamEvent = Readonly<{ name: string; pointer: string }>;
export type Representation = Readonly<{
  kind: 'binary' | 'stream' | 'json' | 'text' | 'empty';
  mediaType?: string;
  events?: readonly StreamEvent[];
  validation?: { readonly pointer: string; readonly schema: Schema };
}>;
export type StatusResponse = Readonly<{
  status: string;
  representations: readonly Representation[];
}>;
export type Operation = Readonly<{
  id: string;
  path: string;
  method: string;
  parameters: readonly Parameter[];
  requestBody?: RequestBody;
  responses: readonly StatusResponse[];
}>;

export type Integration = 'tanstack-query' | 'msw';
