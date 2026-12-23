// Slides editor: a thumbnail rail (add, duplicate, delete, drag to reorder), the selected slide
// on a scaled stage with inline text editing, and a bottom bar for layout, theme and notes.
// Present mode is a full-window slideshow (arrows/Space, Esc to leave, N for notes).
import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Icon, IconButton, Menu, type MenuItem } from "@genie/ui";
import { t, type MsgKey } from "../../../i18n";
import { useAppOptional } from "../../context";
import type { EditOpts } from "../useArtifactDoc";
import { LAYOUTS, newSlide, parseDeck, serializeDeck, type Deck, type Layout, type Slide } from "../formats";
import { SlideView, STAGE_H, STAGE_W, useStageScale, type SlidePatch } from "./SlideView";
import { THEMES, themeOf, type Theme } from "./themes";

const MAX_IMAGE = 4 * 1024 * 1024;

const layoutItems = (onPick: (l: Layout) => void): MenuItem[] => LAYOUTS.map((l) => ({ id: l, label: t(`ws.layout.${l}` as MsgKey), onSelect: () => onPick(l) }));

export function SlidesEditor({
  content,
  onChange,
  readOnly,
  compact,
  presenting,
  onPresentEnd,
  onActiveSlide,
  busy,
  onUndo,
}: {
  content: string;
  onChange: (c: string, o?: EditOpts) => void;
  readOnly: boolean;
  /** Genie is editing: keep the bar in place (disabled) rather than hiding it. */
  busy?: boolean;
  onUndo?: () => void;
  compact?: boolean;
  presenting?: boolean;
  onPresentEnd?: () => void;
  onActiveSlide?: (i: number) => void;
}) {
  const app = useAppOptional();
  const deck = useMemo(() => parseDeck(content), [content]);
  const [sel, setSel] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const [stageRef, scale] = useStageScale<HTMLDivElement>("contain");
  const imageInput = useRef<HTMLInputElement>(null);

  const count = typeof deck === "string" ? 0 : deck.slides.length;
  const idx = Math.max(0, Math.min(sel, count - 1));
  useEffect(() => onActiveSlide?.(idx), [idx, onActiveSlide]);

  if (typeof deck === "string") return <div className="ws-invalid">{t("ws.invalid", { error: deck })}</div>;
  const theme = themeOf(deck.theme);
  const slide = deck.slides[idx] as Slide | undefined;

  const write = (f: (d: Deck) => void, opts?: EditOpts) => {
    if (readOnly) return;
    const next: Deck = structuredClone(deck);
    f(next);
    onChange(serializeDeck(next), opts);
  };
  const patch = (p: SlidePatch) =>
    write((d) => {
      const s = d.slides[idx];
      Object.assign(s, p);
      for (const k of Object.keys(p) as (keyof SlidePatch)[]) if (p[k] === undefined) delete s[k];
    });
  const add = (layout: Layout, at = idx + 1) => {
    write((d) => void d.slides.splice(at, 0, newSlide(layout, d.slides.map((s) => s.id))));
    setSel(at);
  };
  const duplicate = (i: number) => {
    write((d) => {
      const copy = { ...structuredClone(d.slides[i]), id: newSlide("blank", d.slides.map((s) => s.id)).id };
      d.slides.splice(i + 1, 0, copy);
    });
    setSel(i + 1);
  };
  // Deleting is one undo step and offers Undo right away (Delete on a thumbnail is easy to hit).
  const remove = (i: number) => {
    write((d) => void d.slides.splice(i, 1), { checkpoint: true });
    setSel(Math.max(0, i - 1));
    if (onUndo) app?.toast({ title: t("ws.slideDeleted"), tone: "info", duration: 6000, action: { label: t("common.undo"), run: onUndo } });
  };
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= count) return;
    write((d) => {
      const [s] = d.slides.splice(from, 1);
      d.slides.splice(to, 0, s);
    });
    setSel(to);
  };
  const pickImage = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > MAX_IMAGE) return;
    const r = new FileReader();
    r.onload = () => typeof r.result === "string" && patch({ image: r.result });
    r.readAsDataURL(file);
  };

  if (presenting && count) return <Presenter deck={deck} theme={theme} start={idx} onExit={(i) => (setSel(i), onPresentEnd?.())} />;

  if (!count)
    return (
      <div className="slideed slideed--empty">
        <div className="slideed__empty">
          <Icon name="slides" size={28} />
          <strong>{t("ws.slidesEmpty")}</strong>
          <p className="muted">{t("ws.slidesEmptyHint")}</p>
          {!readOnly && (
            <>
              <Button variant="primary" icon="plus" onClick={() => add("title", 0)}>
                {t("ws.addSlide")}
              </Button>
              <div className="slideed__themes" role="radiogroup" aria-label={t("ws.theme")}>
                {THEMES.map((th) => (
                  <ThemeSwatch key={th.id} theme={th} on={theme.id === th.id} onPick={() => write((d) => void (d.theme = th.id))} />
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    );

  return (
    <div className={`slideed ${compact ? "slideed--compact" : ""}`}>
      <div className="slideed__rail" role="listbox" aria-label={t("ws.slides")}>
        {deck.slides.map((s, i) => (
          <div
            key={s.id}
            role="option"
            aria-selected={i === idx}
            tabIndex={0}
            className={`slideed__thumb ${i === idx ? "is-on" : ""} ${drag === i ? "is-drag" : ""}`}
            draggable={!readOnly}
            onClick={() => setSel(i)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") (e.preventDefault(), setSel(Math.min(count - 1, i + 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setSel(Math.max(0, i - 1)));
              else if ((e.key === "Delete" || e.key === "Backspace") && !readOnly) remove(i);
            }}
            onDragStart={(e) => (setDrag(i), e.dataTransfer.setData("text/plain", String(i)), (e.dataTransfer.effectAllowed = "move"))}
            onDragOver={(e) => drag !== null && e.preventDefault()}
            onDrop={(e) => (e.preventDefault(), drag !== null && move(drag, i), setDrag(null))}
            onDragEnd={() => setDrag(null)}
          >
            <span className="slideed__num">{i + 1}</span>
            <Thumb slide={s} theme={theme} />
            {!readOnly && (
              <Menu
                label={t("ws.slideActions")}
                align="right"
                items={[
                  { id: "dup", label: t("ws.duplicate"), icon: "copy", onSelect: () => duplicate(i) },
                  { id: "up", label: t("ws.moveUp"), icon: "arrowUp", disabled: i === 0, onSelect: () => move(i, i - 1) },
                  { id: "down", label: t("ws.moveDown"), icon: "arrowDown", disabled: i === count - 1, onSelect: () => move(i, i + 1) },
                  { id: "del", label: t("ws.deleteSlide"), icon: "trash", danger: true, separatorBefore: true, onSelect: () => remove(i) },
                ]}
                trigger={(p) => (
                  <button className="slideed__more" aria-label={t("ws.slideActions")} onClick={(e) => e.stopPropagation()} {...p}>
                    <Icon name="more" size={14} />
                  </button>
                )}
              />
            )}
          </div>
        ))}
        {!readOnly && (
          <Menu
            label={t("ws.addSlide")}
            items={layoutItems((l) => add(l))}
            trigger={(p) => (
              <button className="slideed__add" {...p}>
                <Icon name="plus" size={14} /> {t("ws.addSlide")}
              </button>
            )}
          />
        )}
      </div>
      <div className="slideed__main">
        <div className="slideed__stage" ref={stageRef}>
          {slide && (
            <div className="slideed__frame" style={{ width: STAGE_W * scale, height: STAGE_H * scale }}>
              <SlideView key={slide.id} slide={slide} theme={theme} scale={scale} onEdit={readOnly ? undefined : patch} />
            </div>
          )}
        </div>
        {slide && (!readOnly || busy) && (
          <div className={`slideed__bar ${readOnly ? "is-disabled" : ""}`} role="toolbar" aria-label={t("ws.slideTools")} aria-disabled={readOnly || undefined}>
            <Menu
              label={t("ws.layout")}
              items={LAYOUTS.map((l) => ({ id: l, label: t(`ws.layout.${l}` as MsgKey), checked: slide.layout === l, onSelect: () => patch({ layout: l }) }))}
              trigger={(p) => (
                <button className="textbtn" {...p}>
                  <Icon name="layers" size={14} /> {t(`ws.layout.${slide.layout}` as MsgKey)} <Icon name="chevronDown" size={12} />
                </button>
              )}
            />
            <Menu
              label={t("ws.theme")}
              items={THEMES.map((th) => ({ id: th.id, label: th.name, checked: theme.id === th.id, onSelect: () => write((d) => void (d.theme = th.id)) }))}
              trigger={(p) => (
                <button className="textbtn" {...p}>
                  <Icon name="palette" size={14} /> {theme.name} <Icon name="chevronDown" size={12} />
                </button>
              )}
            />
            {slide.layout === "image" && (
              <>
                <Button size="sm" icon="image" onClick={() => imageInput.current?.click()}>
                  {slide.image ? t("ws.replaceImage") : t("ws.addImage")}
                </Button>
                <input ref={imageInput} type="file" accept="image/*" hidden onChange={(e) => (pickImage(e.target.files?.[0]), (e.target.value = ""))} />
              </>
            )}
            <span className="grow" />
            <span className="muted">{t("ws.slideOf", { n: idx + 1, total: count })}</span>
            <IconButton icon="chevronLeft" size="sm" label={t("ws.prevSlide")} disabled={idx === 0} onClick={() => setSel(idx - 1)} />
            <IconButton icon="chevronRight" size="sm" label={t("ws.nextSlide")} disabled={idx >= count - 1} onClick={() => setSel(idx + 1)} />
          </div>
        )}
        {slide && !compact && (
          <textarea
            className="slideed__notes"
            placeholder={t("ws.notesPlaceholder")}
            aria-label={t("ws.notes")}
            readOnly={readOnly}
            value={slide.notes ?? ""}
            onChange={(e) => patch({ notes: e.target.value || undefined })}
          />
        )}
      </div>
    </div>
  );
}

function Thumb({ slide, theme }: { slide: Slide; theme: Theme }) {
  const [ref, scale] = useStageScale<HTMLDivElement>("width");
  return (
    <div ref={ref} className="slideed__mini" aria-hidden>
      <SlideView slide={slide} theme={theme} scale={scale} placeholder={false} />
    </div>
  );
}

/** The first slide of a deck, for gallery cards. */
export function DeckThumb({ content }: { content: string }) {
  const deck = parseDeck(content);
  if (typeof deck === "string" || !deck.slides.length) return null;
  return <Thumb slide={deck.slides[0]} theme={themeOf(deck.theme)} />;
}

function ThemeSwatch({ theme, on, onPick }: { theme: Theme; on: boolean; onPick: () => void }) {
  return (
    <button role="radio" aria-checked={on} className={`slideed__swatch ${on ? "is-on" : ""}`} onClick={onPick} title={theme.name}>
      <span style={{ background: theme.heroBg, color: theme.heroFg, fontFamily: theme.headFont }}>Aa</span>
      <span style={{ background: theme.bg }}>
        <i style={{ background: theme.accent }} />
      </span>
      <small>{theme.name}</small>
    </button>
  );
}

function Presenter({ deck, theme, start, onExit }: { deck: Deck; theme: Theme; start: number; onExit: (i: number) => void }) {
  const [i, setI] = useState(start);
  const [notes, setNotes] = useState(false);
  const [ref, scale] = useStageScale<HTMLDivElement>("contain");
  const iRef = useRef(i);
  iRef.current = i;
  const n = deck.slides.length;
  useEffect(() => {
    const el = ref.current;
    void el?.requestFullscreen?.().catch(() => {});
    const onKey = (e: KeyboardEvent) => {
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) (e.preventDefault(), setI((x) => Math.min(n - 1, x + 1)));
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) (e.preventDefault(), setI((x) => Math.max(0, x - 1)));
      else if (e.key === "Home") setI(0);
      else if (e.key === "End") setI(n - 1);
      else if (e.key.toLowerCase() === "n") setNotes((v) => !v);
      else if (e.key === "Escape") onExit(iRef.current);
    };
    const onFs = () => !document.fullscreenElement && onExit(iRef.current);
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFs);
      if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);
  const s = deck.slides[i];
  return (
    <div className="present" ref={ref} onClick={(e) => (e.clientX > window.innerWidth / 3 ? setI(Math.min(n - 1, i + 1)) : setI(Math.max(0, i - 1)))} role="dialog" aria-label={t("ws.present")}>
      <div className="present__frame" style={{ width: STAGE_W * scale, height: STAGE_H * scale }}>
        <SlideView key={s.id} slide={s} theme={theme} scale={scale} placeholder={false} />
      </div>
      {notes && s.notes && <div className="present__notes">{s.notes}</div>}
      <div className="present__hud" onClick={(e) => e.stopPropagation()}>
        <span>
          {i + 1} / {n}
        </span>
        <IconButton icon="x" size="sm" label={t("ws.exitPresent")} onClick={() => onExit(i)} />
      </div>
    </div>
  );
}
