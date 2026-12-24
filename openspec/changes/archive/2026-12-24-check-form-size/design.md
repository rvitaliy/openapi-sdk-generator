## Decision

Carry the projected form bounds alongside the field list, including for referenced schemas. Count only pairs appended to the body. An empty string contributes one field. An omitted or undeclared field contributes none. Check before request hooks, without embedding a full validator in the raw client.
