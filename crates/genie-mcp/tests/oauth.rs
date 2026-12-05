//! `McpOAuth` against a fake authorization server + protected resource on loopback:
//! discovery from the 401 challenge, dynamic registration, PKCE + `resource`, the loopback
//! redirect, token storage, single-flight refresh, refused refresh → sign-in needed.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use genie_mcp::auth::{AuthKey, AuthProvider, OAuthClient};
use genie_mcp::oauth::McpOAuth;
use genie_secrets::{ExposeSecret, MemoryBackend, SecretString};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

#[derive(Default)]
struct Fake {
    base: String,
    /// The PKCE challenge the test saw in the authorize URL.
    challenge: Option<String>,
    registered: u32,
    refreshes: u32,
    refuse_refresh: bool,
    /// Form of the last token request.
    last_token: HashMap<String, String>,
    /// Serve protected-resource metadata (false: 2025-03-26 style server).
    with_prm: bool,
    with_registration: bool,
}

fn form(body: &str) -> HashMap<String, String> {
    url::form_urlencoded::parse(body.as_bytes())
        .into_owned()
        .collect()
}

fn b64(b: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

async fn serve(state: Arc<Mutex<Fake>>) -> String {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    state.lock().unwrap().base = base.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let state = state.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                // Read the head, then Content-Length bytes of body.
                loop {
                    let n = sock.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&buf).to_string();
                    if let Some(i) = text.find("\r\n\r\n") {
                        let len = text[..i]
                            .lines()
                            .find_map(|l| {
                                let (k, v) = l.split_once(':')?;
                                k.eq_ignore_ascii_case("content-length")
                                    .then(|| v.trim().parse::<usize>().ok())?
                            })
                            .unwrap_or(0);
                        if buf.len() >= i + 4 + len {
                            break;
                        }
                    }
                }
                let text = String::from_utf8_lossy(&buf).to_string();
                let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
                let line = head.lines().next().unwrap_or("");
                let mut parts = line.split(' ');
                let method = parts.next().unwrap_or("");
                let path = parts.next().unwrap_or("");
                let (status, json) = route(&state, method, path, body);
                let resp = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                    json.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    base
}

