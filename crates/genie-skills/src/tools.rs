//! Data for the `skill` and `skill_read` tools (06 §4.1, §9).
//!
//! `genie-skills` may not depend on `genie-tools` (01 §2.1 rule 3), so the `Tool` impls live
//! on the engine side. They are thin: name/description/schema from here, `kind = ReadOnly`,
//! availability = "≥ 1 skill in [`SkillCatalog::index`]", authorisation = the `skill.use`
//! permission check, and `execute` = [`run_skill`] / [`run_skill_read`].

use serde::Deserialize;
use serde_json::{Value, json};

use crate::catalog::{Invoker, SessionKind, SkillCatalog};
use crate::error::SkillError;
use crate::package::SkillTextFile;

pub const SKILL_TOOL: &str = "skill";
pub const SKILL_READ_TOOL: &str = "skill_read";
pub const SKILL_SAVE_TOOL: &str = "skill_save";

pub const SKILL_DESCRIPTION: &str = "Load a skill from <available_skills> by name. Returns the skill's instructions, its folder path and a list of its files. Load a matching skill before starting the task, then follow its instructions.";
pub const SKILL_READ_DESCRIPTION: &str = "Read a file inside a loaded skill's folder (for example references/guide.md). The path is relative to the skill folder.";

pub const SKILL_SAVE_DESCRIPTION: &str = "Install a skill the user asked you to create or change. Writes it to the user's Genie skills folder (~/.genie/skills/<name>), where it is available in every chat and project straight away; the result gives its folder. This is the only way to install a skill: a SKILL.md written anywhere else (for example the workspace) is never loaded. `skill_md` is the full SKILL.md, frontmatter included; `files` are extra text files such as references/*.md or scripts/*. Set `replace` to update a skill that already exists.";

pub fn skill_save_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "skill_md": {
                "type": "string",
                "description": "Full SKILL.md text, starting with `---` frontmatter that has `name` (lowercase letters, digits, hyphens) and `description`."
            },
            "files": {
                "type": "array",
                "description": "Optional extra files, paths relative to the skill folder (for example references/guide.md).",
                "items": {
                    "type": "object",
                    "properties": {
                        "path": {"type": "string"},
                        "content": {"type": "string"}
                    },
                    "required": ["path", "content"],
                    "additionalProperties": false
                }
            },
            "replace": {
                "type": "boolean",
                "description": "Overwrite an existing user skill with the same name. Default false."
            }
        },
        "required": ["skill_md"],
        "additionalProperties": false
    })
}

pub fn skill_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "name": {"type": "string", "description": "Skill name from <available_skills>."}
        },
        "required": ["name"],
        "additionalProperties": false
    })
}

pub fn skill_read_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "name": {"type": "string", "description": "Skill name."},
            "path": {"type": "string", "description": "File path relative to the skill folder."}
        },
        "required": ["name", "path"],
        "additionalProperties": false
    })
}

#[derive(Debug, Clone, Deserialize)]
pub struct SkillInput {
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SkillSaveFile {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SkillSaveInput {
    pub skill_md: String,
    #[serde(default)]
    pub files: Vec<SkillSaveFile>,
    #[serde(default)]
    pub replace: bool,
}

impl SkillSaveInput {
    /// All files of the skill, `SKILL.md` first. A `SKILL.md` in `files` is refused as a
    /// duplicate by the installer.
    pub fn text_files(&self) -> Vec<SkillTextFile> {
        let mut v = vec![SkillTextFile {
            path: crate::scan::SKILL_FILE.to_string(),
            content: self.skill_md.clone(),
        }];
        v.extend(self.files.iter().map(|f| SkillTextFile {
            path: f.path.clone(),
            content: f.content.clone(),
        }));
        v
    }
}

/// `skill_save` tool body: installs into the user root. Returns the result text.
pub fn run_skill_save(
    catalog: &mut SkillCatalog,
    input: &SkillSaveInput,
) -> Result<String, SkillError> {
    let r = catalog.save(&input.text_files(), input.replace)?;
    Ok(format!(
        "{} skill `{}` in {} (files: {}). It is available now: the model can load it with the          `skill` tool and the user can start it with `/{}`.",
        if r.replaced { "Updated" } else { "Installed" },
        r.id,
        r.path.display(),
        r.files.join(", "),
        r.id
    ))
}

#[derive(Debug, Clone, Deserialize)]
pub struct SkillReadInput {
    pub name: String,
    pub path: String,
}

/// `skill` tool body: the rendered `<skill>` block. The engine records `name` as an invoked
/// skill so it is re-injected after compaction.
pub fn run_skill(
    catalog: &SkillCatalog,
    input: &SkillInput,
    session: SessionKind,
) -> Result<String, SkillError> {
    Ok(catalog.load(&input.name, Invoker::Model, session)?.render())
}

/// `skill_read` tool body: the file text, with a note when it was cut at [`crate::MAX_READ`].
pub fn run_skill_read(
    catalog: &SkillCatalog,
    input: &SkillReadInput,
) -> Result<String, SkillError> {
    // `User`: a user-only skill the user attached must still have readable files. Policy
    // and the enabled switch apply either way.
    let f = catalog.read_file(&input.name, &input.path, Invoker::User)?;
    let mut s = f.content;
    if f.truncated {
        s.push_str(&format!(
            "\n[truncated: showing the first {} of {} bytes]",
            crate::MAX_READ,
            f.size
        ));
    }
    Ok(s)
}
