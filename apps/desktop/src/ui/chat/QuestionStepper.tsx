// The question card, docked above the composer (the pattern Cursor, Antigravity and Claude Code
// share): a tab per question, numbered option rows with a grey explanation, a "(Recommended)"
// tag, an "Other" row to type into, and for several questions a review step before submitting.
// `QuestionSteps` is the card itself. It is used by the `ask_user` ask card (answers go back
// into the running turn) and by `LastReplyQuestions`, the fallback for a finished reply that
// asked questions in its text (answers go out as a new message).
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, Icon, IconButton } from "@genie/ui";
import { t } from "../../i18n";
import type { SessionStore } from "../../state/session";
import { useAppStatic } from "../context";
import { answerParts, formatAnswers, optionView, parseQuestions, type Question } from "./questions";

/** Cards the user closed ("answer in chat instead"), by message id. */
const dismissed = new Set<string>();

/** The card for the latest reply when it asks the user several questions in its text. */
export function LastReplyQuestions({ store }: { store: SessionStore }) {
  const msgs = store.model.messages;
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== "assistant" || store.busy) return null;
  const text = last.parts
    .filter((p) => p.kind === "text")
    .map((p) => (p as { text: string }).text)
    .join("\n\n");
  const questions = parseQuestions(text);
  return questions ? <QuestionStepper key={last.id} messageId={last.id} questions={questions} store={store} /> : null;
}

export function QuestionStepper({ messageId, questions, store }: { messageId: string; questions: Question[]; store: SessionStore }) {
  const app = useAppStatic();
  const [open, setOpen] = useState(!dismissed.has(messageId));
  const [sending, setSending] = useState(false);
  if (!open) return null;
  const close = () => {
    dismissed.add(messageId);
    setOpen(false);
  };
  const submit = async (answers: string[][]) => {
    setSending(true);
    try {
      await store.send([{ type: "text", text: formatAnswers(questions, answers.map((a) => a.map((x) => optionView(x).text).join(" — "))) }]);
      close();
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    } finally {
      setSending(false);
    }
  };
  return <QuestionSteps questions={questions} busy={sending} onSubmit={submit} onDismiss={close} />;
}

const isTyping = (el: EventTarget | null) => el instanceof HTMLElement && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable);