fn route(state: &Arc<Mutex<Fake>>, method: &str, path: &str, body: &str) -> (u16, String) {
    let mut s = state.lock().unwrap();
    let base = s.base.clone();
    match (method, path) {
        ("GET", "/.well-known/oauth-protected-resource/mcp") if s.with_prm => (
            200,
            serde_json::json!({
                "resource": format!("{base}/mcp"),
                "authorization_servers": [format!("{base}/as")],
                "scopes_supported": ["read", "write"],
            })
            .to_string(),
        ),
        ("GET", "/.well-known/oauth-authorization-server/as")
        | ("GET", "/.well-known/oauth-authorization-server") => {
            let mut m = serde_json::json!({
                "issuer": format!("{base}/as"),
                "authorization_endpoint": format!("{base}/as/authorize"),
                "token_endpoint": format!("{base}/as/token"),
            });
            if s.with_registration {
                m["registration_endpoint"] = format!("{base}/as/register").into();
            }
            (200, m.to_string())
        }
        ("POST", "/as/register") => {
            s.registered += 1;
            let req: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(req["token_endpoint_auth_method"], "none");
            assert!(req["redirect_uris"][0]
                .as_str()
                .unwrap()
                .starts_with("http://127.0.0.1:"));
            (201, serde_json::json!({"client_id": "dyn-client"}).to_string())
        }
        ("POST", "/as/token") => {
            let f = form(body);
            s.last_token = f.clone();
            match f.get("grant_type").map(String::as_str) {
                Some("authorization_code") => {
                    let verifier = f.get("code_verifier").cloned().unwrap_or_default();
                    let ok = s.challenge.as_deref()
                        == Some(b64(&Sha256::digest(verifier.as_bytes())).as_str())
                        && f.get("code").map(String::as_str) == Some("the-code");
                    if !ok {
                        return (400, r#"{"error":"invalid_grant"}"#.into());
                    }
                    (
                        200,
                        r#"{"access_token":"at-1","refresh_token":"rt-1","expires_in":3600,"token_type":"Bearer"}"#.into(),
                    )
                }
                Some("refresh_token") => {
                    s.refreshes += 1;
                    if s.refuse_refresh {
                        return (400, r#"{"error":"invalid_grant"}"#.into());
                    }
                    (
                        200,
                        format!(
                            r#"{{"access_token":"at-{}","expires_in":3600,"token_type":"Bearer"}}"#,
                            s.refreshes + 1
                        ),
                    )
                }
                _ => (400, r#"{"error":"unsupported_grant_type"}"#.into()),
            }
        }
        _ => (404, "{}".into()),
    }
}

fn query(url: &str) -> HashMap<String, String> {
    url::Url::parse(url).unwrap().query_pairs().into_owned().collect()
}

async fn sign_in(
    oauth: &McpOAuth,
    fake: &Arc<Mutex<Fake>>,
    key: &AuthKey,
    challenge: Option<&str>,
    client: Option<OAuthClient>,
) -> HashMap<String, String> {
    let mut done = oauth.authorized().unwrap();
    let url = oauth.begin_with(key, challenge, client).await.unwrap();
    let q = query(&url);
    fake.lock().unwrap().challenge = q.get("code_challenge").cloned();
    // A wrong path/no code is ignored (404); then the browser lands on the redirect.
    let redirect = q["redirect_uri"].clone();
    let http = reqwest::Client::new();
    let r = http.get(format!("{redirect}?nothing=1")).send().await.unwrap();
    assert_eq!(r.status().as_u16(), 404);
    let r = http
        .get(format!("{redirect}?code=the-code&state={}", q["state"]))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status().as_u16(), 200);
    let k = tokio::time::timeout(Duration::from_secs(5), done.recv())
        .await
        .expect("sign-in announced")
        .unwrap();
    assert_eq!(&k, key);
    q
}

fn provider() -> McpOAuth {
    McpOAuth::new(
        Arc::new(MemoryBackend::new()),
        TaskTracker::new(),
        CancellationToken::new(),
    )
    .unwrap()
    .with_login_timeout(Duration::from_secs(10))
}

#[tokio::test]
async fn discovers_registers_signs_in_and_refreshes() {
    let fake = Arc::new(Mutex::new(Fake {
        with_prm: true,
        with_registration: true,
        ..Fake::default()
    }));
    let base = serve(fake.clone()).await;
    let oauth = provider();
    let key = AuthKey::new("srv", &format!("{base}/mcp"));
    assert!(!oauth.has_token(&key));

    let challenge = format!(
        r#"Bearer resource_metadata="{base}/.well-known/oauth-protected-resource/mcp", scope="read""#
    );
    let q = sign_in(&oauth, &fake, &key, Some(&challenge), None).await;
    assert_eq!(q["client_id"], "dyn-client");
    assert_eq!(q["code_challenge_method"], "S256");
    assert_eq!(q["resource"], format!("{base}/mcp"));
    assert_eq!(q["scope"], "read", "the challenge's scope wins");
    {
        let f = fake.lock().unwrap();
        assert_eq!(f.registered, 1);
        assert_eq!(f.last_token["resource"], format!("{base}/mcp"));
    }

    assert!(oauth.has_token(&key));
    let t = oauth.token(&key).await.unwrap();
    assert_eq!(t.expose_secret(), "at-1");

    // Two 401s on the same token refresh once.
    let rejected = SecretString::from("at-1".to_string());
    let (a, b) = tokio::join!(
        oauth.refresh(&key, Some(&rejected), None),
        oauth.refresh(&key, Some(&rejected), None)
    );
    assert_eq!(a.unwrap().expose_secret(), "at-2");
    assert_eq!(b.unwrap().expose_secret(), "at-2");
    assert_eq!(fake.lock().unwrap().refreshes, 1);
    assert_eq!(fake.lock().unwrap().last_token["refresh_token"], "rt-1", "kept");

    // A refused refresh drops the grant: sign-in is needed again.
    fake.lock().unwrap().refuse_refresh = true;
    let rejected = SecretString::from("at-2".to_string());
    assert!(oauth.refresh(&key, Some(&rejected), None).await.is_none());
    assert!(!oauth.has_token(&key));

    // No token sent at all: nothing to refresh.
    assert!(oauth.refresh(&key, None, None).await.is_none());
}

#[tokio::test]
async fn preregistered_client_and_legacy_discovery() {
    // No protected-resource metadata, no registration endpoint: the server's origin is the
    // authorization server and the configured client is used.
    let fake = Arc::new(Mutex::new(Fake::default()));
    let base = serve(fake.clone()).await;
    let oauth = provider();
    let key = AuthKey::new("legacy", &format!("{base}/mcp"));

    let err = oauth.begin_with(&key, None, None).await.unwrap_err();
    assert!(err.contains("client ID"), "{err}");

    let client = OAuthClient {
        client_id: "static-id".into(),
        client_secret: Some(SecretString::from("shh".to_string())),
        scopes: vec!["all".into()],
    };
    let q = sign_in(&oauth, &fake, &key, None, Some(client)).await;
    assert_eq!(q["client_id"], "static-id");
    assert_eq!(q["scope"], "all");
    let f = fake.lock().unwrap();
    assert_eq!(f.registered, 0);
    assert_eq!(f.last_token["client_secret"], "shh");
    drop(f);

    oauth.forget(&key);
    assert!(!oauth.has_token(&key));
}

#[tokio::test]
async fn wrong_state_is_rejected() {
    let fake = Arc::new(Mutex::new(Fake {
        with_prm: true,
        with_registration: true,
        ..Fake::default()
    }));
    let base = serve(fake.clone()).await;
    let oauth = provider();
    let key = AuthKey::new("srv", &format!("{base}/mcp"));
    let mut done = oauth.authorized().unwrap();
    let url = oauth.begin(&key, None).await.unwrap();
    let q = query(&url);
    let r = reqwest::Client::new()
        .get(format!("{}?code=the-code&state=forged", q["redirect_uri"]))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status().as_u16(), 200);
    assert!(
        tokio::time::timeout(Duration::from_millis(500), done.recv())
            .await
            .is_err(),
        "a forged state never signs in"
    );
    assert!(!oauth.has_token(&key));
}
