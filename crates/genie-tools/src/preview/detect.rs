//! Dev servers a project can run before it has a `launch.json` entry (ticket 48, Claude
//! Desktop's "Dev server found. Each Run button saves its command…"): `package.json`
//! scripts in the project folder and one level below, with the framework and its port.

use std::path::Path;

use serde_json::Value;

use super::config::ServerConfig;
use super::pinned_port;

/// A runnable script found in the project.
#[derive(Debug, Clone, PartialEq)]
pub struct Detected {
    /// The entry it becomes (`name`, command, `cwd`, `port`).
    pub config: ServerConfig,
    /// "Next.js", "Vite" …
    pub framework: Option<String>,
}

/// Scripts that start a server, in the order they are offered.
const SCRIPTS: [&str; 4] = ["dev", "start", "serve", "preview"];

/// Runnable scripts of `root` and its direct subfolders (not `node_modules` or hidden ones).
pub fn detect(root: &Path) -> Vec<Detected> {
    let mut out = scripts_in(root, None);
    if let Ok(rd) = std::fs::read_dir(root) {
        let mut dirs: Vec<_> = rd
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| !n.starts_with('.') && n != "node_modules" && n != "target" && n != "dist")
            .collect();
        dirs.sort();
        for d in dirs {
            out.extend(scripts_in(&root.join(&d), Some(&d)));
        }
    }
    out
}

fn scripts_in(dir: &Path, sub: Option<&str>) -> Vec<Detected> {
    let Ok(text) = std::fs::read_to_string(dir.join("package.json")) else {
        return vec![];
    };
    let Ok(pkg) = serde_json::from_str::<Value>(&text) else {
        return vec![];
    };
    let Some(scripts) = pkg.get("scripts").and_then(Value::as_object) else {
        return vec![];
    };
    let has = |dep: &str| {
        ["dependencies", "devDependencies"]
            .iter()
            .any(|k| pkg.get(*k).and_then(|d| d.get(dep)).is_some())
    };
    let pm = package_manager(dir).or_else(|| sub.and_then(|_| dir.parent().and_then(package_manager))).unwrap_or("npm");
    SCRIPTS
        .iter()
        .filter_map(|s| scripts.get(*s).and_then(Value::as_str).map(|body| (*s, body)))
        // `vite build`, `tsc` … are not servers.
        .filter(|(_, body)| !body.trim_start().starts_with("tsc") && !body.contains(" build"))
        .map(|(script, body)| {
            let (framework, port) = framework(dir, body, &has);
            let name = match sub {
                Some(d) => format!("{d}-{script}"),
                None => script.to_string(),
            };
            Detected {
                config: ServerConfig {
                    name,
                    runtime_executable: Some(pm.into()),
                    runtime_args: vec!["run".into(), script.into()],
                    cwd: sub.map(String::from),
                    port,
                    ..ServerConfig::default()
                },
                framework,
            }
        })
        .collect()
}

/// The framework of `command` run in `dir` (for saved entries in the Run list).
pub fn framework_of(dir: &Path, command: &str) -> Option<String> {
    let pkg: Value = std::fs::read_to_string(dir.join("package.json"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null);
    let has = |dep: &str| {
        ["dependencies", "devDependencies"]
            .iter()
            .any(|k| pkg.get(*k).and_then(|d| d.get(dep)).is_some())
    };
    // `npm run dev` → the script's body.
    let body = command
        .split_whitespace()
        .last()
        .and_then(|s| pkg.get("scripts").and_then(|x| x.get(s)).and_then(Value::as_str))
        .unwrap_or(command);
    framework(dir, body, &has).0
}

/// npm / pnpm / yarn / bun from the lockfile.
fn package_manager(dir: &Path) -> Option<&'static str> {
    [("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lockb", "bun"), ("bun.lock", "bun"), ("package-lock.json", "npm")]
        .iter()
        .find(|(f, _)| dir.join(f).exists())
        .map(|(_, pm)| *pm)
}

/// The framework a script runs and the port it listens on.
fn framework(dir: &Path, body: &str, has: &dyn Fn(&str) -> bool) -> (Option<String>, Option<u16>) {
    let flag_port = || {
        let re = regex::Regex::new(r"(?:-p|--port)[ =](\d{2,5})").ok()?;
        re.captures(body)?.get(1)?.as_str().parse().ok()
    };
    let (name, default): (&str, Option<u16>) = if body.contains("next") || has("next") {
        ("Next.js", Some(3000))
    } else if body.contains("nuxt") || has("nuxt") {
        ("Nuxt", Some(3000))
    } else if body.contains("astro") || has("astro") {
        ("Astro", Some(4321))
    } else if body.contains("ng ") || has("@angular/core") {
        ("Angular", Some(4200))
    } else if body.contains("react-scripts") || has("react-scripts") {
        ("Create React App", Some(3000))
    } else if body.contains("remix") || has("@remix-run/dev") {
        ("Remix", Some(3000))
    } else if body.contains("vite") || has("vite") {
        ("Vite", Some(pinned_port(dir).unwrap_or(5173)))
    } else {
        return (None, flag_port());
    };
    (Some(name.into()), flag_port().or(default))
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn finds_next_and_a_tauri_vite_app_in_a_subfolder() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(
            d.path().join("package.json"),
            r#"{"scripts":{"dev":"next dev","start":"next start","build":"next build","lint":"eslint"},"dependencies":{"next":"15"}}"#,
        )
        .unwrap();
        std::fs::write(d.path().join("package-lock.json"), "{}").unwrap();
        let app = d.path().join("desktop");
        std::fs::create_dir(&app).unwrap();
        std::fs::write(app.join("package.json"), r#"{"scripts":{"dev":"vite","build":"tsc && vite build","tauri":"tauri"},"devDependencies":{"vite":"5"}}"#).unwrap();
        std::fs::write(app.join("vite.config.ts"), "export default { server: { port: 1420, strictPort: true } }").unwrap();
        std::fs::create_dir(d.path().join("node_modules")).unwrap();

        let found = detect(d.path());
        type Row = (String, String, Option<String>, Option<u16>, Option<String>);
        let rows: Vec<Row> = found
            .iter()
            .map(|f| (f.config.name.clone(), f.config.command_line().unwrap(), f.config.cwd.clone(), f.config.port, f.framework.clone()))
            .collect();
        assert_eq!(
            rows,
            [
                ("dev".into(), "npm run dev".into(), None, Some(3000), Some("Next.js".into())),
                ("start".into(), "npm run start".into(), None, Some(3000), Some("Next.js".into())),
                ("desktop-dev".into(), "npm run dev".into(), Some("desktop".into()), Some(1420), Some("Vite".into())),
            ]
        );
    }
}
