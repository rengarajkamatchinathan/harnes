//! OAuth 2.1 for remote MCP servers (MCP 2025-06-18 "Authorization"; 06 §7, D26).
//!
//! [`McpOAuth`] is the [`AuthProvider`] behind `needs_auth` / `mcp.auth.start`:
//!
//! 1. **Discovery.** Protected-resource metadata (RFC 9728) from the 401's
//!    `WWW-Authenticate: Bearer resource_metadata="…"`, else
//!    `<origin>/.well-known/oauth-protected-resource[/<path>]`; then the first
//!    authorization server's metadata (RFC 8414 / OpenID discovery). Servers without
//!    protected-resource metadata fall back to the server's own origin (2025-03-26 style).
//! 2. **Client.** A pre-registered client from the server's config (`oauth.clientId`), else
//!    dynamic client registration (RFC 7591) as a public client. Registration is per
//!    sign-in, because the loopback port (and so the redirect URI) changes.
//! 3. **Auth code + PKCE (S256)** in the system browser, loopback redirect on
//!    `http://127.0.0.1:<port>/callback` (RFC 8252), `state` checked, `resource` sent on
//!    every authorize / token request (RFC 8707). `begin` returns the URL right away; a
//!    task on the caller's tracker waits up to [`LOGIN_TIMEOUT`] for the redirect,
//!    exchanges the code and announces the key on [`AuthProvider::authorized`], so the
//!    engine restarts the server.
//! 4. **Tokens** live in the secrets backend (keychain / `secrets.enc`) under
//!    `mcp-oauth:<AuthKey::storage_key>`. `token()` refreshes 30 s before expiry; a 401
//!    refreshes at most once per rejected token (single-flight per key). A refused refresh
//!    (`invalid_grant`) drops the grant, so the server goes to `needs_auth`.
//!
//! Tokens never reach logs: [`Grant`]'s `Debug` redacts them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use base64::Engine as _;
use genie_secrets::{ExposeSecret, SecretBackend, SecretString};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::auth::{AuthKey, AuthProvider, OAuthClient};

/// How long a sign-in waits for the browser redirect.
pub const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// Refresh this long before the access token expires.
const REFRESH_SKEW_SECS: u64 = 30;
const ACCOUNT_PREFIX: &str = "mcp-oauth:";
const PROTOCOL_VERSION: &str = "2025-06-18";
const CLIENT_NAME: &str = "Genie";

/// What is stored per server (JSON in the secrets backend).
#[derive(Clone, Serialize, Deserialize)]
struct Grant {
    client_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    client_secret: Option<String>,
    token_endpoint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resource: Option<String>,
    access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    /// Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
}

impl std::fmt::Debug for Grant {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Grant")
            .field("client_id", &self.client_id)
            .field("token_endpoint", &self.token_endpoint)
            .field("resource", &self.resource)
            .field("access_token", &"[redacted]")
            .field("refresh_token", &self.refresh_token.as_ref().map(|_| "[redacted]"))
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

impl Grant {
    fn fresh(&self) -> bool {
        self.expires_at
            .is_none_or(|t| t > now_unix().saturating_add(REFRESH_SKEW_SECS))
    }
}

/// Authorization-server endpoints.
#[derive(Debug, Clone, PartialEq)]
struct AsMeta {
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
struct Discovery {
    meta: AsMeta,
    /// The `resource` indicator (RFC 8707).
    resource: String,
    scopes: Vec<String>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

/// See the module docs.
pub struct McpOAuth {
    secrets: Arc<dyn SecretBackend>,
    /// Metadata, registration and token requests. No redirects (RFC 6749 §10.x).
    http: reqwest::Client,
    tasks: TaskTracker,
    cancel: CancellationToken,
    authorized: broadcast::Sender<AuthKey>,
    /// Sign-ins in flight, by storage key: a new one cancels the old.
    pending: Mutex<HashMap<String, CancellationToken>>,
    /// Single-flight refresh, by storage key.
    refreshing: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    login_timeout: Duration,
}

impl McpOAuth {
    /// `tasks` / `cancel`: the sign-in waits run there (01 §2.1 rule 4).
    pub fn new(
        secrets: Arc<dyn SecretBackend>,
        tasks: TaskTracker,
        cancel: CancellationToken,
    ) -> Result<McpOAuth, String> {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(McpOAuth {
            secrets,
            http,
            tasks,
            cancel,
            authorized: broadcast::channel(32).0,
            pending: Mutex::new(HashMap::new()),
            refreshing: Mutex::new(HashMap::new()),
            login_timeout: LOGIN_TIMEOUT,
        })
    }

