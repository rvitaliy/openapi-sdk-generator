## Decisions

Fetch inspects own declared form properties. A record created in another realm has a different Object prototype. Keep arrays and class instances outside the supported shape. Reject isolated surrogate code units in form names during generation and values before Fetch converts them to replacement characters. Preserve valid pairs and the ES2022 runtime target.

Rust form builders delegate UTF-8 percent encoding and separators to form_urlencoded. They retain the existing declaration order after contract normalization. Avoid a new crate requirement for clients that use only query parameters. The portable and ureq profiles must retain reusable bytes and reqwest must work without enabling its optional form feature.

Use the strict validator on a logical value built directly from the typed form. A form does not need JSON wire bytes. JSON operations still reuse the serialized bytes for transport and preserve duplicate-key handling in responses. Keep validation errors free of instance values.
