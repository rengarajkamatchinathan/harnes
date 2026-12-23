// Settings → Code: the pet studio. Left: the pet's name (click to rename), a live 3D view you can
// turn by dragging or with the arrows, and which pet (or none). Right: the wardrobe, a grid of the
// open slot's items (each accessory pictured on its own, worn on the big pet once picked), with a rail
// of slot tabs (hat, glasses, neck, board) at the edge. Looks are saved
// per pet (ui.codePetLooks) and every item is free. Pictures come from one shared offscreen
// renderer (petThumbs.ts); without WebGL the flat pet is shown and the lists show names only.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Icon, IconButton, Input, type IconName } from "@genie/ui";
import { t } from "../../i18n";
import { useApp } from "../context";
import { PenguinSvg, usePetLook } from "./CodeMascot";
import { MASCOT_KEY, NO_MASCOT, petById, PETS } from "./mascots";
import { canUseWebGL, CANVAS_OFFSET, CANVAS_SCALE, loadPenguin3d, type Framing } from "./pet3dCommon";
import type { Penguin3D } from "./penguin3d";
import { usePetThumb } from "./petThumbs";
import { cleanName, DEFAULT_LOOK, itemLabel, NAME_MAX, randomLook, sameLook, WARDROBE, type PetLook, type Slot } from "./wardrobe";

/** The stage's sprite box in px (the canvas is CANVAS_SCALE × this). */
const STAGE = 230;
const TURN_STEP = Math.PI / 4;

const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Arrow keys, Home and End move the choice in a radio group or tab list (and focus follows). */
function arrowPick<T extends string>(e: KeyboardEvent<HTMLElement>, ids: readonly T[], current: T, pick: (id: T) => void) {
  const i = Math.max(0, ids.indexOf(current));
  const next = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: ids.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  const id = ids[(next + ids.length) % ids.length];
  pick(id);
  requestAnimationFrame(() => e.currentTarget.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus());
}

export function PetStudio() {
  const app = useApp();
  const { pet, look } = usePetLook();
  const shown = app.ui.codeMascot === NO_MASCOT ? NO_MASCOT : pet;
  const gl = canUseWebGL();
  const stage = useRef<StageHandle | null>(null);

  const pick = (id: string) => {
    if (id === NO_MASCOT) return app.setUi({ codeMascot: NO_MASCOT });
    app.setUi({ codeMascot: id, codeMascotLast: id });
    stage.current?.hello();
  };
  const wear = (next: PetLook, hop = false) => {
    app.setUi({ codePetLooks: { ...app.ui.codePetLooks, [pet]: next } });
    if (hop) stage.current?.hello();
  };

  const ids = [NO_MASCOT, ...PETS.map((p) => p.id)];
  const names: Record<string, string> = { [NO_MASCOT]: t("code.pet.none"), ...Object.fromEntries(PETS.map((p) => [p.id, t(p.label)])) };
  return (
    <div className="studio">
      <section className={["studio__view", shown === NO_MASCOT ? "studio__view--off" : ""].filter(Boolean).join(" ")}>
        <PetName pet={pet} />
        {gl ? <Stage ref={stage} pet={pet} look={look} /> : <PenguinSvg size={STAGE * 0.7} look={look} />}
        <p className="studio__note">{shown === NO_MASCOT ? t("code.pet.hidden", { key: MASCOT_KEY }) : t("code.pet.hint", { key: MASCOT_KEY })}</p>
        <div className="studio__pick">
          <span className="studio__label" id="pet-pick-label">
            {t("code.pet.pick")}
          </span>
          <div className="g-segmented" role="radiogroup" aria-labelledby="pet-pick-label" onKeyDown={(e) => arrowPick(e, ids, shown, pick)}>
            {ids.map((id) => (
              <button key={id} type="button" role="radio" aria-checked={shown === id} aria-pressed={shown === id} tabIndex={shown === id ? 0 : -1} data-id={id} onClick={() => pick(id)}>
                {names[id]}
              </button>
            ))}
          </div>
        </div>
      </section>
      <Wardrobe pet={pet} look={look} gl={gl} onWear={wear} />
    </div>
  );
}

