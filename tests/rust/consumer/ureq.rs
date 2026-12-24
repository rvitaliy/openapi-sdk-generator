// SDK-SCN-028, SDK-SCN-029
#[cfg_attr(feature = "strict", path = "../../../.local/rust-ureq-strict/mod.rs")]
#[cfg_attr(not(feature = "strict"), path = "../../../.local/rust-ureq/mod.rs")]
mod api;
mod form;

use api::{PrepareError, RawResponse, SendBatchOutcome as Batch};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::{Duration, Instant};
use ureq::Agent;
use ureq::http::{HeaderValue, Request, Uri};

const TIMEOUT: Duration = Duration::from_secs(5);

fn batch(samples: &[u32]) -> Result<api::PreparedRequest, PrepareError> {
    let body = api::SendBatchRequest {
        version: api::SendBatchRequestVersion::V1,
        session: (),
        elapsed_ms: 10,
        samples,
        events: &[],
    };
    api::send_batch(
        &body,
        api::SendBatchHeaders {
            x_trace: Some("example"),
        },
    )
}

#[test]
fn validate_before_sending() {
    let duplicate = batch(&[1, 1]);
    if cfg!(feature = "strict") {
        assert!(matches!(duplicate, Err(PrepareError::Json(_))));
    } else {
        assert!(duplicate.is_ok());
    }
    let health = api::read_health().unwrap();
    for base in [
        "/relative",
        "ftp://example.invalid",
        "https://user@example.invalid",
        "https://example.invalid:65536",
    ] {
        assert!(matches!(
            health.as_ureq_request(&base.parse().unwrap()),
            Err(PrepareError::InvalidBase)
        ));
    }
    for origin in ["https://example.invalid:8443", "https://[::1]:8443"] {
        let base = format!("{origin}/old?stale").parse().unwrap();
        let request = health.as_ureq_request(&base).unwrap();
        assert_eq!(request.uri().to_string(), format!("{origin}/health"));
    }
}

// SDK-SCN-034, SDK-SCN-039
#[test]
fn validate_the_logical_form_before_transport() {
    for (body, keyword) in [
        (
            api::ExchangeCodeRequest {
                code: "☃",
                ..form::request()
            },
            "minLength",
        ),
        (
            api::ExchangeCodeRequest {
                audience: Some("private"),
                scope: Some("read"),
                ..form::request()
            },
            "maxProperties",
        ),
    ] {
        let prepared = api::exchange_code(&body, form::query());
        if cfg!(feature = "strict") {
            let Err(PrepareError::Json(error)) = prepared else {
                panic!("Expected a validation error");
            };
            let message = error.to_string();
            assert!(message.contains(keyword));
            assert!(!message.contains("private") && !message.contains('☃'));
        } else {
            assert!(prepared.is_ok());
        }
    }
}

// SDK-SCN-030
#[test]
fn check_nullable_string_choices_by_validation_mode() {
    for (label, valid) in [
        (serde_json::json!("ST-42"), true),
        (serde_json::json!("automatic"), true),
        (serde_json::json!(null), true),
        (serde_json::json!("other"), !cfg!(feature = "strict")),
        (serde_json::json!(42), false),
    ] {
        let wire = serde_json::json!({"ok": true, "sizes": {}, "count": null, "label": label});
        assert_eq!(
            api::decode_read_summary(200, &serde_json::to_vec(&wire).unwrap()).is_ok(),
            valid
        );
    }
}

fn reply(listener: &TcpListener, target: &str, body: &[u8], status: &str, payload: &str) {
    let deadline = Instant::now() + TIMEOUT;
    let mut stream = loop {
        match listener.accept() {
            Ok((stream, _)) => break stream,
            Err(e) if e.kind() == ErrorKind::WouldBlock && Instant::now() < deadline => {
                thread::sleep(Duration::from_millis(1));
            }
            Err(e) => panic!("loopback accept failed: {e}"),
        }
    };
    stream.set_nonblocking(false).unwrap();
    stream.set_read_timeout(Some(TIMEOUT)).unwrap();
    stream.set_write_timeout(Some(TIMEOUT)).unwrap();
    let mut reader = BufReader::new(&stream);
    let mut lines = reader.by_ref().lines().map(Result::unwrap);
    assert_eq!(lines.next().unwrap(), format!("{target} HTTP/1.1"));
    let mut content_types = 0;
    let headers: HashMap<_, _> = lines
        .take_while(|line| !line.is_empty())
        .map(|line| {
            let (name, value) = line.split_once(':').unwrap();
            if name.eq_ignore_ascii_case("content-type") {
                content_types += 1;
            }
            (name.to_ascii_lowercase(), value.trim().to_owned())
        })
        .collect();
    if target.starts_with("POST /token?") {
        assert!(!headers.contains_key("authorization"));
    } else {
        assert_eq!(headers["authorization"], "Synthetic");
    }
    assert!(!headers.contains_key("transfer-encoding"));
    if body.is_empty() {
        assert_eq!(content_types, 0);
        assert!(
            headers
                .get("content-length")
                .is_none_or(|value| value == "0")
        );
    } else {
        assert_eq!(content_types, 1);
        let content_type = match target {
            "POST /token?region=a+%2Bb" => form::CONTENT_TYPE,
            _ => "application/json",
        };
        assert_eq!(headers["content-type"], content_type);
        if target == "POST /batches" {
            assert!(headers["x-trace"] == "example");
        }
        assert_eq!(headers["content-length"], body.len().to_string());
        let mut bytes = vec![0; body.len()];
        reader.read_exact(&mut bytes).unwrap();
        assert_eq!(bytes, body);
    }
    write!(
        stream,
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    )
    .unwrap();
}

