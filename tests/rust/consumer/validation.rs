// SDK-SCN-023, SDK-SCN-024, SDK-SCN-025. Run the same assertions with every standalone transport.
#[cfg(feature = "http")]
#[path = "../../../.local/rust-validation/reqwest/mod.rs"]
mod api;
#[cfg(all(not(feature = "http"), feature = "sync-http"))]
#[path = "../../../.local/rust-validation/ureq/mod.rs"]
mod api;
#[cfg(not(any(feature = "http", feature = "sync-http")))]
#[path = "../../../.local/rust-validation/portable/mod.rs"]
mod api;

use api::{
    DecodeError, OutcomeDecodeError, PrepareError, RawResponse, SendSamplesHeaders,
    SendSamplesOutcome, SendSamplesQuery, SendSamplesRequest,
    SendSamplesRequestDetailsItem as Detail, SendSamplesRequestMarkersItem as Marker,
};

#[test]
fn match_json_schema_on_success_and_typed_error_responses() {
    let cases: Vec<(String, bool)> =
        serde_json::from_str(include_str!("../../../.local/rust-validation/cases.json")).unwrap();
    assert!(cases.iter().any(|(_, expected)| *expected));
    assert!(cases.iter().any(|(_, expected)| !*expected));
    for (wire, expected) in cases {
        let bytes = wire.as_bytes();
        assert_eq!(
            api::decode_send_samples(200, bytes).is_ok(),
            expected,
            "{wire}"
        );
        let raw = RawResponse {
            status: 409,
            headers: &[],
            bytes,
        };
        assert_eq!(
            matches!(
                api::decode_send_samples_outcome(&raw),
                Ok(SendSamplesOutcome::Status409(_))
            ),
            expected,
            "{wire}"
        );
    }
    // A JSON Value intermediary alone would silently coalesce duplicate keys.
    let duplicate = br#"{"count":1,"count":2,"title":"ok","details":[],"markers":[],"sizes":{"a":1},"samples":[0],"elapsed_ms":1}"#;
    assert!(api::decode_send_samples(200, duplicate).is_err());
    let large = br#"{"count":null,"title":"ok","details":[],"markers":[],"sizes":{"a":18446744073709551615},"samples":[0],"elapsed_ms":1}"#;
    assert_eq!(
        api::decode_send_samples(200, large).unwrap().sizes["a"],
        u64::MAX
    );
}

#[test]
fn fail_closed_on_repeated_use_of_an_uncompilable_schema() {
    let raw = RawResponse {
        status: 400,
        headers: &[],
        bytes: br#"{"probe":"b"}"#,
    };
    for _ in 0..2 {
        assert!(matches!(
            api::decode_send_samples_outcome(&raw),
            Err(OutcomeDecodeError::Json(error)) if error.to_string().contains("schema")
        ));
    }
}

#[test]
fn check_pattern_and_format_in_text_errors() {
    for (text, valid) in [
        ("https://EXAMPLE.invalid/a%20b", true),
        ("http://example.invalid", false),
        ("https://example.invalid/a b", false),
    ] {
        let raw = RawResponse {
            status: 410,
            headers: &[],
            bytes: text.as_bytes(),
        };
        match api::decode_send_samples_outcome(&raw) {
            Ok(SendSamplesOutcome::Status410(actual)) if valid => assert_eq!(actual, text),
            Err(OutcomeDecodeError::UnexpectedText(410)) if !valid => (),
            _ => panic!("unexpected replacement URI outcome for {text}"),
        }
    }
}

#[test]
fn count_unicode_scalars_in_text_errors() {
    for (text, valid) in [("", false), ("🌒🌕", true), ("🌒🌕🌘", false)] {
        let raw = RawResponse {
            status: 422,
            headers: &[],
            bytes: text.as_bytes(),
        };
        match api::decode_send_samples_outcome(&raw) {
            Ok(SendSamplesOutcome::Status422(actual)) if valid => assert_eq!(actual, text),
            Err(OutcomeDecodeError::UnexpectedText(422)) if !valid => (),
            _ => panic!("unexpected text outcome"),
        }
    }
}

fn prepare(
    body: &SendSamplesRequest<'_>,
    channel: &str,
    headers: SendSamplesHeaders<'_>,
) -> Result<Vec<u8>, PrepareError> {
    let query = SendSamplesQuery { channel };
    #[cfg(feature = "http")]
    {
        let client = reqwest::Client::new();
        let base = reqwest::Url::parse("https://example.invalid").unwrap();
        let request = api::send_samples(&client, &base, body, headers, query)?
            .build()
            .unwrap();
        assert_eq!(request.headers()["content-type"], "application/json");
        assert!(request.headers()["x-mode"].is_sensitive());
        Ok(request.body().unwrap().as_bytes().unwrap().to_vec())
    }
    #[cfg(not(feature = "http"))]
    {
        Ok(api::send_samples(body, headers, query)?.body.unwrap())
    }
}

const DETAIL: Detail<'static> = Detail {
    contact: None,
    selector: "ST-42",
    day: "2024-02-29",
    timestamp: "2024-02-29T23:59:59.123+05:30",
    source: "https://example.invalid/a%20b",
    id: "01234567-89AB-CDEF-0123-456789ABCDEF",
    code: "A_-🌒1",
    price: "cost $12 each",
    label: "start here",
    echo: "Ång-Ång",
};
const HEADERS: SendSamplesHeaders<'static> = SendSamplesHeaders {
    x_mode: Some("latest"),
    x_date: Some("2024-02-29"),
    x_probe: None,
};

