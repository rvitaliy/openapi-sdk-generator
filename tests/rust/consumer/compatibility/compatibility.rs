// SDK-SCN-021, SDK-SCN-022
#[path = "../../../../.local/rust-compatibility/mod.rs"]
mod api;
#[path = "../../../../.local/rust-external/mod.rs"]
mod external;

use api::{DecodeError, RawResponse, ReadEventsResponseSelected as Event, SetPaletteOutcome};
use reqwest::{Client, Method, Url};

struct Endpoint {
    method: &'static Method,
    path: &'static str,
    success: &'static [u16],
    headers: std::marker::PhantomData<()>,
}

#[test]
fn keep_string_collections_in_existing_callers() {
    let colors = vec!["RED".to_owned(), "red".to_owned(), "GREEN".to_owned()];
    let input = external::PaletteInput { colors: &colors };
    let wire = serde_json::to_vec(&input).unwrap();
    let palette: external::Palette = serde_json::from_slice(&wire).unwrap();
    let decoded: Vec<String> = palette.colors;
    assert_eq!(decoded, colors);

    let base = Url::parse("https://example.invalid").unwrap();
    let body = api::SetPaletteRequest { colors: &colors };
    let request = api::set_palette(&Client::new(), &base, &body)
        .build()
        .unwrap();
    let route = external::SET_PALETTE;
    assert_eq!(request.method(), route.method);
    assert_eq!(request.url().path(), route.path);
    assert_eq!(request.body().unwrap().as_bytes().unwrap(), wire);
    let response = api::decode_set_palette(route.success[0], &wire).unwrap();
    let decoded: Vec<String> = response.colors;
    assert_eq!(decoded, colors);
}

#[test]
fn keep_string_collections_with_literal_alternatives() {
    let colors = vec!["RED".to_owned()];
    let body = api::SetSwatchesRequest { colors: &colors };
    let wire = serde_json::to_vec(&body).unwrap();
    let decoded: Vec<String> = api::decode_set_swatches(200, &wire).unwrap().colors;
    assert_eq!(decoded, colors);
    assert!(api::decode_set_swatches(200, br#"{"colors":["red"]}"#).is_ok());
    assert!(matches!(
        api::decode_set_swatches(200, br#"{"colors":["GREEN"]}"#),
        Err(DecodeError::Json(_))
    ));
}

#[test]
fn match_success_decoder_errors_exhaustively() {
    let classify = |status, bytes: &[u8]| match api::decode_set_palette(status, bytes) {
        Ok(_) => "success",
        Err(DecodeError::Status(_)) => "status",
        Err(DecodeError::Json(_)) => "json",
    };
    assert_eq!(classify(404, b""), "status");
    assert_eq!(classify(200, b"{}"), "json");
    assert_eq!(classify(200, br#"{"colors":["RED","BLUE"]}"#), "json");
    let raw = RawResponse {
        status: 404,
        headers: &[],
        bytes: b"",
    };
    assert!(matches!(
        api::decode_set_palette_outcome(&raw),
        Ok(SetPaletteOutcome::Status404)
    ));
}

#[test]
fn keep_raw_errors_with_multiple_or_unsupported_representations() {
    for (status, bytes) in [
        (409, b"conflict".as_slice()),
        (409, br#""conflict""#),
        (422, br#"{"contrast":0.5}"#),
        (422, &[0xff]),
    ] {
        let raw = RawResponse {
            status,
            headers: &[("X-Trace", b"sample")],
            bytes,
        };
        let body = match api::decode_set_palette_outcome(&raw).unwrap() {
            SetPaletteOutcome::Status409(body) if status == 409 => body,
            SetPaletteOutcome::Status422(body) if status == 422 => body,
            _ => panic!("unexpected outcome for {status}"),
        };
        assert_eq!(body, bytes);
        assert_eq!(raw.header("x-trace"), Some(b"sample".as_slice()));
        assert!(
            matches!(api::decode_set_palette(status, bytes), Err(DecodeError::Status(code)) if code == status)
        );
    }
}

#[test]
fn require_nullable_events_and_apply_the_shared_discriminator() {
    let decode = |bytes: &[u8]| api::decode_read_events(200, bytes);
    assert!(decode(br#"{"selected":null}"#).unwrap().selected.is_none());
    assert!(matches!(
        decode(br#"{"selected":{"event":"start"}}"#)
            .unwrap()
            .selected,
        Some(Event::Start {})
    ));
    assert!(matches!(
        decode(br#"{"selected":{"event":"stop"}}"#)
            .unwrap()
            .selected,
        Some(Event::Stop {})
    ));
    for invalid in [
        r#"{}"#,
        r#"{"selected":{}}"#,
        r#"{"selected":{"event":"other"}}"#,
        r#"{"selected":[]}"#,
    ] {
        assert!(
            matches!(decode(invalid.as_bytes()), Err(DecodeError::Json(_))),
            "accepted {invalid}"
        );
    }
}
