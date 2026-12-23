//! Structured artifact formats: `slides` (a deck) and `sheet` (a workbook), both JSON.
//!
//! The model writes them with the same tools as every artifact, so the engine checks each
//! new version here: [`validate`] parses it against the schema and returns a canonical
//! form, or a message the model can act on (the version is not stored). The canonical form
//! keeps edits small and unique for `artifact_update`: pretty-printed decks, and workbooks
//! with **one cell per line**, cells in row-then-column order.
//!
//! The desktop app renders and edits the same JSON (apps/desktop/src/ui/workspace).

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Artifact types with a JSON schema.
pub const STRUCTURED: &[&str] = &["slides", "sheet"];

/// Largest workbook, in cells.
pub const MAX_CELLS: usize = 200_000;
/// Largest deck, in slides.
pub const MAX_SLIDES: usize = 500;

/// Check `content` for artifact type `ty`. Structured types come back canonical; other
/// types are returned unchanged.
pub fn validate(ty: &str, content: &str) -> Result<String, String> {
    match ty {
        "slides" => parse_deck(content).map(|d| canonical_deck(&d)),
        "sheet" => parse_workbook(content).map(|w| canonical_workbook(&w)),
        _ => Ok(content.to_string()),
    }
}

/// An empty artifact of a type the app creates from the gallery.
pub fn empty(ty: &str) -> String {
    match ty {
        "slides" => canonical_deck(&Deck {
            v: 1,
            theme: None,
            slides: vec![],
        }),
        "sheet" => canonical_workbook(&Workbook {
            v: 1,
            sheets: vec![Sheet {
                name: "Sheet1".into(),
                ..Sheet::default()
            }],
        }),
        _ => String::new(),
    }
}

fn json_err(e: &serde_json::Error, what: &str) -> String {
    format!(
        "{what} is not valid: {e} (line {}, column {})",
        e.line(),
        e.column()
    )
}

// ------------------------------------------------------------------ slides

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Deck {
    #[serde(default = "one")]
    pub v: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theme: Option<String>,
    #[serde(default)]
    pub slides: Vec<Slide>,
}