    /// Shorter sign-in wait (tests).
    pub fn with_login_timeout(mut self, t: Duration) -> Self {
        self.login_timeout = t;
        self
    }

    fn account(key: &AuthKey) -> String {
        format!("{ACCOUNT_PREFIX}{}", key.storage_key())
    }

    fn load(&self, key: &AuthKey) -> Option<Grant> {
        let raw = self.secrets.get(&Self::account(key)).ok().flatten()?;
        serde_json::from_slice(&raw).ok()
    }

    fn save(&self, key: &AuthKey, g: &Grant) -> Result<(), String> {
        let raw = serde_json::to_vec(g).map_err(|e| e.to_string())?;
        self.secrets
            .set(&Self::account(key), &raw)
            .map_err(|e| e.to_string())
    }

    fn drop_grant(&self, key: &AuthKey) {
        let _ = self.secrets.delete(&Self::account(key));
    }

    fn refresh_lock(&self, key: &AuthKey) -> Arc<tokio::sync::Mutex<()>> {
        self.refreshing
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(key.storage_key())
            .or_default()
            .clone()
    }

    async fn get_json(&self, url: &str) -> Result<Value, String> {
        let resp = self
            .http
            .get(url)
            .header("Accept", "application/json")
            .header("MCP-Protocol-Version", PROTOCOL_VERSION)
            .send()
            .await
            .map_err(|e| format!("{url}: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("{url}: HTTP {}", resp.status().as_u16()));
        }
        let b = resp.bytes().await.map_err(|e| format!("{url}: {e}"))?;
        serde_json::from_slice(&b).map_err(|e| format!("{url}: {e}"))
    }

    async fn first_json(&self, urls: &[String]) -> Option<Value> {
        for u in urls {
            if let Ok(v) = self.get_json(u).await {
                return Some(v);
            }
        }
        None
    }

    /// Steps 1 of the module docs.
    async fn discover(&self, server_url: &str, challenge: Option<&str>) -> Result<Discovery, String> {
        let server = url::Url::parse(server_url).map_err(|e| format!("bad url: {e}"))?;
        let origin = origin_str(&server);
        let path = server.path().trim_end_matches('/');
        let mut prm_urls = Vec::new();
        if let Some(u) = challenge.and_then(|c| challenge_param(c, "resource_metadata")) {
            prm_urls.push(u);
        }
        if !path.is_empty() {
            prm_urls.push(format!("{origin}/.well-known/oauth-protected-resource{path}"));
        }
        prm_urls.push(format!("{origin}/.well-known/oauth-protected-resource"));
        let prm = self.first_json(&prm_urls).await;

        let issuer = prm
            .as_ref()
            .and_then(|p| p.get("authorization_servers"))
            .and_then(Value::as_array)
            .and_then(|a| a.first())
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| origin.clone());
        let resource = prm
            .as_ref()
            .and_then(|p| p.get("resource"))
            .and_then(Value::as_str)
            .map(String::from)
            .unwrap_or_else(|| canonical_resource(&server));
        let mut scopes: Vec<String> = challenge
            .and_then(|c| challenge_param(c, "scope"))
            .map(|s| s.split_whitespace().map(String::from).collect())
            .unwrap_or_default();
        if scopes.is_empty() {
            scopes = prm
                .as_ref()
                .and_then(|p| p.get("scopes_supported"))
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default();
        }

        let iss = url::Url::parse(&issuer).map_err(|e| format!("bad issuer `{issuer}`: {e}"))?;
        let io = origin_str(&iss);
        let ip = iss.path().trim_end_matches('/');
        let as_urls: Vec<String> = if ip.is_empty() {
            vec![
                format!("{io}/.well-known/oauth-authorization-server"),
                format!("{io}/.well-known/openid-configuration"),
            ]
        } else {
            vec![
                format!("{io}/.well-known/oauth-authorization-server{ip}"),
                format!("{io}/.well-known/openid-configuration{ip}"),
                format!("{io}{ip}/.well-known/openid-configuration"),
            ]
        };
        let meta = match self.first_json(&as_urls).await {
            Some(m) => {
                let s = |k: &str| m.get(k).and_then(Value::as_str).map(String::from);
                AsMeta {
                    authorization_endpoint: s("authorization_endpoint")
                        .ok_or("authorization server metadata has no authorization_endpoint")?,
                    token_endpoint: s("token_endpoint")
                        .ok_or("authorization server metadata has no token_endpoint")?,
                    registration_endpoint: s("registration_endpoint"),
                }
            }
            // 2025-03-26 fallback: default endpoints on the server's origin.
            None if prm.is_none() => AsMeta {
                authorization_endpoint: format!("{io}/authorize"),
                token_endpoint: format!("{io}/token"),
                registration_endpoint: Some(format!("{io}/register")),
            },
            None => {
                return Err(format!(
                    "couldn't read the authorization server's metadata ({issuer})"
                ));
            }
        };
        Ok(Discovery {
            meta,
            resource,
            scopes,
        })
    }

