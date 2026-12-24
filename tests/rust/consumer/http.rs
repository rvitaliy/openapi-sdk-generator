// SDK-SCN-017
#[path = "../../../.local/rust-reqwest/mod.rs"]
mod api;
mod form;

use api::{DecodeError, ListInstrumentsQuery, ListInstrumentsResponseInstrumentsItemUse as Usage};
use reqwest::{Client, Method, Url, redirect::Policy};
use serde_json::{Value, json};

#[test]
fn keep_the_origin_and_encode_each_query_value_once() {
    let client = Client::builder().redirect(Policy::none()).build().unwrap();
    let base = Url::parse("https://example.invalid:8443/prefix?old=gone#stale").unwrap();
    let build = |cursor| {
        let query = ListInstrumentsQuery {
            filter: "a +&/☃",
            cursor,
        };
        api::list_instruments(&client, &base, query)
            .build()
            .unwrap()
    };
    let get = build(None);
    assert_eq!(get.method(), Method::GET);
    assert_eq!(
        get.url().as_str(),
        "https://example.invalid:8443/.well-known/instruments.json?filter=a+%2B%26%2F%E2%98%83"
    );
    assert_eq!(
        build(Some("%#")).url().query(),
        Some("cursor=%25%23&filter=a+%2B%26%2F%E2%98%83")
    );
    assert_eq!(base.fragment(), Some("stale"));
}

#[test]
fn round_trip_keywords_and_literals_in_nested_objects() {
    let mut wire = json!({"instruments": [
        {"use":"sig","station_id":"one","mode":"1v1"},
        {"use":"Google","station_id":"two","mode":"session_start"}
    ]});
    let decode =
        |value: &Value| api::decode_list_instruments(200, &serde_json::to_vec(value).unwrap());
    let response = decode(&wire).unwrap();
    assert!(matches!(response.instruments[0].0.use_, Usage::Sig));
    assert!(matches!(response.instruments[1].0.use_, Usage::Google));
    assert_eq!(serde_json::to_value(response).unwrap(), wire);
    for invalid in [json!("google"), json!("UNKNOWN"), json!({"sig":null})] {
        wire["instruments"][0]["use"] = invalid;
        assert!(matches!(decode(&wire), Err(DecodeError::Json(_))));
    }
    wire["instruments"][0] = json!(["1v1", "one", "sig"]);
    assert!(matches!(decode(&wire), Err(DecodeError::Json(_))));
}

// SDK-SCN-017, SDK-SCN-020
#[test]
fn decode_empty_statuses_and_preserve_unicode_error_literals() {
    use api::{ListInstrumentsOutcome as Outcome, OutcomeDecodeError, RawResponse};
    let decode = |status, bytes: &[u8]| {
        api::decode_list_instruments_outcome(&RawResponse {
            status,
            headers: &[],
            bytes,
        })
    };
    assert!(matches!(decode(103, b""), Ok(Outcome::Status103)));
    assert!(matches!(decode(304, b""), Ok(Outcome::Status304)));
    assert!(matches!(decode(307, b""), Ok(Outcome::Status307)));
    assert!(matches!(
        decode(304, b"unexpected"),
        Err(OutcomeDecodeError::UnexpectedBody(304))
    ));
    for label in ["é", "ü", "日本", "ü-x", "ö-x", "x-ü", "x"] {
        let bytes = serde_json::to_vec(label).unwrap();
        let Outcome::Status422(value) = decode(422, &bytes).unwrap() else {
            panic!("expected a typed error");
        };
        assert_eq!(serde_json::to_vec(&value).unwrap(), bytes);
    }
    assert!(matches!(
        decode(422, br#""other""#),
        Err(OutcomeDecodeError::Json(_))
    ));
}

// SDK-SCN-033
#[test]
fn separate_the_query_from_the_form_body() {
    let base = Url::parse("https://example.invalid/prefix?old=gone#stale").unwrap();
    let request = api::exchange_code(&Client::new(), &base, &form::request(), form::query())
        .build()
        .unwrap();
    assert_eq!(request.method(), Method::POST);
    assert_eq!(
        request.url().as_str(),
        "https://example.invalid/token?region=a+%2Bb"
    );
    assert_eq!(request.headers().get_all("content-type").iter().count(), 1);
    assert_eq!(request.headers()["content-type"], form::CONTENT_TYPE);
    assert_eq!(
        request.body().unwrap().as_bytes().unwrap(),
        form::BODY.as_bytes()
    );
}