/** The pet's name, shown big on the stage; the pencil (or a click) turns it into a text field. */
function PetName({ pet }: { pet: string }) {
  const app = useApp();
  const fallback = t(petById(pet).name);
  const name = app.ui.codePetNames[pet] || fallback;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const save = () => {
    const v = cleanName(draft);
    const names = { ...app.ui.codePetNames };
    if (v && v !== fallback) names[pet] = v;
    else delete names[pet];
    app.setUi({ codePetNames: names });
    setEditing(false);
  };
  if (editing)
    return (
      <div className="pet-name">
        <Input
          autoFocus
          aria-label={t("code.pet.nameLabel")}
          className="pet-name__input"
          value={draft}
          maxLength={NAME_MAX}
          placeholder={fallback}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") {
              e.stopPropagation();
              setEditing(false);
            }
          }}
        />
      </div>
    );
  return (
    <div className="pet-name">
      <span className="pet-name__text">{name}</span>
      <span className="pet-name__kind">{t(petById(pet).label)}</span>
      <IconButton
        icon="edit"
        size="sm"
        label={t("code.pet.rename", { name })}
        onClick={() => {
          setDraft(name);
          setEditing(true);
        }}
      />
    </div>
  );
}

interface StageHandle {
  hello: () => void;
}

/** The live 3D pet: hovers and blinks; drag, the arrow buttons or the arrow keys turn it. */
function Stage({ pet, look, ref }: { pet: string; look: PetLook; ref: React.Ref<StageHandle> }) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const engine = useRef<Penguin3D | null>(null);
  const turn = useRef({ now: 0, to: 0, raf: 0 });
  const drag = useRef<{ x: number; from: number } | null>(null);
  const app = useApp();
  const name = app.ui.codePetNames[pet] || t(petById(pet).name);
  const [failed, setFailed] = useState(false);

  // The latest look, for the engine that mounts once three.js has loaded.
  const latest = useRef({ look, pet });
  latest.current = { look, pet };

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let e: Penguin3D | null = null;
    let gone = false;
    const tr = turn.current;
    loadPenguin3d().then(
      (m) => {
        if (gone) return;
        try {
          e = m.mountPenguin(host);
        } catch {
          setFailed(true);
          return;
        }
        e.setSize(STAGE);
        e.setState({ still: reducedMotion() });
        e.setLook(latest.current.look, latest.current.pet);
        e.setTurn(tr.now);
        engine.current = e;
      },
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
      cancelAnimationFrame(tr.raf);
      e?.dispose();
      engine.current = null;
    };
  }, []);
  useEffect(() => engine.current?.setLook(look, pet), [look, pet]);

  const hello = () => {
    if (!reducedMotion()) engine.current?.replay("hello");
  };
  useEffect(() => {
    if (typeof ref === "function") ref({ hello });
    else if (ref) ref.current = { hello };
  });

  const setTurn = (rad: number, animate: boolean) => {
    const tr = turn.current;
    tr.to = rad;
    cancelAnimationFrame(tr.raf);
    if (!animate || reducedMotion()) {
      tr.now = rad;
      engine.current?.setTurn(rad);
      return;
    }
    const step = () => {
      tr.now += (tr.to - tr.now) * 0.18;
      if (Math.abs(tr.to - tr.now) < 0.002) tr.now = tr.to;
      engine.current?.setTurn(tr.now);
      if (tr.now !== tr.to) tr.raf = requestAnimationFrame(step);
    };
    tr.raf = requestAnimationFrame(step);
  };
  const by = (d: number) => setTurn(turn.current.to + d, true);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, from: turn.current.now };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current) setTurn(drag.current.from + (e.clientX - drag.current.x) * 0.012, false);
  };
  const onUp = () => (drag.current = null);

  if (failed) return <PenguinSvg size={STAGE * 0.8} />;
  const px = STAGE * CANVAS_SCALE;
  return (
    <div className="pet-stage__row">
      <IconButton icon="chevronLeft" label={t("code.pet.turnLeft")} onClick={() => by(-TURN_STEP)} />
      <div
        className="pet-stage__view"
        role="img"
        aria-label={t("code.pet.stage", { name })}
        tabIndex={0}
        style={{ width: STAGE, height: STAGE }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onDoubleClick={() => setTurn(0, true)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            by(e.key === "ArrowLeft" ? -TURN_STEP : TURN_STEP);
          }
        }}
      >
        <span ref={hostRef} className="pet-stage__canvas" style={{ width: px, height: px, left: STAGE * CANVAS_OFFSET.left, top: STAGE * CANVAS_OFFSET.top }} />
      </div>
      <IconButton icon="chevronRight" label={t("code.pet.turnRight")} onClick={() => by(TURN_STEP)} />
    </div>
  );
}