/** The card. `onSubmit` gets, per question, the picked choices then the typed text. */
export function QuestionSteps({ questions, busy, onSubmit, onDismiss, dismissLabel }: { questions: Question[]; busy: boolean; onSubmit: (answers: string[][]) => void | Promise<void>; onDismiss: () => void; dismissLabel?: string }) {
  const n = questions.length;
  const several = n > 1;
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => questions.map(() => ""));
  const [collapsed, setCollapsed] = useState(false);
  const root = useRef<HTMLElement>(null);
  const otherRef = useRef<HTMLTextAreaElement>(null);

  // `step === n` is the review step (several questions only).
  const review = several && step >= n;
  const q = questions[Math.min(step, n - 1)];
  const answers = questions.map((_, i) => answerParts(picked[i], typed[i]));
  const hasAnswer = !review && answers[step].length > 0;
  const lastQ = step === n - 1;

  // Take the keyboard when the card appears, unless the user is typing a message.
  useEffect(() => {
    const el = document.activeElement as HTMLInputElement | null;
    if (!(isTyping(el) && (el?.value ?? el?.textContent ?? "").length > 0)) root.current?.focus({ preventScroll: true });
  }, []);
  // A question without options goes straight to the text box.
  useEffect(() => {
    if (!review && !q.options.length) otherRef.current?.focus();
  }, [step, review, q.options.length]);

  const go = (to: number) => {
    setCollapsed(false);
    setStep(Math.max(0, Math.min(to, several ? n : n - 1)));
  };
  const submit = () => void onSubmit(answers);
  // Next question, the review step, or (one question) submit.
  const advance = () => (review || (!several && lastQ) ? submit() : go(step + 1));
  const pick = (opt: string) => {
    if (q.multi) {
      setPicked((all) => all.map((cur, i) => (i !== step ? cur : cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt])));
      return;
    }
    // A single choice replaces any typed answer and moves on (one question waits for Submit).
    setPicked((all) => all.map((cur, i) => (i !== step ? cur : cur[0] === opt ? [] : [opt])));
    setTyped((all) => all.map((v, i) => (i === step ? "" : v)));
    if (several && picked[step][0] !== opt) go(step + 1);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (busy || e.altKey || e.ctrlKey || e.metaKey) return;
    const inText = isTyping(e.target);
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      advance();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (inText && typed[step]) setTyped((all) => all.map((v, i) => (i === step ? "" : v)));
      else if (review) go(n - 1);
      else if (several) go(step + 1);
      else onDismiss();
    } else if (inText) {
      return;
    } else if (/^[1-9]$/.test(e.key) && !review) {
      const k = Number(e.key) - 1;
      if (q.options[k] !== undefined) {
        e.preventDefault();
        pick(q.options[k]);
      } else if (k === q.options.length) {
        e.preventDefault();
        otherRef.current?.focus();
      }
    } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && several) {
      e.preventDefault();
      go(step + (e.key === "ArrowRight" ? 1 : -1));
    }
  };

  const otherKey = q.options.length + 1;
  const hint = review
    ? t("qstep.keysReview")
    : q.options.length
      ? t(q.multi ? "qstep.keysMulti" : several ? "qstep.keys" : "qstep.keysOne", { last: otherKey })
      : t("qstep.keysText");

  return (
    <section ref={root} className={`qcard${collapsed ? " is-collapsed" : ""}`} aria-label={t("qstep.title")} tabIndex={-1} onKeyDown={onKeyDown} aria-busy={busy}>
      <header className="qcard__head">
        {several ? (
          <div className="qcard__tabs" role="tablist" aria-label={t("qstep.title")}>
            {questions.map((qq, i) => (
              <button key={i} type="button" role="tab" aria-selected={i === step} className={`qcard__tab${i === step ? " is-on" : ""}`} title={qq.text} onClick={() => go(i)}>
                <span className={`qcard__tabmark${answers[i].length ? " is-done" : ""}`} aria-hidden>
                  {answers[i].length ? <Icon name="check" size={12} /> : null}
                </span>
                {qq.header || t("qstep.tab", { n: i + 1 })}
              </button>
            ))}
            <button type="button" role="tab" aria-selected={review} className={`qcard__tab${review ? " is-on" : ""}`} onClick={() => go(n)}>
              {t("qstep.submitTab")}
            </button>
          </div>
        ) : (
          <span className="qcard__label">
            <Icon name="info" size={14} /> {t("qstep.asks")}
          </span>
        )}
        <span className="grow" />
        <IconButton icon="chevronDown" size="sm" className="qcard__fold" label={collapsed ? t("qstep.expand") : t("qstep.collapse")} onClick={() => setCollapsed((c) => !c)} />
        <IconButton icon="x" size="sm" label={dismissLabel ?? t("qstep.dismiss")} disabled={busy} onClick={onDismiss} />
      </header>

      {!collapsed && (
        <>
          {review ? (
            <div className="qcard__body">
              <h3 className="qcard__q">{t("qstep.reviewTitle")}</h3>
              <dl className="qcard__review">
                {questions.map((qq, i) => (
                  <div key={i} className="qcard__reviewrow">
                    <dt title={qq.text}>{qq.header || t("qstep.tab", { n: i + 1 })}</dt>
                    <dd className={answers[i].length ? "" : "is-skipped"}>{answers[i].length ? answers[i].map((a) => optionView(a).text).join(", ") : t("qstep.skipped")}</dd>
                    <button type="button" className="qcard__change" onClick={() => go(i)}>
                      {t("qstep.change")}
                    </button>
                  </div>
                ))}
              </dl>
            </div>
          ) : (
            <div key={step} className="qcard__body">
              <h3 className="qcard__q">
                {q.text}
                {q.multi && q.options.length > 0 && <span className="qcard__multi"> {t("qstep.multi")}</span>}
              </h3>
              <div className="qcard__opts" role={q.multi ? "group" : "radiogroup"} aria-label={q.text}>
                {q.options.map((o, i) => {
                  const on = picked[step].includes(o);
                  const v = optionView(o);
                  const detail = q.details?.[i];
                  return (
                    <button key={o} type="button" role={q.multi ? "checkbox" : "radio"} aria-checked={on} className={`qcard__opt${on ? " is-on" : ""}`} onClick={() => pick(o)}>
                      <span className="qcard__key" aria-hidden>
                        {i + 1}
                      </span>
                      <span className="qcard__text">
                        <span className="qcard__label2">
                          {v.text}
                          {v.recommended && <span className="qcard__rec">{t("qstep.recommended")}</span>}
                        </span>
                        {detail && <span className="qcard__detail">{detail}</span>}
                      </span>
                      <span className="qcard__tick" aria-hidden>
                        {on && <Icon name="check" size={14} />}
                      </span>
                    </button>
                  );
                })}
                <label className={`qcard__opt qcard__other${typed[step].trim() ? " is-on" : ""}`}>
                  <span className="qcard__key" aria-hidden>
                    {otherKey}
                  </span>
                  <textarea
                    ref={otherRef}
                    rows={1}
                    value={typed[step]}
                    placeholder={q.options.length ? t("qstep.other") : t("qstep.type")}
                    aria-label={q.options.length ? t("qstep.other") : t("qstep.type")}
                    onChange={(e) => {
                      const v = e.target.value;
                      setTyped((all) => all.map((x, i) => (i === step ? v : x)));
                      // Typing an answer to a single-choice question replaces the pick.
                      if (!q.multi && v.trim()) setPicked((all) => all.map((cur, i) => (i === step ? [] : cur)));
                    }}
                  />
                </label>
              </div>
            </div>
          )}

          <footer className="qcard__foot">
            <span className="qcard__hint">{hint}</span>
            {review ? (
              <Button variant="ghost" className="qcard__ghost" onClick={() => go(n - 1)}>
                {t("qstep.back")}
              </Button>
            ) : (
              several && (
                <Button variant="ghost" className="qcard__ghost" onClick={() => go(step + 1)}>
                  {t("qstep.skip")}
                </Button>
              )
            )}
            <Button variant="primary" className="qcard__primary" disabled={busy || (!several && !hasAnswer)} onClick={advance}>
              {review || !several ? t("qstep.send") : lastQ ? t("qstep.review") : t("qstep.next")}
              <kbd aria-hidden>↵</kbd>
            </Button>
          </footer>
        </>
      )}
    </section>
  );
}
