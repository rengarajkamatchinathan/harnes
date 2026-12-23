//! `ask_user`: questions to the user inside the running turn (02 §7, `question` asks).
//!
//! The call raises an [`AskKind::Question`] ask on the turn ([`TurnCtx::ask_with`]): the turn
//! waits (durably, like a permission ask), the client shows the questions, and the answers
//! come back as this call's result, so the same turn goes on. Nothing is added to the
//! transcript as a user message. Closing the form without answering does not stop the turn
//! either: the result says the questions were skipped and the model carries on.
//!
//! The ask's `form` is a flat JSON Schema: one string property `q1..qN` per question, with
//! the question as `title`, its choices as `enum`, `x-multi` when several may be picked and
//! `x-order` for the order. The answer's `data` maps the same keys to the user's answers.
//!
//! [`TurnCtx::ask_with`]: crate::session::TurnCtx::ask_with

use std::borrow::Cow;
use std::sync::{Arc, OnceLock};

use async_trait::async_trait;
use genie_protocol::ask::{Ask, AskAnswer, AskKind, Decision};
use genie_tools::{
    Tool, ToolCtx, ToolEnv, ToolError, ToolKind, ToolOutput, parse_input, schema_of,
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::runtime::active::ActiveTurns;
use crate::runtime::browser::CanAnswer;

/// At most this many questions per call.
pub const MAX_QUESTIONS: usize = 4;
/// At most this many choices per question.
pub const MAX_OPTIONS: usize = 6;

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct AskUserInput {
    /// 1–4 questions, asked one after another in a single form.
    pub questions: Vec<QuestionInput>,
}

#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct QuestionInput {
    /// The question, ending with "?". Short and specific.
    pub question: String,
    /// 2–6 short choices when there are clear options. The user can always type their own
    /// answer instead, so don't add an "Other" choice.
    #[serde(default)]
    pub options: Vec<String>,
    /// The user may pick several of the options.
    #[serde(default)]
    pub multi: bool,
}

/// See the module docs.
pub struct AskUserTool {
    turns: Arc<ActiveTurns>,
    /// The daemon's view of attached clients: `false` when a client is watching the
    /// session but none of them can show a question form.
    can_answer: OnceLock<CanAnswer>,
    schema: Value,
}

impl AskUserTool {
    pub fn new(turns: Arc<ActiveTurns>) -> AskUserTool {
        AskUserTool {
            turns,
            can_answer: OnceLock::new(),
            schema: schema_of::<AskUserInput>(),
        }
    }

    pub fn set_can_answer(&self, f: CanAnswer) {
        let _ = self.can_answer.set(f);
    }
}

/// Trimmed, de-duplicated questions; `Err` lists what is wrong.
fn clean(input: AskUserInput) -> Result<Vec<QuestionInput>, ToolError> {
    let mut issues = Vec::new();
    if input.questions.is_empty() {
        issues.push("questions: give at least one question".to_string());
    }
    if input.questions.len() > MAX_QUESTIONS {
        issues.push(format!("questions: at most {MAX_QUESTIONS} per call"));
    }
    let mut out = Vec::new();
    for (i, q) in input.questions.into_iter().enumerate() {
        let question = q.question.trim().to_string();
        if question.is_empty() {
            issues.push(format!("questions[{i}].question is empty"));
        }
        let mut options: Vec<String> = Vec::new();
        for o in q.options {
            let o = o.trim().to_string();
            if !o.is_empty() && !options.contains(&o) {
                options.push(o);
            }
        }
        if options.len() == 1 {
            issues.push(format!(
                "questions[{i}].options: give 2–{MAX_OPTIONS} choices, or none"
            ));
        }
        if options.len() > MAX_OPTIONS {
            issues.push(format!(
                "questions[{i}].options: at most {MAX_OPTIONS} choices"
            ));
        }
        out.push(QuestionInput {
            question,
            multi: q.multi && !options.is_empty(),
            options,
        });
    }
    if issues.is_empty() {
        Ok(out)
    } else {
        Err(ToolError::invalid_input(issues))
    }
}

/// The ask's form (see the module docs).
pub fn question_form(questions: &[QuestionInput]) -> Value {
    let mut props = Map::new();
    let mut order = Vec::new();
    for (i, q) in questions.iter().enumerate() {
        let key = format!("q{}", i + 1);
        let mut p = Map::new();
        p.insert("type".into(), json!("string"));
        p.insert("title".into(), json!(q.question));
        if !q.options.is_empty() {
            p.insert("enum".into(), json!(q.options));
        }
        if q.multi {
            p.insert("x-multi".into(), json!(true));
        }
        props.insert(key.clone(), Value::Object(p));
        order.push(key);
    }
    json!({ "type": "object", "properties": props, "x-order": order })
}

