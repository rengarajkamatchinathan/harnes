// Answer questions one step at a time: progress, option rows, a free-text box, Back / Next.
// `QuestionSteps` is the form itself. It is used by the `ask_user` ask card (answers go back
// into the running turn) and by `QuestionStepper`, the fallback under a finished reply that
// asked questions in its text (answers go out as a new message).
import { useEffect, useRef, useState } from "react";
import { Icon, IconButton } from "@genie/ui";
import { t } from "../../i18n";
import type { SessionStore } from "../../state/session";
import { useAppStatic } from "../context";
import { answerParts, formatAnswers, type Question } from "./questions";

/** Steppers the user closed ("answer in chat instead"), by message id. */
const dismissed = new Set<string>();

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
      await store.send([{ type: "text", text: formatAnswers(questions, answers.map((a) => a.join(" — "))) }]);
      close();
    } catch (e) {
      app.toast({ title: app.describeError(e), tone: "danger" });
    } finally {
      setSending(false);
    }
  };
  return <QuestionSteps questions={questions} busy={sending} onSubmit={submit} onDismiss={close} />;
}

/** The step-by-step form. `onSubmit` gets, per question, the picked choices then the typed text. */
export function QuestionSteps({ questions, busy, onSubmit, onDismiss, dismissLabel }: { questions: Question[]; busy: boolean; onSubmit: (answers: string[][]) => void | Promise<void>; onDismiss: () => void; dismissLabel?: string }) {
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => questions.map(() => ""));
  const [dir, setDir] = useState<"next" | "back">("next");
  const textRef = useRef<HTMLTextAreaElement>(null);

  const q = questions[step];
  const last = step === questions.length - 1;
  const hasAnswer = answerParts(picked[step], typed[step]).length > 0;

  // A question without options goes straight to the text box.
  useEffect(() => {
    if (!q.options.length) textRef.current?.focus();
  }, [step, q.options.length]);

  const toggle = (opt: string) =>
    setPicked((all) =>
      all.map((cur, i) => (i !== step ? cur : q.multi ? (cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt]) : cur[0] === opt ? [] : [opt])),
    );
  const go = (to: number) => {
    setDir(to > step ? "next" : "back");
    setStep(to);
  };
  const next = () => (last ? void onSubmit(questions.map((_, i) => answerParts(picked[i], typed[i]))) : go(step + 1));

  return (
    <section
      className="qstep"
      aria-label={t("qstep.title")}
      onKeyDown={(e) => {
        // 1–9 pick an option (outside the text box); Enter moves on.
        const el = e.target as HTMLElement;
        if (el.tagName !== "TEXTAREA" && /^[1-9]$/.test(e.key) && q.options[Number(e.key) - 1]) {
          e.preventDefault();
          toggle(q.options[Number(e.key) - 1]);
        } else if (e.key === "Enter" && !e.shiftKey && (el.tagName !== "TEXTAREA" || !typed[step].includes("\n"))) {
          e.preventDefault();
          if (!busy) next();
        }
      }}
    >
      <header className="qstep__head">
        <span className="qstep__count">{t("qstep.count", { n: step + 1, total: questions.length })}</span>
        <IconButton icon="x" size="sm" label={dismissLabel ?? t("qstep.dismiss")} disabled={busy} onClick={onDismiss} />
      </header>
      <div className="qstep__bar" aria-hidden>
        <span style={{ width: `${((step + 1) / questions.length) * 100}%` }} />
      </div>

      <div key={step} className={`qstep__body qstep__body--${dir}`}>
        <h3 className="qstep__q">{q.text}</h3>
        {q.options.length > 0 && (
          <div className="qstep__opts" role={q.multi ? "group" : "radiogroup"} aria-label={q.text}>
            {q.options.map((o, i) => {
              const on = picked[step].includes(o);
              return (
                <button key={o} type="button" role={q.multi ? "checkbox" : "radio"} aria-checked={on} className={`qstep__opt ${on ? "is-on" : ""}`} onClick={() => toggle(o)}>
                  <span className="qstep__key" aria-hidden>
                    {i + 1}
                  </span>
                  <span className="qstep__label">{o}</span>
                  <span className={`qstep__mark ${q.multi ? "qstep__mark--box" : ""}`} aria-hidden>
                    {on && <Icon name="check" size={12} />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <textarea
          ref={textRef}
          className="qstep__text"
          rows={2}
          value={typed[step]}
          placeholder={q.options.length ? t("qstep.other") : t("qstep.type")}
          aria-label={q.options.length ? t("qstep.other") : t("qstep.type")}
          onChange={(e) => setTyped((all) => all.map((v, i) => (i === step ? e.target.value : v)))}
        />
      </div>

      <footer className="qstep__foot">
        <button type="button" className="qstep__back" disabled={step === 0} onClick={() => go(step - 1)}>
          <Icon name="chevronLeft" size={14} /> {t("qstep.back")}
        </button>
        <span className="grow" />
        {!last && !hasAnswer && (
          <button type="button" className="qstep__skip" onClick={() => go(step + 1)}>
            {t("qstep.skip")}
          </button>
        )}
        <button type="button" className="qstep__next" disabled={busy} onClick={next}>
          {last ? t("qstep.send") : t("qstep.next")} <Icon name={last ? "send" : "chevronRight"} size={14} />
        </button>
      </footer>
    </section>
  );
}
