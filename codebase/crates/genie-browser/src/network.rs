//! **Local network access** (the Browser tab's ⋯ menu): whether pages may reach addresses on
//! this machine or the local network (localhost, 10/8, 172.16/12, 192.168/16, link-local,
//! `.local`, IPv6 ULA / link-local).
//!
//! Every page pauses requests to such addresses (`Fetch.enable` with [`PATTERNS`], set up in
//! `attach_page`); [`allow`] decides each one. Blocked (the default) stops a *public* page
//! from probing local services, while what the user or agent opens directly still works:
//!
//! - document loads (the address bar, a link, a dev server opened from the run list) pass;
//! - sub-resources pass when the page asking for them is itself local (a dev server's own
//!   scripts, its API on another port);
//! - anything else to a local address fails with `BlockedByClient`.

use serde_json::Value;
use std::net::{Ipv4Addr, Ipv6Addr};

/// `Fetch.enable` patterns: a superset of local addresses (`*://10.*` also matches
/// `10.example.com`); [`is_local_url`] makes the real decision.
pub const PATTERNS: &[&str] = &[
    "*://localhost*",
    "*://*.localhost*",
    "*://127.*",
    "*://10.*",
    "*://172.*",
    "*://192.168.*",
    "*://169.254.*",
    "*://0.0.0.0*",
    "*://[*",
    "*://*.local/*",
    "*://*.local:*",
    "*://*.local",
];

/// The `Fetch.enable` params for a page.
pub fn fetch_enable_params() -> Value {
    let patterns: Vec<Value> = PATTERNS
        .iter()
        .map(|p| serde_json::json!({"urlPattern": p, "requestStage": "Request"}))
        .collect();
    serde_json::json!({ "patterns": patterns })
}

/// Is `url`'s host on this machine or the local network?
pub fn is_local_url(url: &str) -> bool {
    let Ok(u) = url::Url::parse(url) else {
        return false;
    };
    match u.host() {
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            d == "localhost" || d.ends_with(".localhost") || d.ends_with(".local")
        }
        Some(url::Host::Ipv4(ip)) => is_local_v4(ip),
        Some(url::Host::Ipv6(ip)) => is_local_v6(ip),
        None => false,
    }
}

fn is_local_v4(ip: Ipv4Addr) -> bool {
    ip.is_loopback() || ip.is_private() || ip.is_link_local() || ip.is_unspecified()
}

fn is_local_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_local_v4(v4);
    }
    let first = ip.segments()[0];
    ip.is_loopback()
        || ip.is_unspecified()
        || (first & 0xfe00) == 0xfc00
        || (first & 0xffc0) == 0xfe80
}

/// A request header by name, any case.
fn header<'a>(headers: &'a Value, name: &str) -> Option<&'a str> {
    headers
        .as_object()?
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .and_then(|(_, v)| v.as_str())
}

/// Should a `Fetch.requestPaused` event continue? `allowed`: the setting is **Allowed**.
pub fn allow(params: &Value, allowed: bool) -> bool {
    if allowed {
        return true;
    }
    let req = &params["request"];
    let url = req["url"].as_str().unwrap_or("");
    if !is_local_url(url) || params["resourceType"].as_str() == Some("Document") {
        return true;
    }
    // Who asks: the CORS `Origin`, else the `Referer`. Neither (a `no-referrer` page): blocked.
    let headers = &req["headers"];
    header(headers, "Origin")
        .filter(|o| *o != "null")
        .or_else(|| header(headers, "Referer"))
        .is_some_and(is_local_url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn local_hosts() {
        for u in [
            "http://localhost:5173/",
            "http://app.localhost/",
            "http://127.0.0.1:8080/x",
            "http://10.1.2.3/",
            "http://172.20.0.1/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest",
            "http://0.0.0.0:3000/",
            "http://[::1]:3000/",
            "http://[fd00::1]/",
            "http://printer.local/",
        ] {
            assert!(is_local_url(u), "{u}");
        }
        for u in [
            "https://example.com/",
            "http://10.example.com/",
            "http://172.32.0.1/",
            "https://8.8.8.8/",
            "about:blank",
            "not a url",
        ] {
            assert!(!is_local_url(u), "{u}");
        }
    }

    fn paused(url: &str, kind: &str, headers: Value) -> Value {
        json!({"requestId": "1", "resourceType": kind, "request": {"url": url, "headers": headers}})
    }

    #[test]
    fn decisions() {
        // A public page probing localhost: blocked, unless the setting allows it.
        let probe = paused(
            "http://localhost:9000/",
            "Fetch",
            json!({"Origin": "https://evil.example"}),
        );
        assert!(!allow(&probe, false));
        assert!(allow(&probe, true));
        // No origin at all: blocked.
        assert!(!allow(
            &paused("http://127.0.0.1/x.png", "Image", json!({})),
            false
        ));
        // A dev server's own resources and its API on another port.
        assert!(allow(
            &paused(
                "http://localhost:5173/src/main.ts",
                "Script",
                json!({"referer": "http://localhost:5173/"})
            ),
            false
        ));
        assert!(allow(
            &paused(
                "http://localhost:8000/api",
                "XHR",
                json!({"Origin": "http://localhost:5173"})
            ),
            false
        ));
        // Opening a local page directly.
        assert!(allow(
            &paused("http://localhost:5173/", "Document", json!({})),
            false
        ));
        // Pattern false positives pass.
        assert!(allow(
            &paused("http://10.example.com/a.js", "Script", json!({})),
            false
        ));
    }
}