    /// Dynamic client registration (RFC 7591) as a public client.
    async fn register(
        &self,
        endpoint: &str,
        redirect: &str,
        scopes: &[String],
    ) -> Result<(String, Option<String>), String> {
        let mut body = serde_json::json!({
            "client_name": CLIENT_NAME,
            "redirect_uris": [redirect],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        });
        if !scopes.is_empty()
            && let Some(o) = body.as_object_mut()
        {
            o.insert("scope".into(), scopes.join(" ").into());
        }
        let resp = self
            .http
            .post(endpoint)
            .header("Content-Type", "application/json")
            .body(serde_json::to_vec(&body).map_err(|e| e.to_string())?)
            .send()
            .await
            .map_err(|e| format!("client registration: {e}"))?;
        let status = resp.status();
        let v: Value = match resp.bytes().await {
            Ok(b) => serde_json::from_slice(&b).unwrap_or(Value::Null),
            Err(_) => Value::Null,
        };
        if !status.is_success() {
            return Err(format!(
                "client registration refused (HTTP {}){}",
                status.as_u16(),
                oauth_error(&v)
            ));
        }
        let id = v
            .get("client_id")
            .and_then(Value::as_str)
            .ok_or("client registration returned no client_id")?;
        let secret = v
            .get("client_secret")
            .and_then(Value::as_str)
            .map(String::from);
        Ok((id.to_string(), secret))
    }

    async fn token_request(
        &self,
        endpoint: &str,
        form: &[(&str, &str)],
    ) -> Result<TokenResponse, (bool, String)> {
        let resp = self
            .http
            .post(endpoint)
            .header("Accept", "application/json")
            .form(form)
            .send()
            .await
            .map_err(|e| (false, format!("token request: {e}")))?;
        let status = resp.status();
        let v: Value = match resp.bytes().await {
            Ok(b) => serde_json::from_slice(&b).unwrap_or(Value::Null),
            Err(_) => Value::Null,
        };
        if !status.is_success() {
            // 400/401 = the grant itself was refused (invalid_grant, invalid_client).
            let refused = matches!(status.as_u16(), 400 | 401);
            return Err((
                refused,
                format!("token request failed (HTTP {}){}", status.as_u16(), oauth_error(&v)),
            ));
        }
        serde_json::from_value(v).map_err(|e| (false, format!("token response: {e}")))
    }

    /// Refresh under the per-key lock. `rejected`: the token the caller saw; when the
    /// stored token differs, someone else already refreshed and that one is returned.
    async fn refresh_grant(&self, key: &AuthKey, rejected: Option<&str>) -> Option<SecretString> {
        let lock = self.refresh_lock(key);
        let _g = lock.lock().await;
        let grant = self.load(key)?;
        if let Some(r) = rejected
            && r != grant.access_token
        {
            return Some(SecretString::from(grant.access_token));
        }
        let Some(rt) = grant.refresh_token.clone() else {
            if rejected.is_some() {
                self.drop_grant(key);
            }
            return None;
        };
        let mut form = vec![
            ("grant_type", "refresh_token"),
            ("refresh_token", rt.as_str()),
            ("client_id", grant.client_id.as_str()),
        ];
        if let Some(r) = &grant.resource {
            form.push(("resource", r.as_str()));
        }
        if let Some(s) = &grant.client_secret {
            form.push(("client_secret", s.as_str()));
        }
        match self.token_request(&grant.token_endpoint, &form).await {
            Ok(t) => {
                let g = Grant {
                    access_token: t.access_token,
                    refresh_token: t.refresh_token.or(Some(rt.clone())),
                    expires_at: t.expires_in.map(|s| now_unix().saturating_add(s)),
                    ..grant
                };
                if let Err(e) = self.save(key, &g) {
                    tracing::warn!(server = %key.server, error = %e, "MCP OAuth: couldn't store the refreshed token");
                }
                Some(SecretString::from(g.access_token))
            }
            Err((refused, e)) => {
                tracing::warn!(server = %key.server, error = %e, "MCP OAuth refresh failed");
                if refused {
                    self.drop_grant(key);
                }
                None
            }
        }
    }

