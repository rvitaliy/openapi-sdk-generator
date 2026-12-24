## Decisions

Check a finite set of literal values against the other branch's Unicode pattern during generation, independent of branch order. A non-match proves exclusion. Reject overlaps conservatively and keep the existing rejection of two arbitrary patterns. This check makes no claim that the two regular expression engines accept identical languages.

Use the existing string representation for a union that includes an open string branch. Preserve the alternatives in the validation schema, including references resolved before the check. Shape mode checks the JSON type. Strict mode delegates validation of the whole union to jsonschema. Keep nullable wrappers outside the string alternatives.

## Verification

Exercise references, reversed branches, duplicate matches and nullability. Compare a synthetic strict response corpus with Ajv and test generated request builders. Check generation and compilation for all standalone transports.