fn one() -> u32 {
    1
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Layout {
    Title,
    TitleBullets,
    TwoColumn,
    Section,
    Quote,
    Image,
    Table,
    Blank,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Slide {
    #[serde(default)]
    pub id: String,
    pub layout: Layout,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bullets: Vec<Bullet>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<Column>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<Column>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub table: Option<Table>,
    /// A `data:image/…` URI (artifacts have no network).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// A bullet: plain text, or text with an indent level (0–3).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Bullet {
    Text(String),
    Item {
        text: String,
        #[serde(default)]
        level: u8,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Column {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub heading: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bullets: Vec<Bullet>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Table {
    pub rows: Vec<Vec<String>>,
    /// The first row is a header (default true).
    #[serde(default = "yes")]
    pub header: bool,
}

fn yes() -> bool {
    true
}

pub fn parse_deck(content: &str) -> Result<Deck, String> {
    let mut d: Deck = serde_json::from_str(content).map_err(|e| json_err(&e, "the slides JSON"))?;
    if d.v != 1 {
        return Err(format!("\"v\" must be 1, not {}", d.v));
    }
    if d.slides.len() > MAX_SLIDES {
        return Err(format!("a deck has at most {MAX_SLIDES} slides"));
    }
    let mut seen = HashSet::new();
    for (i, s) in d.slides.iter_mut().enumerate() {
        let at = || format!("slide {}", i + 1);
        if let Some(img) = &s.image
            && !img.is_empty()
            && !img.starts_with("data:image/")
        {
            return Err(format!(
                "{}: \"image\" must be a data:image/… URI (no network)",
                at()
            ));
        }
        for b in s
            .bullets
            .iter()
            .chain(s.left.iter().flat_map(|c| &c.bullets))
            .chain(s.right.iter().flat_map(|c| &c.bullets))
        {
            if let Bullet::Item { level, .. } = b
                && *level > 3
            {
                return Err(format!("{}: bullet level is 0–3", at()));
            }
        }
        if let Some(t) = &s.table
            && t.rows.iter().any(|r| r.len() != t.rows[0].len())
        {
            return Err(format!(
                "{}: every table row needs the same number of cells",
                at()
            ));
        }
        if s.id.trim().is_empty() || seen.contains(&s.id) {
            // Missing or duplicate ids are filled in (the app keys slides by id). A later
            // slide that already uses a generated id is renamed when it is reached.
            let mut k = i + 1;
            while seen.contains(&format!("s{k}")) {
                k += 1;
            }
            s.id = format!("s{k}");
        }
        seen.insert(s.id.clone());
    }
    Ok(d)
}

pub fn canonical_deck(d: &Deck) -> String {
    serde_json::to_string_pretty(d).unwrap_or_default()
}

// ------------------------------------------------------------------ sheet

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Workbook {
    #[serde(default = "one")]
    pub v: u32,
    pub sheets: Vec<Sheet>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sheet {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frozen: Option<Frozen>,
    /// Column widths by letter, e.g. `{"A": {"w": 160}}`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub cols: BTreeMap<String, Col>,
    #[serde(default)]
    pub cells: BTreeMap<String, Cell>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Frozen {
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rows: u32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub cols: u32,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Col {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fmt {
    Text,
    Number,
    Integer,
    Currency,
    Percent,
    Date,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Align {
    Left,
    Center,
    Right,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cell {
    /// A literal: string, number or boolean.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v: Option<Value>,
    /// A formula, starting with `=`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub f: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fmt: Option<Fmt>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<Align>,
}

/// `"B12"` → `(row 12, column 2)`; columns go to `XFD` (16384) like Excel.
pub fn parse_ref(r: &str) -> Option<(u32, u32)> {
    let split = r.find(|c: char| c.is_ascii_digit())?;
    let (letters, digits) = r.split_at(split);
    if letters.is_empty() || letters.len() > 3 || !letters.bytes().all(|b| b.is_ascii_uppercase()) {
        return None;
    }
    if digits.starts_with('0') || !digits.bytes().all(|b| b.is_ascii_digit()) || digits.len() > 7 {
        return None;
    }
    let col = letters
        .bytes()
        .fold(0u32, |n, b| n * 26 + u32::from(b - b'A' + 1));
    let row: u32 = digits.parse().ok()?;
    (col <= 16_384 && row <= 1_048_576).then_some((row, col))
}

fn col_letters(r: &str) -> bool {
    !r.is_empty() && r.len() <= 3 && r.bytes().all(|b| b.is_ascii_uppercase())
}

pub fn parse_workbook(content: &str) -> Result<Workbook, String> {
    let w: Workbook = serde_json::from_str(content).map_err(|e| json_err(&e, "the sheet JSON"))?;
    if w.v != 1 {
        return Err(format!("\"v\" must be 1, not {}", w.v));
    }
    if w.sheets.is_empty() {
        return Err("a workbook needs at least one sheet".into());
    }
    let mut names = HashSet::new();
    let mut total = 0;
    for s in &w.sheets {
        let name = s.name.trim();
        if name.is_empty() {
            return Err("every sheet needs a \"name\"".into());
        }
        if !names.insert(name.to_lowercase()) {
            return Err(format!("two sheets are named \"{name}\""));
        }
        if let Some(c) = s.cols.keys().find(|c| !col_letters(c)) {
            return Err(format!(
                "sheet \"{name}\": \"cols\" keys are column letters like \"A\", not \"{c}\""
            ));
        }
        for (r, c) in &s.cells {
            if parse_ref(r).is_none() {
                return Err(format!(
                    "sheet \"{name}\": \"{r}\" is not a cell reference like \"B12\""
                ));
            }
            if let Some(v) = &c.v
                && !(v.is_string() || v.is_number() || v.is_boolean())
            {
                return Err(format!(
                    "sheet \"{name}\" {r}: \"v\" is a string, number or boolean"
                ));
            }
            if let Some(f) = &c.f
                && !f.starts_with('=')
            {
                return Err(format!("sheet \"{name}\" {r}: a formula starts with \"=\""));
            }
        }
        total += s.cells.len();
    }
    if total > MAX_CELLS {
        return Err(format!("a workbook has at most {MAX_CELLS} cells"));
    }
    Ok(w)
}

/// Pretty JSON with one cell per line, cells in row-then-column order.
pub fn canonical_workbook(w: &Workbook) -> String {
    let s = |v: &dyn erased::Ser| v.json();
    let mut out = String::from("{\n  \"v\": 1,\n  \"sheets\": [");
    for (i, sh) in w.sheets.iter().enumerate() {
        out.push_str(if i == 0 { "\n    {\n" } else { ",\n    {\n" });
        out.push_str(&format!("      \"name\": {}", s(&sh.name.trim())));
        if let Some(f) = sh.frozen.as_ref().filter(|f| f.rows > 0 || f.cols > 0) {
            out.push_str(&format!(",\n      \"frozen\": {}", s(f)));
        }
        if !sh.cols.is_empty() {
            let mut cols: Vec<_> = sh.cols.iter().collect();
            cols.sort_by_key(|(k, _)| (k.len(), (*k).clone()));
            let body: Vec<String> = cols
                .iter()
                .map(|(k, c)| format!("{}: {}", s(k), s(*c)))
                .collect();
            out.push_str(&format!(",\n      \"cols\": {{ {} }}", body.join(", ")));
        }
        let mut cells: Vec<_> = sh
            .cells
            .iter()
            .filter_map(|(k, c)| parse_ref(k).map(|rc| (rc, k, c)))
            .collect();
        cells.sort_by_key(|(rc, _, _)| *rc);
        if cells.is_empty() {
            out.push_str(",\n      \"cells\": {}");
        } else {
            out.push_str(",\n      \"cells\": {");
            for (j, (_, k, c)) in cells.iter().enumerate() {
                out.push_str(if j == 0 { "\n" } else { ",\n" });
                out.push_str(&format!("        {}: {}", s(k), s(*c)));
            }
            out.push_str("\n      }");
        }
        out.push_str("\n    }");
    }
    out.push_str("\n  ]\n}\n");
    out
}

/// Compact JSON of any serializable value, without generic plumbing at each call site.
mod erased {
    pub trait Ser {
        fn json(&self) -> String;
    }
    impl<T: serde::Serialize + ?Sized> Ser for T {
        fn json(&self) -> String {
            serde_json::to_string(self).unwrap_or_else(|_| "null".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decks_validate_and_get_ids() {
        let d = r#"{"slides":[{"layout":"title","title":"Q3"},{"layout":"title-bullets","title":"Plan","bullets":["a",{"text":"b","level":1}]}]}"#;
        let out = validate("slides", d).unwrap();
        let back = parse_deck(&out).unwrap();
        assert_eq!(
            back.slides
                .iter()
                .map(|s| s.id.as_str())
                .collect::<Vec<_>>(),
            ["s1", "s2"]
        );
        assert!(out.contains("\n"), "pretty");
        assert_eq!(
            validate("slides", &out).unwrap(),
            out,
            "canonical is stable"
        );
        // Duplicate ids are renamed.
        let dup = r#"{"slides":[{"id":"x","layout":"blank"},{"id":"x","layout":"blank"}]}"#;
        let ids: Vec<String> = parse_deck(&validate("slides", dup).unwrap())
            .unwrap()
            .slides
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(ids[0], "x");
        assert_ne!(ids[1], "x");
    }

    #[test]
    fn deck_errors_name_the_problem() {
        let e = validate("slides", r#"{"slides":[{"layout":"hero"}]}"#).unwrap_err();
        assert!(e.contains("unknown variant `hero`"), "{e}");
        let e = validate(
            "slides",
            r#"{"slides":[{"layout":"title","colour":"red"}]}"#,
        )
        .unwrap_err();
        assert!(e.contains("unknown field `colour`"), "{e}");
        let e = validate(
            "slides",
            r#"{"slides":[{"layout":"image","image":"https://x/y.png"}]}"#,
        )
        .unwrap_err();
        assert!(e.contains("slide 1") && e.contains("data:image"), "{e}");
        let e = validate(
            "slides",
            r#"{"slides":[{"layout":"table","table":{"rows":[["a","b"],["c"]]}}]}"#,
        )
        .unwrap_err();
        assert!(e.contains("same number of cells"), "{e}");
        assert!(validate("slides", "{").unwrap_err().contains("line 1"));
    }

    #[test]
    fn workbooks_are_one_cell_per_line_in_row_order() {
        let w = r#"{"sheets":[{"name":"Budget","cells":{"A10":{"v":"Total"},"B2":{"v":5,"fmt":"currency"},"A2":{"v":"Rent"},"B10":{"f":"=SUM(B2:B9)","bold":true}},"cols":{"AA":{"w":80},"B":{"w":120}}}]}"#;
        let out = validate("sheet", w).unwrap();
        let cell_lines: Vec<&str> = out
            .lines()
            .filter(|l| l.trim_start().starts_with("\"A") || l.trim_start().starts_with("\"B"))
            .collect();
        assert_eq!(cell_lines.len(), 4);
        assert!(
            cell_lines[0].contains("\"A2\"")
                && cell_lines[1].contains("\"B2\"")
                && cell_lines[2].contains("\"A10\""),
            "{out}"
        );
        assert!(
            out.contains(r#""cols": { "B": {"w":120}, "AA": {"w":80} }"#),
            "{out}"
        );
        assert_eq!(
            parse_workbook(&out).unwrap(),
            parse_workbook(w).unwrap(),
            "round trip"
        );
        assert_eq!(validate("sheet", &out).unwrap(), out, "canonical is stable");
    }

    #[test]
    fn workbook_errors_name_the_problem() {
        let e = validate(
            "sheet",
            r#"{"sheets":[{"name":"S","cells":{"b2":{"v":1}}}]}"#,
        )
        .unwrap_err();
        assert!(e.contains("\"b2\" is not a cell reference"), "{e}");
        let e = validate(
            "sheet",
            r#"{"sheets":[{"name":"S","cells":{"B2":{"f":"SUM(A1)"}}}]}"#,
        )
        .unwrap_err();
        assert!(e.contains("starts with \"=\""), "{e}");
        let e = validate(
            "sheet",
            r#"{"sheets":[{"name":"S","cells":{"B2":{"v":[1]}}}]}"#,
        )
        .unwrap_err();
        assert!(e.contains("string, number or boolean"), "{e}");
        assert!(
            validate("sheet", r#"{"sheets":[]}"#)
                .unwrap_err()
                .contains("at least one sheet")
        );
        assert!(
            validate("sheet", r#"{"sheets":[{"name":"A"},{"name":"a"}]}"#)
                .unwrap_err()
                .contains("two sheets")
        );
        assert!(
            validate(
                "sheet",
                r#"{"sheets":[{"name":"S","cells":{"A1":{"x":1}}}]}"#
            )
            .unwrap_err()
            .contains("unknown field `x`")
        );
    }

    #[test]
    fn refs_and_empties() {
        assert_eq!(parse_ref("A1"), Some((1, 1)));
        assert_eq!(parse_ref("AB12"), Some((12, 28)));
        assert_eq!(parse_ref("XFD1048576"), Some((1_048_576, 16_384)));
        for bad in ["A0", "1A", "a1", "ABCD1", "XFE1", "A", "A01"] {
            assert_eq!(parse_ref(bad), None, "{bad}");
        }
        assert!(validate("slides", &empty("slides")).is_ok());
        assert!(
            validate("sheet", &empty("sheet"))
                .unwrap()
                .contains("Sheet1")
        );
        assert_eq!(validate("document", "# x").unwrap(), "# x");
    }
}
