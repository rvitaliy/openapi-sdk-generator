// SDK-SCN-017, SDK-SCN-018, SDK-SCN-019, SDK-SCN-020
#[path = "../../../.local/rust-portable/mod.rs"]
mod api;
mod form;

use api::{
    OutcomeDecodeError, PrepareError, RawResponse, ReadSummaryOutcome as Summary,
    SearchCatalogOutcome, SearchCatalogRequest, SendBatchHeaders, SendBatchOutcome as Batch,
    SendBatchRequest, SendBatchRequestEventsItem as Event, SendBatchRequestVersion,
};
use serde_json::{Value, json};

#[test]
fn encode_query_without_an_http_client() {
    let get = api::list_instruments(api::ListInstrumentsQuery {
        filter: "a +&/☃",
        cursor: Some("%#"),
    })
    .unwrap();
    assert_eq!(get.method, "GET");
    assert_eq!(
        get.path,
        "/.well-known/instruments.json?cursor=%25%23&filter=a+%2B%26%2F%E2%98%83"
    );
    assert!(get.body.is_none());
    assert!(get.headers.is_empty());
}

#[test]
fn prepare_once_and_retry_after_dropping_the_input() {
    let prepared = {
        let label = String::from("first");
        let body = SendBatchRequest {
            version: SendBatchRequestVersion::V1,
            session: (),
            elapsed_ms: 2_592_000_000,
            samples: &[0, u32::MAX],
            events: &[
                Event::Open { label: None },
                Event::Close {
                    label: Some(&label),
                },
                Event::Sample { count: u32::MAX },
            ],
        };
        let build = |value| {
            api::send_batch(
                &body,
                SendBatchHeaders {
                    x_trace: Some(value),
                },
            )
        };
        assert!(matches!(
            build("bad\r\nvalue"),
            Err(PrepareError::InvalidHeader("x-trace"))
        ));
        build("trace").unwrap()
    };
    assert_eq!(prepared.method, "POST");
    assert_eq!(prepared.path, "/batches");
    assert_eq!(prepared.headers, [("x-trace", "trace".to_owned())]);
    let bytes = prepared.body.as_deref().unwrap();
    let mut attempts = Vec::new();
    let mut send = |status| {
        attempts.push(prepared.body.as_deref().unwrap().to_vec());
        api::decode_send_batch(status, b"")
    };
    assert!(matches!(send(503), Err(OutcomeDecodeError::Status(503))));
    assert!(matches!(send(202), Ok(Batch::Status202)));
    assert_eq!(attempts[0], attempts[1]);
    assert_eq!(
        serde_json::from_slice::<Value>(bytes).unwrap(),
        json!({
            "version": 1,
            "session": null,
            "elapsed_ms": 2_592_000_000_u32,
            "samples": [0, u32::MAX],
            "events": [
                {"event":"open", "label":null},
                {"event":"close", "label":"first"},
                {"event":"sample", "count":u32::MAX}
            ]
        })
    );
}

#[test]
fn numeric_literals_reject_strings_and_undeclared_values() {
    let decode = serde_json::from_str::<SendBatchRequestVersion>;
    assert!(matches!(decode("1"), Ok(SendBatchRequestVersion::V1)));
    for invalid in ["2", "1.5", r#""1""#, "true", "null"] {
        assert!(decode(invalid).is_err());
    }
}

#[test]
fn keep_raw_gateway_responses_and_decode_documented_errors() {
    assert!(matches!(
        api::decode_send_batch(204, b""),
        Ok(Batch::Status204)
    ));
    assert!(matches!(
        api::decode_send_batch(202, b"null"),
        Err(OutcomeDecodeError::UnexpectedBody(202))
    ));
    let mut raw = RawResponse {
        status: 409,
        headers: &[("Retry-After", b"30")],
        bytes: br#"{"error":"duplicate"}"#,
    };
    assert!(
        matches!(api::decode_send_batch_outcome(&raw), Ok(Batch::Status409(body)) if body.error == "duplicate")
    );
    assert!(matches!(
        api::decode_send_batch(409, raw.bytes),
        Err(OutcomeDecodeError::Status(409))
    ));
    for bytes in [b"".as_slice(), b"{", br#"{"error":false}"#] {
        raw.bytes = bytes;
        assert!(matches!(
            api::decode_send_batch_outcome(&raw),
            Err(OutcomeDecodeError::Json(_))
        ));
        assert_eq!(raw.status, 409);
        assert_eq!(raw.bytes, bytes);
        assert_eq!(raw.header("retry-after"), Some(b"30".as_slice()));
    }
}