fn sample<'a>(details: &'a [Detail<'a>]) -> SendSamplesRequest<'a> {
    SendSamplesRequest {
        details,
        count: Some(100),
        elapsed_ms: 2_592_000_000,
        title: "🌒a",
        markers: &[Marker::Start { value: 1 }, Marker::Stop { value: 5 }],
        sizes: [("north".into(), 1)].into(),
        samples: &[-4, 0, 4],
    }
}

#[test]
fn preserve_wire_values_during_validation() {
    let valid = sample(&[DETAIL]);
    let wire = prepare(&valid, "🌒", HEADERS).unwrap();
    assert_eq!(wire, serde_json::to_vec(&valid).unwrap());
    let response = api::decode_send_samples(200, &wire).unwrap();
    let decoded = &response.details[0].0;
    assert_eq!(decoded.contact, None);
    assert_eq!(decoded.timestamp, DETAIL.timestamp);
    assert_eq!(decoded.id, DETAIL.id);
    assert_eq!(decoded.source, DETAIL.source);
    assert_eq!(decoded.echo, DETAIL.echo);
}

// SDK-SCN-030
#[test]
fn validate_pattern_and_literal_choices_in_both_directions() {
    for selector in ["ST-1", "nearest", "automatic", "ST-x"] {
        let details = [Detail { selector, ..DETAIL }];
        let body = sample(&details);
        let result = prepare(&body, "a", HEADERS);
        if selector == "ST-x" {
            assert!(
                matches!(result, Err(PrepareError::Json(error)) if error.to_string().contains("oneOf"))
            );
        } else {
            let decoded = api::decode_send_samples(200, &result.unwrap()).unwrap();
            assert_eq!(decoded.details[0].0.selector, selector);
        }
    }
}

#[test]
fn check_parameters_before_handing_the_request_to_the_caller() {
    let valid = sample(&[DETAIL]);
    let headers = HEADERS;
    assert!(matches!(
        prepare(&valid, "", headers),
        Err(PrepareError::InvalidParameter("channel", "minLength"))
    ));
    assert!(matches!(
        prepare(&valid, "north", headers),
        Err(PrepareError::InvalidParameter("channel", "maxLength"))
    ));
    assert!(matches!(
        prepare(
            &valid,
            "a",
            SendSamplesHeaders {
                x_mode: Some("private"),
                ..headers
            }
        ),
        Err(PrepareError::InvalidParameter("x-mode", "enum"))
    ));
    assert!(matches!(
        prepare(&valid, "a1", headers),
        Err(PrepareError::InvalidParameter("channel", "pattern"))
    ));
    assert!(matches!(
        prepare(
            &valid,
            "a",
            SendSamplesHeaders {
                x_date: Some("2023-02-29"),
                ..headers
            }
        ),
        Err(PrepareError::InvalidParameter("x-date", "format"))
    ));
    assert!(matches!(
        prepare(
            &valid,
            "a",
            SendSamplesHeaders {
                x_probe: Some("b"),
                ..headers
            }
        ),
        Err(PrepareError::InvalidParameter("x-probe", "schema"))
    ));
}

#[test]
fn redact_invalid_values_in_request_and_response_errors() {
    let body = sample(&[Detail {
        echo: "Private-Input",
        ..DETAIL
    }]);
    let rejected = serde_json::to_vec(&body).unwrap();
    let Err(PrepareError::Json(request_error)) = prepare(&body, "a", HEADERS) else {
        panic!("expected request validation error");
    };
    let Err(DecodeError::Json(response_error)) = api::decode_send_samples(200, &rejected) else {
        panic!("expected response validation error");
    };
    for error in [request_error, response_error] {
        assert!(error.to_string().contains("pattern"));
        assert!(!error.to_string().contains("Private-Input"));
        assert!(!format!("{error:?}").contains("Private-Input"));
    }
}

#[test]
fn check_body_before_handing_the_request_to_the_caller() {
    let mut body = sample(&[DETAIL]);
    let reject = |dto: &SendSamplesRequest<'_>, keyword: &str| {
        assert!(
            matches!(prepare(dto, "a", HEADERS), Err(PrepareError::Json(error)) if error.to_string().contains(keyword)),
            "expected {keyword}"
        );
    };
    let bad_code = [Detail {
        code: "bad",
        ..DETAIL
    }];
    body.details = &bad_code;
    reject(&body, "pattern");
    let bad_contact = [Detail {
        contact: Some("bad"),
        ..DETAIL
    }];
    body.details = &bad_contact;
    reject(&body, "format");
    // Applying a UTC offset cannot make an invalid local clock valid.
    let bad_time = [Detail {
        timestamp: "2024-01-01T24:59:30+01",
        ..DETAIL
    }];
    body.details = &bad_time;
    reject(&body, "format");
    body.details = &[];
    body.count = Some(-1);
    reject(&body, "minimum");
    body.count = None;
    body.elapsed_ms = 2_592_000_001;
    reject(&body, "maximum");
    body.elapsed_ms = 0;
    body.samples = &[];
    reject(&body, "minItems");
    body.samples = &[0, 0];
    reject(&body, "uniqueItems");
    body.samples = &[2];
    body.markers = &[Marker::Start { value: 2 }];
    reject(&body, "maximum");
    body.markers = &[Marker::Stop { value: 2 }];
    body.title = "too long";
    reject(&body, "maxLength");
}