    fn take_pending(&self, key: &AuthKey) -> CancellationToken {
        let t = self.cancel.child_token();
        if let Some(old) = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key.storage_key(), t.clone())
        {
            old.cancel();
        }
        t
    }
}

#[async_trait]
impl AuthProvider for McpOAuth {
    async fn token(&self, key: &AuthKey) -> Option<SecretString> {
        let g = self.load(key)?;
        if g.fresh() {
            return Some(SecretString::from(g.access_token));
        }
        self.refresh_grant(key, Some(&g.access_token)).await
    }

    async fn refresh(
        &self,
        key: &AuthKey,
        rejected: Option<&SecretString>,
        _www_authenticate: Option<&str>,
    ) -> Option<SecretString> {
        // No token was sent: nothing to refresh, sign-in is needed.
        let rejected = rejected?;
        self.refresh_grant(key, Some(rejected.expose_secret())).await
    }

    async fn begin(&self, key: &AuthKey, www_authenticate: Option<&str>) -> Result<String, String> {
        self.begin_with(key, www_authenticate, None).await
    }

    async fn begin_with(
        &self,
        key: &AuthKey,
        www_authenticate: Option<&str>,
        client: Option<OAuthClient>,
    ) -> Result<String, String> {
        let d = self.discover(&key.url, www_authenticate).await?;
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("loopback listener: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let redirect = format!("http://127.0.0.1:{port}/callback");

        let scopes = match &client {
            Some(c) if !c.scopes.is_empty() => c.scopes.clone(),
            _ => d.scopes.clone(),
        };
        let (client_id, client_secret) = match client {
            Some(c) => (
                c.client_id,
                c.client_secret.map(|s| s.expose_secret().to_string()),
            ),
            None => {
                let ep = d.meta.registration_endpoint.as_deref().ok_or(
                    "this server doesn't support automatic client registration: add an OAuth \
                     client ID to the connector (Advanced settings)",
                )?;
                self.register(ep, &redirect, &scopes).await?
            }
        };

        let verifier = random_b64(32)?;
        let challenge = b64(&Sha256::digest(verifier.as_bytes()));
        let state = random_b64(16)?;
        let mut auth_url = url::Url::parse(&d.meta.authorization_endpoint)
            .map_err(|e| format!("bad authorization_endpoint: {e}"))?;
        {
            let mut q = auth_url.query_pairs_mut();
            q.append_pair("response_type", "code")
                .append_pair("client_id", &client_id)
                .append_pair("redirect_uri", &redirect)
                .append_pair("state", &state)
                .append_pair("code_challenge", &challenge)
                .append_pair("code_challenge_method", "S256")
                .append_pair("resource", &d.resource);
            if !scopes.is_empty() {
                q.append_pair("scope", &scopes.join(" "));
            }
        }

        let stop = self.take_pending(key);
        let http = self.http.clone();
        let secrets = self.secrets.clone();
        let tx = self.authorized.clone();
        let key = key.clone();
        let timeout = self.login_timeout;
        let token_endpoint = d.meta.token_endpoint.clone();
        let resource = d.resource.clone();
        let me = McpOAuthHandle {
            http,
            secrets,
            token_endpoint,
        };
        self.tasks.spawn(async move {
            let code = tokio::select! {
                () = stop.cancelled() => return,
                r = tokio::time::timeout(timeout, receive_code(listener, &state)) => match r {
                    Ok(Ok(code)) => code,
                    Ok(Err(e)) => {
                        tracing::warn!(server = %key.server, error = %e, "MCP OAuth sign-in failed");
                        return;
                    }
                    Err(_) => {
                        tracing::info!(server = %key.server, "MCP OAuth sign-in timed out");
                        return;
                    }
                },
            };
            let mut form = vec![
                ("grant_type", "authorization_code"),
                ("code", code.as_str()),
                ("redirect_uri", redirect.as_str()),
                ("client_id", client_id.as_str()),
                ("code_verifier", verifier.as_str()),
                ("resource", resource.as_str()),
            ];
            if let Some(s) = &client_secret {
                form.push(("client_secret", s.as_str()));
            }
            match me.exchange(&form).await {
                Ok(t) => {
                    let g = Grant {
                        client_id: client_id.clone(),
                        client_secret: client_secret.clone(),
                        token_endpoint: me.token_endpoint.clone(),
                        resource: Some(resource.clone()),
                        access_token: t.access_token,
                        refresh_token: t.refresh_token,
                        expires_at: t.expires_in.map(|s| now_unix().saturating_add(s)),
                    };
                    let saved = serde_json::to_vec(&g)
                        .map_err(|e| e.to_string())
                        .and_then(|raw| {
                            me.secrets
                                .set(&McpOAuth::account(&key), &raw)
                                .map_err(|e| e.to_string())
                        });
                    match saved {
                        Ok(()) => {
                            tracing::info!(server = %key.server, "MCP OAuth sign-in complete");
                            let _ = tx.send(key);
                        }
                        Err(e) => {
                            tracing::warn!(server = %key.server, error = %e, "MCP OAuth: couldn't store the token");
                        }
                    }
                }
                Err(e) => {
                    tracing::warn!(server = %key.server, error = %e, "MCP OAuth code exchange failed");
                }
            }
        });
        Ok(auth_url.to_string())
    }

    fn has_token(&self, key: &AuthKey) -> bool {
        self.load(key).is_some()
    }

    fn forget(&self, key: &AuthKey) {
        if let Some(t) = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&key.storage_key())
        {
            t.cancel();
        }
        self.drop_grant(key);
    }