/// One answer as text: a string, or a list joined with ", ".
fn answer_text(v: Option<&Value>) -> Option<String> {
    let s = match v? {
        Value::String(s) => s.trim().to_string(),
        Value::Array(a) => a
            .iter()
            .filter_map(|x| match x {
                Value::String(s) => Some(s.trim().to_string()),
                Value::Null => None,
                other => Some(other.to_string()),
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", "),
        Value::Null => String::new(),
        other => other.to_string(),
    };
    (!s.is_empty()).then_some(s)
}

/// The tool result the model reads.
pub fn answers_text(questions: &[QuestionInput], data: Option<&Value>) -> String {
    let lines: Vec<String> = questions
        .iter()
        .enumerate()
        .map(|(i, q)| {
            let a = answer_text(data.and_then(|d| d.get(format!("q{}", i + 1))))
                .unwrap_or_else(|| "(skipped)".into());
            format!("{}. {}\n   → {a}", i + 1, q.question)
        })
        .collect();
    format!(
        "The user answered:\n\n{}\n\nContinue with these answers in mind.",
        lines.join("\n")
    )
}

/// The result when the user closed the questions without answering.
pub const SKIPPED: &str = "The user skipped these questions without answering. Continue with your best judgment, say briefly what you assumed, and don't ask the same questions again.";

#[async_trait]
impl Tool for AskUserTool {
    fn name(&self) -> &str {
        "ask_user"
    }

    fn description(&self, _env: &ToolEnv) -> Cow<'_, str> {
        Cow::Borrowed(
            "Ask the user 1–4 questions and wait for the answers, which come back as this tool's result; the turn goes on afterwards. Use it whenever you need the user's input or a decision before you can continue (which option, which items, missing details), instead of ending your reply with questions. Give 2–6 short options when there are clear choices; the user can always type a different answer. Don't use it for yes/no permission to run a tool (tools ask for that themselves), or to ask whether your answer was helpful.",
        )
    }

    fn input_schema(&self) -> &Value {
        &self.schema
    }

    fn kind(&self) -> ToolKind {
        ToolKind::ReadOnly
    }

    async fn execute(&self, input: Value, ctx: ToolCtx) -> Result<ToolOutput, ToolError> {
        let input: AskUserInput = parse_input(input, &self.schema)?;
        let questions = clean(input)?;
        let sid = &ctx.env.session_id;
        if self
            .can_answer
            .get()
            .is_some_and(|f| !f(sid, AskKind::Question))
        {
            return Err(ToolError::failed(
                "This app can't show questions. Ask them in your reply as plain text and end your turn.",
            ));
        }
        let Some(turn) = self.turns.get(sid) else {
            return Err(ToolError::failed("no running turn to ask in"));
        };
        let mut ask = Ask::new("", "", AskKind::Question, "");
        ask.tool = Some("ask_user".into());
        ask.form = Some(question_form(&questions));
        let answer = tokio::select! {
            r = turn.ask_with(ask) => r,
            () = ctx.cancel.cancelled() => return Err(ToolError::Cancelled),
        };
        let answer = match answer {
            Ok(v) => serde_json::from_value::<AskAnswer>(v)
                .unwrap_or_else(|_| AskAnswer::decision(Decision::Cancel)),
            Err(_) => return Err(ToolError::Cancelled),
        };
        match answer.decision {
            Decision::Submit | Decision::Once | Decision::Always => Ok(ToolOutput::text(
                answers_text(&questions, answer.data.as_ref()),
            )),
            // Skipped: the turn goes on; the model carries on with its own judgment (like
            // Claude Code's question timeout) and does not ask the same thing again.
            _ => Ok(ToolOutput::text(SKIPPED)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn q(text: &str, options: &[&str], multi: bool) -> QuestionInput {
        QuestionInput {
            question: text.into(),
            options: options.iter().map(|s| s.to_string()).collect(),
            multi,
        }
    }

    #[test]
    fn form_has_one_property_per_question_in_order() {
        let f = question_form(&[
            q("Which week start?", &["Mon", "Sun"], false),
            q("Notes?", &[], false),
        ]);
        assert_eq!(f["x-order"], json!(["q1", "q2"]));
        assert_eq!(f["properties"]["q1"]["title"], "Which week start?");
        assert_eq!(f["properties"]["q1"]["enum"], json!(["Mon", "Sun"]));
        assert!(f["properties"]["q2"].get("enum").is_none());
    }

    #[test]
    fn answers_are_numbered_and_skips_marked() {
        let qs = [q("A?", &["x", "y"], true), q("B?", &[], false)];
        let t = answers_text(&qs, Some(&json!({"q1": ["x", "y"]})));
        assert_eq!(
            t,
            "The user answered:\n\n1. A?\n   → x, y\n2. B?\n   → (skipped)\n\nContinue with these answers in mind."
        );
    }

    #[test]
    fn bad_input_is_reported() {
        let err = clean(AskUserInput {
            questions: vec![q(" ", &["only"], false)],
        })
        .unwrap_err();
        let ToolError::InvalidInput { issues } = err else {
            panic!("expected invalid input");
        };
        assert_eq!(issues.len(), 2);
        assert!(clean(AskUserInput { questions: vec![] }).is_err());
    }

    #[test]
    fn options_are_trimmed_and_deduplicated() {
        let qs = clean(AskUserInput {
            questions: vec![q("Pick?", &[" a ", "a", "b", ""], true)],
        })
        .unwrap();
        assert_eq!(qs[0].options, ["a", "b"]);
        assert!(qs[0].multi);
    }
}
