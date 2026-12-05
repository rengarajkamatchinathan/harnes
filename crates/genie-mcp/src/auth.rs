//! OAuth for remote servers, as a port (06 §7, D26).
//!
//! The flow itself (client id order static → Genie-hosted CIMD → dynamic registration,
//! loopback redirect on `127.0.0.1` and `localhost`, token storage, refresh 30 s before
//! expiry) lives behind [`AuthProvider`]; the transport only asks for the current token,
//! asks for a refresh once on `401`, and otherwise reports `needs_auth`.

use async_trait::async_trait;
use genie_secrets::SecretString;
use sha2::{Digest, Sha256};

/// Identifies a server's tokens: keyed by hash(name, url) (06 §7).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AuthKey {
    pub server: String,
    pub url: String,
}

impl AuthKey {
    pub fn new(server: &str, url: &str) -> AuthKey {
        AuthKey {
            server: server.to_string(),
            url: url.to_string(),
        }
    }

    /// The token-store key: hex SHA-256 of `name \0 url`.
    pub fn storage_key(&self) -> String {
        let mut h = Sha256::new();
        h.update(self.server.as_bytes());
        h.update([0]);
        h.update(self.url.as_bytes());
        hex::encode(h.finalize())
    }
}

#[async_trait]
pub trait AuthProvider: Send + Sync {
    /// The current access token, if one is stored (refreshed ahead of expiry by the
    /// provider).
    async fn token(&self, _key: &AuthKey) -> Option<SecretString> {
        None
    }

    /// The server rejected `rejected` with 401. Return a new token only if a refresh
    /// succeeded (and only refresh if the stored token is still `rejected`, so concurrent
    /// refreshes don't race); `None` puts the server in `needs_auth`.
    async fn refresh(
        &self,
        _key: &AuthKey,
        _rejected: Option<&SecretString>,
        _www_authenticate: Option<&str>,
    ) -> Option<SecretString> {
        None
    }

    /// Start an interactive authorisation (`mcp.auth`): returns the URL to open. When it
    /// completes, the caller restarts the server.
    async fn begin(
        &self,
        _key: &AuthKey,
        _www_authenticate: Option<&str>,
    ) -> Result<String, String> {
        Err("OAuth is not available".into())
    }

    /// [`AuthProvider::begin`] with a pre-registered client from the server's config
    /// (`"oauth": {"clientId", ...}`), for authorization servers without dynamic client
    /// registration. The default ignores the client.
    async fn begin_with(
        &self,
        key: &AuthKey,
        www_authenticate: Option<&str>,
        _client: Option<OAuthClient>,
    ) -> Result<String, String> {
        self.begin(key, www_authenticate).await
    }

    /// Whether a token is stored for `key` (shown as "signed in").
    fn has_token(&self, _key: &AuthKey) -> bool {
        false
    }

    /// Sign out: drop the stored tokens for `key`.
    fn forget(&self, _key: &AuthKey) {}

    /// Sign-ins that completed: the engine restarts the server named by each key.
    fn authorized(&self) -> Option<tokio::sync::broadcast::Receiver<AuthKey>> {
        None
    }
}

/// A pre-registered OAuth client (`mcpServers.<name>.oauth`).
#[derive(Clone)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: Option<SecretString>,
    pub scopes: Vec<String>,
}

impl std::fmt::Debug for OAuthClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OAuthClient")
            .field("client_id", &self.client_id)
            .field("client_secret", &self.client_secret.as_ref().map(|_| "[redacted]"))
            .field("scopes", &self.scopes)
            .finish()
    }
}

/// No OAuth: servers that answer 401 go to `needs_auth`.
pub struct NoAuth;

impl AuthProvider for NoAuth {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_key_depends_on_both() {
        let a = AuthKey::new("s", "https://a").storage_key();
        assert_eq!(a.len(), 64);
        assert_ne!(a, AuthKey::new("s", "https://b").storage_key());
        assert_ne!(a, AuthKey::new("t", "https://a").storage_key());
    }
}