const FRAMING: Record<Slot, Framing> = { hat: "hat", glasses: "glasses", neck: "neck", ears: "ears", board: "board" };
const SLOT_ICON: Record<Slot, IconName> = { hat: "hat", glasses: "glasses", neck: "ribbon", ears: "headphones", board: "disc" };
/** A tile's look: just this one item, nothing else worn, so the tile shows the accessory alone. */
const only = (look: PetLook, slot: Slot, id: string) => ({ ...DEFAULT_LOOK, board: look.board, [slot]: id }) as PetLook;

/** The wardrobe: a grid of the open slot's items, each pictured on its own, beside a rail of slot tabs. */
function Wardrobe({ pet, look, gl, onWear }: { pet: string; look: PetLook; gl: boolean; onWear: (next: PetLook, hop?: boolean) => void }) {
  const [tab, setTab] = useState<Slot>("hat");
  const slots = WARDROBE.map((w) => w.slot);
  const current = WARDROBE.find((w) => w.slot === tab)!;
  const choose = (id: string) => onWear({ ...look, [tab]: id } as PetLook);
  const on = look[tab];
  return (
    <section className="studio__closet" aria-label={t("code.pet.wardrobe")}>
      <div className="studio__items" id="pet-items" role="tabpanel" aria-labelledby={`pet-tab-${tab}`}>
        <div className="studio__head">
          <span className="studio__label">{t(current.label)}</span>
          <IconButton icon="sparkle" size="sm" label={t("code.pet.randomize")} onClick={() => onWear(randomLook(look), true)} />
          <IconButton icon="refresh" size="sm" label={t("code.pet.reset")} disabled={sameLook(look, DEFAULT_LOOK)} onClick={() => onWear(DEFAULT_LOOK)} />
        </div>
        <div className="studio__grid" role="radiogroup" aria-label={t(current.label)} onKeyDown={(e) => arrowPick(e, current.items, on, choose)}>
          {current.items.map((id) => (
            <button key={id} type="button" role="radio" aria-checked={on === id} tabIndex={on === id ? 0 : -1} data-id={id} className="studio__item" title={t(itemLabel(tab, id))} onClick={() => choose(id)}>
              {id === "none" ? (
                <span className="studio__thumb studio__thumb--none">
                  <Icon name="ban" size={22} />
                </span>
              ) : gl ? (
                <TileArt pet={pet} look={only(look, tab, id)} framing={FRAMING[tab]} solo />
              ) : (
                <span className="studio__thumb" />
              )}
              <span className="studio__item-label">{t(itemLabel(tab, id))}</span>
              {on === id && (
                <span className="studio__check" aria-hidden>
                  <Icon name="check" size={12} />
                </span>
              )}
            </button>
          ))}
        </div>
        {!gl && <p className="studio__note">{t("code.pet.flat")}</p>}
      </div>
      <div className="studio__rail" role="tablist" aria-orientation="vertical" aria-label={t("code.pet.wardrobe")} onKeyDown={(e) => arrowPick(e, slots, tab, setTab)}>
        {WARDROBE.map((w) => (
          <button
            key={w.slot}
            type="button"
            role="tab"
            id={`pet-tab-${w.slot}`}
            aria-controls="pet-items"
            aria-selected={tab === w.slot}
            tabIndex={tab === w.slot ? 0 : -1}
            data-id={w.slot}
            className="studio__slot"
            onClick={() => setTab(w.slot)}
          >
            <Icon name={SLOT_ICON[w.slot]} size={20} />
            <span className="studio__slot-label">{t(w.label)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function TileArt({ pet, look, framing, solo = false }: { pet: string; look: PetLook; framing: Framing; solo?: boolean }) {
  const url = usePetThumb(pet, look, framing, solo);
  return <span className="studio__thumb">{url ? <img src={url} alt="" /> : null}</span>;
}