#[test]
fn distinguish_missing_null_and_present_fields_and_check_integer_overflow() {
    let mut wire = json!({"ok":true,"count":null,"sizes":{"all":u64::MAX}});
    for expected in [None, Some(None), Some(Some("ready".to_owned()))] {
        if let Some(value) = &expected {
            wire["label"] = json!(value);
        }
        let Summary::Status200(summary) =
            api::decode_read_summary(200, &serde_json::to_vec(&wire).unwrap()).unwrap()
        else {
            panic!()
        };
        assert_eq!(summary.count, None);
        assert_eq!(summary.label, expected);
        assert_eq!(summary.sizes["all"], u64::MAX);
        assert_eq!(serde_json::to_value(summary).unwrap(), wire);
    }
    for invalid in [
        r#"{"ok":false,"sizes":{},"count":0}"#,
        r#"{"ok":true,"sizes":{}}"#,
        r#"{"ok":true,"sizes":{},"count":0,"note":null}"#,
        r#"{"ok":true,"sizes":{"a":-1},"count":null}"#,
        r#"{"ok":true,"sizes":{"a":18446744073709551616},"count":null}"#,
        r#"{"ok":true,"sizes":{},"count":2147483648}"#,
    ] {
        assert!(
            matches!(
                api::decode_read_summary(200, invalid.as_bytes()),
                Err(OutcomeDecodeError::Json(_))
            ),
            "accepted {invalid}"
        );
    }
}

#[test]
fn distinguish_empty_objects_json_null_and_absent_bodies() {
    assert!(matches!(
        api::decode_read_summary(201, b"{}"),
        Ok(Summary::Status201(_))
    ));
    assert!(matches!(
        api::decode_read_summary(202, b"null"),
        Ok(Summary::Status202(()))
    ));
    assert!(matches!(
        api::decode_read_summary(204, b""),
        Ok(Summary::Status204)
    ));
    for (status, invalid) in [
        (201, "null"),
        (201, "[]"),
        (201, r#"{"extra":1}"#),
        (202, ""),
        (202, "{}"),
        (204, "null"),
    ] {
        assert!(api::decode_read_summary(status, invalid.as_bytes()).is_err());
    }
}

#[test]
fn encode_untagged_alternatives_and_inspect_redirects_and_text() {
    for (body, expected) in [
        (
            SearchCatalogRequest::Variant1 { name: "north" },
            json!({"name":"north"}),
        ),
        (
            SearchCatalogRequest::Variant2 { index: 2 },
            json!({"index":2}),
        ),
    ] {
        let request = api::search_catalog(&body).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&request.body.unwrap()).unwrap(),
            expected
        );
    }
    let raw = RawResponse {
        status: 303,
        headers: &[("Location", b"/results/1")],
        bytes: b"",
    };
    assert!(matches!(
        api::decode_search_catalog_outcome(&raw),
        Ok(SearchCatalogOutcome::Status303)
    ));
    assert_eq!(raw.header("location"), Some(b"/results/1".as_slice()));
    assert_eq!(raw.header("missing"), None);
    let error = RawResponse {
        status: 400,
        headers: &[],
        bytes: b"<p>invalid</p>",
    };
    assert!(
        matches!(api::decode_search_catalog_outcome(&error), Ok(SearchCatalogOutcome::Status400(text)) if text == "<p>invalid</p>")
    );
    assert_eq!(api::decode_read_health(200, b"ok\n").unwrap(), "ok\n");
    assert!(matches!(
        api::decode_read_health(200, b"ok"),
        Err(OutcomeDecodeError::UnexpectedText(200))
    ));
    assert!(matches!(
        api::decode_read_health(200, &[0xff]),
        Err(OutcomeDecodeError::Text(_))
    ));
}

// SDK-SCN-033
#[test]
fn distinguish_an_empty_form_field_from_an_absent_one() {
    for (scope, suffix) in [(None, ""), (Some(""), "&scope=")] {
        let body = api::ExchangeCodeRequest {
            scope,
            ..form::request()
        };
        let request = api::exchange_code(&body, form::query()).unwrap();
        assert_eq!(request.method, "POST");
        assert_eq!(request.path, "/token?region=a+%2Bb");
        assert_eq!(
            request.headers,
            [("content-type", form::CONTENT_TYPE.to_owned())]
        );
        assert_eq!(
            request.body.unwrap(),
            format!("{}{suffix}", form::BODY).as_bytes()
        );
    }
}