fn send(agent: &Agent, mut request: Request<Option<&[u8]>>, check: impl FnOnce(&RawResponse<'_>)) {
    let mut auth = HeaderValue::from_static("Synthetic");
    auth.set_sensitive(true);
    request.headers_mut().insert("authorization", auth);
    dispatch(agent, request, check);
}

fn dispatch(agent: &Agent, request: Request<Option<&[u8]>>, check: impl FnOnce(&RawResponse<'_>)) {
    let (parts, mut body) = api::send_ureq(agent, request).unwrap().into_parts();
    let bytes = body.with_config().limit(1024).read_to_vec().unwrap();
    let headers: Vec<_> = parts
        .headers
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_bytes()))
        .collect();
    check(&RawResponse {
        status: parts.status.as_u16(),
        headers: &headers,
        bytes: &bytes,
    });
}

#[test]
fn send_and_retry_with_a_caller_configured_agent() {
    let post = batch(&[1, 2]).unwrap();
    let original = post.body.clone().unwrap();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let base: Uri = format!("http://{}/prefix?old=gone", listener.local_addr().unwrap())
        .parse()
        .unwrap();
    let server = thread::spawn(move || {
        reply(
            &listener,
            "GET /.well-known/instruments.json?filter=a+%2B%26%2F%E2%98%83",
            b"",
            "200 OK",
            r#"{"instruments":[]}"#,
        );
        reply(
            &listener,
            "POST /batches",
            &original,
            "409 Conflict",
            r#"{"error":"busy"}"#,
        );
        reply(&listener, "POST /batches", &original, "202 Accepted", "");
        reply(
            &listener,
            "POST /search",
            br#"{"index":2}"#,
            "303 See Other\r\nLocation: /results/1",
            "",
        );
        reply(
            &listener,
            "POST /token?region=a+%2Bb",
            form::BODY.as_bytes(),
            "200 OK",
            form::RESPONSE,
        );
    });
    let agent: Agent = Agent::config_builder()
        .proxy(None)
        .timeout_global(Some(TIMEOUT))
        .http_status_as_error(false)
        .max_redirects(0)
        .build()
        .into();
    let get = api::list_instruments(api::ListInstrumentsQuery {
        filter: "a +&/☃",
        cursor: None,
    })
    .unwrap();
    let request = get.as_ureq_request(&base).unwrap();
    assert!(request.body().is_none());
    send(&agent, request, |raw| {
        let result = api::decode_list_instruments(raw.status, raw.bytes).unwrap();
        assert!(result.instruments.is_empty());
    });
    let first = post.as_ureq_request(&base).unwrap();
    assert!(first.headers()["x-trace"].is_sensitive());
    assert!(std::ptr::eq(
        first.body().unwrap(),
        post.body.as_deref().unwrap()
    ));
    send(&agent, first, |raw| {
        assert!(
            matches!(api::decode_send_batch_outcome(raw), Ok(Batch::Status409(error)) if error.error == "busy")
        );
    });
    send(&agent, post.as_ureq_request(&base).unwrap(), |raw| {
        assert!(matches!(
            api::decode_send_batch_outcome(raw),
            Ok(Batch::Status202)
        ));
    });
    let search = api::search_catalog(&api::SearchCatalogRequest::Variant2 { index: 2 }).unwrap();
    send(&agent, search.as_ureq_request(&base).unwrap(), |raw| {
        assert!(matches!(
            api::decode_search_catalog_outcome(raw),
            Ok(api::SearchCatalogOutcome::Status303)
        ));
        assert_eq!(raw.header("location"), Some(b"/results/1".as_slice()));
    });
    // SDK-SCN-033, SDK-SCN-034
    let form = api::exchange_code(&form::request(), form::query()).unwrap();
    let prepare = || {
        let request = form.as_ureq_request(&base).unwrap();
        assert_eq!(request.headers().get_all("content-type").iter().count(), 1);
        assert!(std::ptr::eq(
            request.body().unwrap(),
            form.body.as_deref().unwrap()
        ));
        request
    };
    drop(prepare());
    dispatch(&agent, prepare(), |raw| {
        let result = api::decode_exchange_code(raw.status, raw.bytes).unwrap();
        assert_eq!(result.token_type, "Bearer");
    });
    server.join().unwrap();
}
