---
name: create-skill
description: Create or improve a Genie skill (a SKILL.md folder). Use when the user wants to package a repeatable workflow, checklist or house style as a skill.
metadata:
  publisher: genie
---
# Create a skill

A skill is a folder with a `SKILL.md` file and optional `references/`, `assets/` and `scripts/` folders.

1. Ask what the skill should help with, when it should be used, and one or two example requests. Skip questions the user already answered.
2. Pick a `name`: lowercase letters, digits and hyphens, at most 64 characters. The folder has the same name.
3. Write the frontmatter:
   - `name`
   - `description`: one or two sentences saying what the skill does **and when to use it**. Genie shows only this text to the model until the skill is loaded, so make the trigger clear. No angle brackets.
   - optional `disable-model-invocation: true` if only the user should start it with `/name`.
4. Write the body as short, ordered instructions. Put long reference material in `references/*.md` and say in the body when to read each file.
5. Scripts go in `scripts/`. In chat they are listed but not run; in Code mode and the CLI they run through the shell with the user's normal permissions.
6. Install it with the `skill_save` tool: pass the full SKILL.md as `skill_md` and any other files in `files`. This saves it to `~/.genie/skills/<name>/`, and it works at once in every chat and project. To change a skill that already exists, call `skill_save` again with `replace: true`.
7. Never write SKILL.md with the file `write`/`edit` tools or into the workspace, and never ask the user to move or install the folder themselves: Genie does not load skills from there. If `skill_save` fails, fix what the error says and call it again. If it is unavailable (turned off by the organisation), tell the user it can't be installed for that reason.
8. Tell the user the skill is installed, where it is, and that they can start it with `/name` or just ask for the task.
