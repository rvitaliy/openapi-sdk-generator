// SDK-SCN-033, SDK-SCN-034
use crate::api;

pub const CONTENT_TYPE: &str = "application/x-www-form-urlencoded";
pub const BODY: &str = concat!(
    "client_id=night+sky&code=%2B+%25%26%3D%E2%98%83&code_verifier=-._*%7E",
    "&grant_type=authorization_code",
    "&redirect_uri=https%3A%2F%2Fexample.invalid%2Freturn%3Fx%3D1%26y%3D2"
);
pub const RESPONSE: &str =
    r#"{"access_token":"synthetic","token_type":"Bearer","expires_in":0,"extra":true}"#;

pub fn request() -> api::ExchangeCodeRequest<'static> {
    api::ExchangeCodeRequest {
        grant_type: api::ExchangeCodeRequestGrantType::AuthorizationCode,
        client_id: "night sky",
        redirect_uri: "https://example.invalid/return?x=1&y=2",
        code: "+ %&=☃",
        code_verifier: "-._*~",
        scope: None,
        audience: None,
    }
}

pub fn query() -> api::ExchangeCodeQuery<'static> {
    api::ExchangeCodeQuery { region: "a +b" }
}

#[test]
fn decode_json_after_a_form_post() {
    use api::ExchangeCodeOutcome::{Status200, Status400};
    let decode = |status, bytes| {
        api::decode_exchange_code_outcome(&api::RawResponse {
            status,
            headers: &[],
            bytes,
        })
    };
    let Ok(Status200(result)) = decode(200, RESPONSE.as_bytes()) else {
        panic!("Expected a successful exchange");
    };
    assert_eq!(result.access_token, "synthetic");
    assert_eq!(result.token_type, "Bearer");
    assert_eq!(result.expires_in, 0);
    assert!(matches!(
        decode(400, br#"{"error":"invalid_grant"}"#),
        Ok(Status400(failure)) if failure.error == "invalid_grant"
    ));
    assert!(matches!(
        decode(400, b"{}"),
        Err(api::OutcomeDecodeError::Json(_))
    ));
    for invalid in [
        br#"{"access_token":"synthetic","token_type":"Bearer","expires_in":-1}"#.as_slice(),
        br#"{"access_token":"synthetic","expires_in":0}"#,
    ] {
        assert!(api::decode_exchange_code(200, invalid).is_err());
    }
}