    fn authorized(&self) -> Option<broadcast::Receiver<AuthKey>> {
        Some(self.authorized.subscribe())
    }
}

/// What the sign-in task needs from [`McpOAuth`] (it outlives the `begin` call).
struct McpOAuthHandle {
    http: reqwest::Client,
    secrets: Arc<dyn SecretBackend>,
    token_endpoint: String,
}

impl McpOAuthHandle {
    async fn exchange(&self, form: &[(&str, &str)]) -> Result<TokenResponse, String> {
        let resp = self
            .http
            .post(&self.token_endpoint)
            .header("Accept", "application/json")
            .form(form)
            .send()
            .await
            .map_err(|e| format!("token request: {e}"))?;
        let status = resp.status();
        let v: Value = match resp.bytes().await {
            Ok(b) => serde_json::from_slice(&b).unwrap_or(Value::Null),
            Err(_) => Value::Null,
        };
        if !status.is_success() {
            return Err(format!(
                "token request failed (HTTP {}){}",
                status.as_u16(),
                oauth_error(&v)
            ));
        }
        serde_json::from_value(v).map_err(|e| format!("token response: {e}"))
    }
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn random_b64(n: usize) -> Result<String, String> {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).map_err(|e| format!("random: {e}"))?;
    Ok(b64(&b))
}

fn origin_str(u: &url::Url) -> String {
    u.origin().ascii_serialization()
}

/// The MCP server's canonical URI (lowercase scheme and host, no fragment).
fn canonical_resource(u: &url::Url) -> String {
    let mut c = u.clone();
    c.set_fragment(None);
    c.to_string()
}

/// `: error_description` from an OAuth error body, if any.
fn oauth_error(v: &Value) -> String {
    let e = v.get("error").and_then(Value::as_str);
    let d = v.get("error_description").and_then(Value::as_str);
    match (e, d) {
        (Some(e), Some(d)) => format!(": {e}: {d}"),
        (Some(e), None) => format!(": {e}"),
        (None, Some(d)) => format!(": {d}"),
        (None, None) => String::new(),
    }
}

/// A parameter of a `WWW-Authenticate: Bearer k="v", k2=v2` challenge.
fn challenge_param(header: &str, name: &str) -> Option<String> {
    let bytes = header.as_bytes();
    let mut from = 0;
    while let Some(i) = header[from..].find(name).map(|i| i + from) {
        let before_ok = i == 0 || matches!(bytes[i - 1], b' ' | b',' | b'\t');
        let rest = &header[i + name.len()..];
        let rest_t = rest.trim_start();
        if before_ok && let Some(v) = rest_t.strip_prefix('=') {
            let v = v.trim_start();
            return Some(if let Some(q) = v.strip_prefix('"') {
                q.split('"').next().unwrap_or("").to_string()
            } else {
                v.split([',', ' ']).next().unwrap_or("").to_string()
            });
        }
        from = i + name.len();
    }
    None
}

const DONE_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Genie</title>\
<p style=\"font-family:system-ui\">Connector signed in. You can close this window and return to Genie.</p>";
const FAIL_PAGE: &str = "<!doctype html><meta charset=utf-8><title>Genie</title>\
<p style=\"font-family:system-ui\">Sign-in failed. Return to Genie and try again.</p>";

/// Accept loopback requests until one carries `code` (or `error`) for our `state`.
async fn receive_code(listener: tokio::net::TcpListener, state: &str) -> Result<String, String> {
    loop {
        let (mut sock, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let mut buf = Vec::with_capacity(2048);
        let mut chunk = [0u8; 1024];
        while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 16 * 1024 {
            match tokio::time::timeout(Duration::from_secs(5), sock.read(&mut chunk)).await {
                Ok(Ok(n)) if n > 0 => buf.extend_from_slice(&chunk[..n]),
                _ => break,
            }
        }
        let head = String::from_utf8_lossy(&buf);
        let target = head
            .lines()
            .next()
            .and_then(|l| l.strip_prefix("GET "))
            .and_then(|l| l.split(' ').next())
            .unwrap_or("");
        let parsed = url::Url::parse(&format!("http://127.0.0.1{target}")).ok();
        let q = |k: &str| {
            parsed.as_ref().and_then(|u| {
                u.query_pairs()
                    .find(|(n, _)| n == k)
                    .map(|(_, v)| v.into_owned())
            })
        };
        let (code, err, st) = (q("code"), q("error"), q("state"));
        if code.is_none() && err.is_none() {
            let _ = sock
                .write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await;
            continue;
        }
        let ok = st.as_deref() == Some(state) && code.is_some();
        let page = if ok { DONE_PAGE } else { FAIL_PAGE };
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
            page.len()
        );
        let _ = sock.write_all(resp.as_bytes()).await;
        let _ = sock.shutdown().await;
        if st.as_deref() != Some(state) {
            return Err("sign-in response did not match this request (state)".into());
        }
        if let Some(e) = err {
            let desc = q("error_description").unwrap_or_default();
            return Err(format!("sign-in failed: {e} {desc}").trim().to_string());
        }
        return code.ok_or_else(|| "no authorization code".into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_challenge_params() {
        let h = r#"Bearer error="invalid_token", resource_metadata="https://x/.well-known/oauth-protected-resource", scope="a b""#;
        assert_eq!(
            challenge_param(h, "resource_metadata").as_deref(),
            Some("https://x/.well-known/oauth-protected-resource")
        );
        assert_eq!(challenge_param(h, "scope").as_deref(), Some("a b"));
        assert_eq!(challenge_param("Bearer realm=x, scope=read", "scope").as_deref(), Some("read"));
        assert_eq!(challenge_param("Bearer realm=x", "scope"), None);
        // `scope` inside another name doesn't match.
        assert_eq!(challenge_param("Bearer myscope=\"z\"", "scope"), None);
    }

    #[test]
    fn grant_debug_redacts() {
        let g = Grant {
            client_id: "c".into(),
            client_secret: Some("shh".into()),
            token_endpoint: "https://as/token".into(),
            resource: None,
            access_token: "AT-secret".into(),
            refresh_token: Some("RT-secret".into()),
            expires_at: Some(1),
        };
        let d = format!("{g:?}");
        assert!(!d.contains("AT-secret") && !d.contains("RT-secret") && !d.contains("shh"));
        assert!(!g.fresh());
    }

    #[test]
    fn canonical_resource_drops_fragment() {
        let u = url::Url::parse("HTTPS://Mcp.Example.com/mcp#x").unwrap_or_else(|_| unreachable!());
        assert_eq!(canonical_resource(&u), "https://mcp.example.com/mcp");
    }
}
