// SDK-SCN-009
#[path = "../../../.local/stations-sdk/mod.rs"]
mod api;

use api::{CreateStationHeaders, CreateStationRequest, DecodeError};
use reqwest::{Client, Method, Url, header::CONTENT_TYPE};
use serde_json::{Value, json};

#[test]
fn build_station_requests_without_sending_them() {
    let client = Client::new();
    let base = Url::parse("https://example.invalid/old?query=unused#fragment").unwrap();
    let get = api::get_stations(&client, &base).build().unwrap();
    assert_eq!(get.method(), Method::GET);
    assert_eq!(get.url().as_str(), "https://example.invalid/stations");
    assert!(get.body().is_none());

    let body = CreateStationRequest {
        name: "Hill \"West\"",
        active: false,
    };
    let create =
        |x_trace| api::create_station(&client, &base, &body, CreateStationHeaders { x_trace });
    let post = create(Some("sample")).unwrap().build().unwrap();
    assert_eq!(post.method(), Method::POST);
    assert_eq!(post.url(), get.url());
    assert_eq!(post.headers()["X-Trace"], "sample");
    assert!(post.headers()["X-Trace"].is_sensitive());
    assert_eq!(post.headers()[CONTENT_TYPE], "application/json");
    let bytes = post.body().unwrap().as_bytes().unwrap();
    // SDK-SCN-021: preserve the field order emitted by the released reqwest client.
    assert_eq!(bytes, br#"{"name":"Hill \"West\"","active":false}"#);
    assert_eq!(
        serde_json::from_slice::<Value>(bytes).unwrap(),
        json!({"name": "Hill \"West\"", "active": false})
    );

    let untraced = create(None).unwrap().build().unwrap();
    assert!(!untraced.headers().contains_key("X-Trace"));
    assert!(create(Some("invalid\r\nvalue")).is_err());
}

#[test]
fn decode_only_the_documented_success_status_and_shape() {
    let valid = br#"{"name":"Valley","active":true}"#;
    let station = api::decode_get_stations(200, valid).unwrap();
    assert_eq!(station.name, "Valley");
    assert!(station.active);
    let created = api::decode_create_station(201, valid).unwrap();
    assert_eq!(created.name, "Valley");
    assert!(created.active);

    assert!(matches!(
        api::decode_get_stations(201, valid),
        Err(DecodeError::Status(201))
    ));
    assert!(matches!(
        api::decode_create_station(200, valid),
        Err(DecodeError::Status(200))
    ));
    assert!(matches!(
        api::decode_create_station(201, b"{"),
        Err(DecodeError::Json(error)) if error.is_eof()
    ));
    for invalid in [
        r#"["Valley",true]"#,
        r#"{"name":"Valley"}"#,
        r#"{"name":"Valley","active":"true"}"#,
        r#"{"name":"Valley","active":true,"extra":1}"#,
    ] {
        assert!(
            matches!(
                api::decode_get_stations(200, invalid.as_bytes()),
                Err(DecodeError::Json(_))
            ),
            "accepted {invalid}"
        );
    }
}
