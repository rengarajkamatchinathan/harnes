// Core components (05 §6, §11). React on the tokens; popovers (menu, select, tooltip) use Radix
// primitives (D19) for positioning, focus and keyboard handling so app code doesn't have to.
import {
  createContext,
  Fragment,
  useContext,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type Ref,
  type InputHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type TextareaHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import * as RMenu from "@radix-ui/react-dropdown-menu";
import * as RSelect from "@radix-ui/react-select";
import * as RTooltip from "@radix-ui/react-tooltip";
import { Icon, type IconName } from "./icons";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** `link` is an inline text action (accent text, underline on hover), sized to its text. */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "link";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md";
  icon?: IconName;
}

export function Button({ variant = "secondary", size = "md", icon, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx("g-btn", `g-btn--${variant}`, size === "sm" && "g-btn--sm", className)} {...rest}>
      {icon && <Icon name={icon} />}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** Accessible name (also the tooltip). */
  label: string;
  variant?: ButtonVariant;
  size?: "sm" | "md";
}

export function IconButton({ icon, label, variant = "ghost", size = "md", className, type = "button", tooltip = true, shortcut, ...rest }: IconButtonProps & { tooltip?: boolean; shortcut?: string }) {
  const btn = (
    <button type={type} aria-label={label} className={cx("g-btn", "g-btn--icon", `g-btn--${variant}`, size === "sm" && "g-btn--sm", className)} {...rest}>
      <Icon name={icon} />
    </button>
  );
  return tooltip ? (
    <Tooltip content={label} shortcut={shortcut}>
      {btn}
    </Tooltip>
  ) : (
    btn
  );
}

/* ---------- Tooltip (Radix) ---------- */

const TooltipScope = createContext(false);

/** One shared tooltip delay group for the app (hovering from one icon to the next shows at once). */
export function UiProvider({ children }: { children: ReactNode }) {
  return (
    <RTooltip.Provider delayDuration={450} skipDelayDuration={300}>
      <TooltipScope.Provider value={true}>{children}</TooltipScope.Provider>
    </RTooltip.Provider>
  );
}

/** Hover/focus tooltip in a portal, collision-aware. `children` must be one element that takes a ref. */
export function Tooltip({ content, shortcut, side = "bottom", children }: { content: ReactNode; shortcut?: string; side?: "top" | "bottom" | "left" | "right"; children: ReactElement }) {
  const scoped = useContext(TooltipScope);
  const tip = (
    <RTooltip.Root>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content className="g-tooltip" side={side} sideOffset={6} collisionPadding={8}>
          {content}
          {shortcut && <span className="g-tooltip__kbd">{shortcut}</span>}
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
  return scoped ? tip : <RTooltip.Provider delayDuration={450}>{tip}</RTooltip.Provider>;
}

/** A text input; `ref` reaches the `<input>` (React 19 passes it as a prop). */
export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input className={cx("g-input", className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx("g-textarea", className)} {...rest} />;
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export interface SelectProps {
  options: SelectOption[];
  value?: string;
  onChange?: (value: string) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
  style?: CSSProperties;
  placeholder?: string;
  "aria-label"?: string;
}

// Radix Select reserves "" for "no value"; map it to a sentinel so "" stays a real option.
const EMPTY = "\u0000empty";
const toRadix = (v: string) => (v === "" ? EMPTY : v);
const fromRadix = (v: string) => (v === EMPTY ? "" : v);

/** Custom dropdown (Radix Select): keyboard + typeahead, popover in a portal; `group` adds section labels. */
export function Select({ options, value, onChange, disabled, id, className, style, placeholder, "aria-label": ariaLabel }: SelectProps) {
  const groups = new Map<string, SelectOption[]>();
  for (const o of options) {
    const g = o.group ?? "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push(o);
  }
  const current = options.find((o) => o.value === value);
  const render = (o: SelectOption) => (
    <RSelect.Item key={o.value} value={toRadix(o.value)} disabled={o.disabled} className="g-menu__item g-select__item">
      <RSelect.ItemText>{o.label}</RSelect.ItemText>
      <RSelect.ItemIndicator className="g-menu__check">
        <Icon name="check" />
      </RSelect.ItemIndicator>
    </RSelect.Item>
  );
  return (
    <RSelect.Root value={value === undefined ? undefined : toRadix(value)} onValueChange={(v) => onChange?.(fromRadix(v))} disabled={disabled}>
      <RSelect.Trigger id={id} className={cx("g-select", className)} style={style} aria-label={ariaLabel}>
        <span className="g-select__value">{current?.label ?? placeholder ?? ""}</span>
        <RSelect.Icon className="g-select__chev">
          <Icon name="chevronDown" size={14} />
        </RSelect.Icon>
      </RSelect.Trigger>
      <RSelect.Portal>
        <RSelect.Content className="g-menu__list g-select__list" position="popper" sideOffset={4} collisionPadding={8}>
          <RSelect.Viewport>
            {[...groups.entries()].map(([g, opts]) =>
              g ? (
                <RSelect.Group key={g}>
                  <RSelect.Label className="g-menu__label">{g}</RSelect.Label>
                  {opts.map(render)}
                </RSelect.Group>
              ) : (
                opts.map(render)
              ),
            )}
          </RSelect.Viewport>
        </RSelect.Content>
      </RSelect.Portal>
    </RSelect.Root>
  );
}

export interface SwitchProps {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  id?: string;
  "aria-label"?: string;
}

export function Switch({ checked, onChange, label, disabled, id, ...aria }: SwitchProps) {
  const auto = useId();
  const sid = id ?? auto;
  return (
    <span className="g-switch">
      <button
        id={sid}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={aria["aria-label"]}
        disabled={disabled}
        className="g-switch__track"
        onClick={() => onChange(!checked)}
      />
      {label && <label htmlFor={sid}>{label}</label>}
    </span>
  );
}

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

export function Badge({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={cx("g-badge", tone !== "neutral" && `g-badge--${tone}`)} title={title}>
      {children}
    </span>
  );
}

export function Chip({ children, onRemove, removeLabel, icon, title }: { children: ReactNode; onRemove?: () => void; removeLabel?: string; icon?: IconName; title?: string }) {
  return (
    <span className="g-chip" title={title}>
      {icon && <Icon name={icon} />}
      <span className="g-chip__text">{children}</span>
      {onRemove && <IconButton icon="x" label={removeLabel ?? "Remove"} size="sm" onClick={onRemove} />}
    </span>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("g-card", className)}>{children}</div>;
}

export function Banner({
  tone = "info",
  icon,
  children,
  actions,
  role,
}: {
  tone?: "info" | "warning" | "danger" | "success" | "neutral";
  icon?: IconName;
  children: ReactNode;
  actions?: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <div className={cx("g-banner", tone !== "info" && `g-banner--${tone}`)} role={role ?? (tone === "danger" ? "alert" : "status")}>
      {icon && <Icon name={icon} />}
      <div className="g-banner__body">{children}</div>
      {actions && <div className="g-banner__actions">{actions}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return <span className="g-spinner" role="progressbar" aria-label={label ?? "Loading"} />;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Modal dialog: focus moves in, Tab is trapped, Esc closes, focus returns on close.
 * `dirty` (unsaved input): a click on the backdrop no longer closes it, and Esc needs a second
 * press, so a stray click or key never throws away what was typed.
 */
export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  width,
  dirty,
}: {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  dirty?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [escArmed, setEscArmed] = useState(false);
  useEffect(() => {
    if (!escArmed) return;
    const h = setTimeout(() => setEscArmed(false), 2000);
    return () => clearTimeout(h);
  }, [escArmed]);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? ref.current)?.focus();
    return () => prev?.focus?.();
  }, [open]);
  if (!open) return null;
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (dirty && !escArmed) return setEscArmed(true);
      onClose();
    } else if (e.key === "Tab" && ref.current) {
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  // Portalled to <body> so a dialog opened from inside a clipped, masked or transformed
  // container (e.g. a sidebar row's ⋯ menu) still covers the whole window. React events still
  // bubble to the owner through a portal, so stop them at the backdrop: a right-click or click
  // inside the dialog must not trigger the row's own handlers.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const node = (
    <div
      className="g-dialog__backdrop"
      onMouseDown={(e) => {
        stop(e);
        if (e.target === e.currentTarget && !dirty) onClose();
      }}
      onClick={stop}
      onContextMenu={stop}
      onPointerDown={stop}
    >
      <div
        ref={ref}
        className="g-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKey}
        style={width ? { width: `min(${width}px, calc(100vw - 32px))` } : undefined}
      >
        <h2 id={titleId} className="g-dialog__title">
          {title}
        </h2>
        {children}
        {dirty && escArmed && (
          <div className="g-dialog__hint" role="status">
            Press Esc again to discard your changes
          </div>
        )}
        {footer && <div className="g-dialog__footer">{footer}</div>}
      </div>
    </div>
  );
  // No DOM (server render in tests): render in place.
  return typeof document === "undefined" ? node : createPortal(node, document.body);
}

export interface TabItem {
  id: string;
  label: ReactNode;
  disabled?: boolean;
}

/** Tab strip with roving focus (arrow keys, Home/End). */
export function Tabs({ tabs, value, onChange, label }: { tabs: TabItem[]; value: string; onChange: (id: string) => void; label: string }) {
  const sliderRef = useSlider<HTMLDivElement>();
  const onKey = (e: ReactKeyboardEvent, i: number) => {
    const enabled = tabs.filter((t) => !t.disabled);
    const pos = enabled.findIndex((t) => t.id === tabs[i].id);
    let next: TabItem | undefined;
    if (e.key === "ArrowRight") next = enabled[(pos + 1) % enabled.length];
    else if (e.key === "ArrowLeft") next = enabled[(pos - 1 + enabled.length) % enabled.length];
    else if (e.key === "Home") next = enabled[0];
    else if (e.key === "End") next = enabled[enabled.length - 1];
    if (next) {
      e.preventDefault();
      onChange(next.id);
      (e.currentTarget.parentElement?.querySelector(`[data-tab="${next.id}"]`) as HTMLElement | null)?.focus();
    }
  };
  return (
    <div ref={sliderRef} className="g-tabs g-slider" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          data-tab={t.id}
          className="g-tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          disabled={t.disabled}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Slides an indicator to the selected child of a tab row. Writes `--slide-x` / `--slide-w` on the
 * container (CSS draws the indicator with them, see `.g-slider` in ui.css) and re-measures when
 * the selection or the row's size changes. `data-slide` turns the indicator on only after the
 * first measure, so it doesn't fly in from the left edge on mount.
 */
export function useSlider<E extends HTMLElement>(selected: string = '[aria-pressed="true"],[aria-selected="true"]') {
  // A callback ref (React 19 cleanup form), so rows that mount later or remount still get it.
  return useCallback(
    (row: E | null) => {
      if (!row) return;
      const place = () => {
        const on =row.querySelector<HTMLElement>(selected);
        if (!on) return row.removeAttribute("data-slide");
        row.style.setProperty("--slide-x", `${on.offsetLeft}px`);
        row.style.setProperty("--slide-w", `${on.offsetWidth}px`);
        if (!row.hasAttribute("data-slide")) requestAnimationFrame(() => row.setAttribute("data-slide", ""));
      };
      place();
      if (typeof ResizeObserver === "undefined") return;
      const ro = new ResizeObserver(place);
      ro.observe(row);
      const mo = new MutationObserver(place);
      mo.observe(row, { subtree: true, childList: true, attributeFilter: ["aria-pressed", "aria-selected"] });
      return () => {
        ro.disconnect();
        mo.disconnect();
      };
    },
    [selected],
  );
}

export function Segmented<T extends string>({ options, value, onChange, label }: { options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; label: string }) {
  const ref = useSlider<HTMLDivElement>();
  return (
    <div ref={ref} className="g-segmented g-slider" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export interface MenuItem {
  id: string;
  label: ReactNode;
  icon?: IconName;
  /** Secondary text under or beside the label (e.g. a model's provider). */
  hint?: ReactNode;
  /** Shows a check at the right edge (the current choice). */
  checked?: boolean;
  /** Section label shown above this item when it differs from the previous item's. */
  group?: string;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  /**
   * Keyboard shortcut shown at the right edge. A single digit (1–9) or letter (Claude Desktop's
   * row menu: P, R, A, D) also works while the menu is open: pressing it picks this item. The
   * check replaces it on the current choice.
   */
  shortcut?: string;
  /** Current value shown muted at the right edge (e.g. "High" on an "Effort ›" row). */
  value?: ReactNode;
  /** Opens a nested menu instead of acting (hover, click or → opens it; ← closes it). */
  submenu?: MenuItem[];
  /** Opens outside the app: shows an arrow at the right edge. */
  external?: boolean;
  /** Draws a separator above this item (without a group label). */
  separatorBefore?: boolean;
  /**
   * The action moves focus elsewhere (an inline editor, a dialog): don't hand focus back to the
   * trigger when the menu closes, or it would blur (and so cancel) what the action just opened.
   */
  keepFocus?: boolean;
  /** Not called for an item with a `submenu`. */
  onSelect?: () => void;
}

/**
 * Button + popup menu (Radix DropdownMenu): portalled, collision-aware, typeahead, arrow keys,
 * closes on outside click / Esc / selection. `trigger` gets props to spread on one element.
 * Pass `open`/`onOpenChange` to control it (e.g. to open it from a right-click elsewhere).
 */
export function Menu({
  trigger,
  items,
  label,
  placement = "down",
  align = "left",
  className,
  header,
  open: openProp,
  onOpenChange,
}: {
  trigger: (props: { "aria-expanded": boolean; "aria-haspopup": "menu" }) => ReactElement;
  items: MenuItem[];
  label: string;
  placement?: "down" | "up";
  align?: "left" | "right";
  /** Extra class on the popup list. */
  className?: string;
  /** Non-interactive line at the top of the list (e.g. the signed-in account). */
  header?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = openProp ?? own;
  const setOpen = (v: boolean) => (onOpenChange ? onOpenChange(v) : setOwn(v));
  const keepFocus = useRef(false);
  const pick = (it: MenuItem) => {
    keepFocus.current = !!it.keepFocus;
    it.onSelect?.();
  };
  // Single-key shortcuts: "2" or "P" picks the item labelled with it in the list that has focus
  // (ahead of Radix's typeahead, which skips a handled key).
  const digitKeys = (list: MenuItem[]) => (e: ReactKeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !/^[1-9a-z]$/i.test(e.key)) return;
    const it = list.find((x) => x.shortcut?.length === 1 && x.shortcut.toLowerCase() === e.key.toLowerCase() && !x.disabled && !x.submenu);
    if (!it) return;
    e.preventDefault();
    e.stopPropagation();
    pick(it);
    setOpen(false);
  };
  const trailing = (it: MenuItem) => (
    <>
      {it.value != null && <span className="g-menu__value">{it.value}</span>}
      {it.shortcut && !it.checked && <span className="g-menu__shortcut">{it.shortcut}</span>}
      {it.external && (
        <span className="g-menu__external" aria-hidden>
          <Icon name="external" size={14} />
        </span>
      )}
      {(it.checked || it.icon === "check") && (
        <span className="g-menu__check" aria-label="Selected">
          <Icon name="check" />
        </span>
      )}
    </>
  );
  const body = (it: MenuItem) => (
    <>
      {it.icon && it.icon !== "check" && <Icon name={it.icon} />}
      <span className="g-menu__text">
        <span className="g-menu__label-text">{it.label}</span>
        {it.hint && <span className="g-menu__hint">{it.hint}</span>}
      </span>
    </>
  );
  const renderItems = (list: MenuItem[]) =>
    list.map((it, i) => (
      <Fragment key={it.id}>
        {it.group && it.group !== list[i - 1]?.group && (
          <>
            {i > 0 && <RMenu.Separator className="g-menu__sep" />}
            <RMenu.Label className="g-menu__label">{it.group}</RMenu.Label>
          </>
        )}
        {it.separatorBefore && i > 0 && <RMenu.Separator className="g-menu__sep" />}
        {it.submenu ? (
          <RMenu.Sub>
            <RMenu.SubTrigger className="g-menu__item g-menu__item--sub" disabled={it.disabled} title={it.title}>
              {body(it)}
              {trailing(it)}
              <span className="g-menu__chev" aria-hidden>
                <Icon name="chevronRight" size={14} />
              </span>
            </RMenu.SubTrigger>
            <RMenu.Portal>
              <RMenu.SubContent className={cx("g-menu__list g-menu__list--sub", className)} sideOffset={6} alignOffset={-5} collisionPadding={8} loop onKeyDown={digitKeys(it.submenu)}>
                {renderItems(it.submenu)}
              </RMenu.SubContent>
            </RMenu.Portal>
          </RMenu.Sub>
        ) : (
          <RMenu.Item className={cx("g-menu__item", it.danger && "g-menu__item--danger")} disabled={it.disabled} title={it.title} onSelect={() => pick(it)}>
            {body(it)}
            {trailing(it)}
          </RMenu.Item>
        )}
      </Fragment>
    ));
  return (
    <div className="g-menu">
      <RMenu.Root open={open} onOpenChange={setOpen} modal={false}>
        <RMenu.Trigger asChild>{trigger({ "aria-expanded": open, "aria-haspopup": "menu" })}</RMenu.Trigger>
        <RMenu.Portal>
          <RMenu.Content
            onCloseAutoFocus={(e) => {
              if (keepFocus.current) e.preventDefault();
              keepFocus.current = false;
            }}
            className={cx("g-menu__list", className)}
            side={placement === "up" ? "top" : "bottom"}
            align={align === "right" ? "end" : "start"}
            sideOffset={6}
            collisionPadding={8}
            loop
            aria-label={label}
            onKeyDown={digitKeys(items)}
          >
            {header && <div className="g-menu__header">{header}</div>}
            {renderItems(items)}
          </RMenu.Content>
        </RMenu.Portal>
      </RMenu.Root>
    </div>
  );
}

/** The rows a `SearchMenu` shows for `query` (pure, for tests): `recent` when empty, else every match by label. */
export function searchMenuRows(items: MenuItem[], recent: MenuItem[], query: string): MenuItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return recent;
  return items.filter((it) => `${typeof it.label === "string" ? it.label : ""} ${it.title ?? ""}`.toLowerCase().includes(q));
}

/**
 * A picker popup with a search field on top (Claude-style project picker): "Search …" with an
 * optional filter/sort menu at its right, a hairline, the recent rows (or every match while
 * searching), then fixed actions ("New project", "Add folder"). Typing anywhere in the popup goes
 * to the field; ↓ moves into the rows.
 */
export function SearchMenu({
  trigger,
  label,
  placeholder,
  items,
  recent,
  actions = [],
  empty,
  noMatch,
  filter,
  filterLabel = "Sort",
  placement = "down",
  align = "left",
  className,
}: {
  trigger: (props: { "aria-expanded": boolean; "aria-haspopup": "menu" }) => ReactElement;
  label: string;
  placeholder: string;
  /** Everything the search looks through. */
  items: MenuItem[];
  /** Shown before anything is typed (default: `items`). */
  recent?: MenuItem[];
  /** Always shown under the rows. */
  actions?: MenuItem[];
  /** Line shown when there's nothing recent. */
  empty: ReactNode;
  /** Line shown when the search matches nothing. */
  noMatch: ReactNode;
  /** Options behind the filter icon at the right of the search field. */
  filter?: MenuItem[];
  filterLabel?: string;
  placement?: "down" | "up";
  align?: "left" | "right";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const keepFocus = useRef(false);
  const rows = searchMenuRows(items, recent ?? items, query);
  // Radix focuses the popup (or its first row) as it opens; the search field should have it.
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);
  const pick = (it: MenuItem) => {
    keepFocus.current = !!it.keepFocus;
    it.onSelect?.();
  };
  const row = (it: MenuItem): ReactElement => (it.submenu ? subRow(it, it.submenu) : itemRow(it));
  // A row that opens a nested list ("Choose environment ›"), group labels as in `Menu`.
  const subRow = (it: MenuItem, sub: MenuItem[]) => (
    <Fragment key={it.id}>
      {it.separatorBefore && <RMenu.Separator className="g-menu__sep" />}
      <RMenu.Sub>
        <RMenu.SubTrigger className="g-menu__item g-menu__item--sub" disabled={it.disabled} title={it.title}>
          {it.icon && <Icon name={it.icon} />}
          <span className="g-menu__text">
            <span className="g-menu__label-text">{it.label}</span>
          </span>
          {it.value && <span className="g-menu__value">{it.value}</span>}
          <Icon name="chevronRight" />
        </RMenu.SubTrigger>
        <RMenu.Portal>
          <RMenu.SubContent className="g-menu__list g-menu__list--sub" sideOffset={6} collisionPadding={8} loop>
            {sub.map((s, i) => (
              <Fragment key={s.id}>
                {s.group && s.group !== sub[i - 1]?.group && (
                  <>
                    {i > 0 && <RMenu.Separator className="g-menu__sep" />}
                    <RMenu.Label className="g-menu__label">{s.group}</RMenu.Label>
                  </>
                )}
                {s.separatorBefore && i > 0 && <RMenu.Separator className="g-menu__sep" />}
                {itemRow(s)}
              </Fragment>
            ))}
          </RMenu.SubContent>
        </RMenu.Portal>
      </RMenu.Sub>
    </Fragment>
  );
  const itemRow = (it: MenuItem) => (
    <RMenu.Item key={it.id} className={cx("g-menu__item", it.danger && "g-menu__item--danger")} disabled={it.disabled} title={it.title} onSelect={() => pick(it)}>
      {it.icon && it.icon !== "check" && <Icon name={it.icon} />}
      <span className="g-menu__text">
        <span className="g-menu__label-text">{it.label}</span>
        {it.hint && <span className="g-menu__hint">{it.hint}</span>}
      </span>
      {it.checked && (
        <span className="g-menu__check" aria-label="Selected">
          <Icon name="check" />
        </span>
      )}
    </RMenu.Item>
  );
  const focusFirstRow = () => contentRef.current?.querySelector<HTMLElement>(".g-search-menu__rows [role=menuitem]:not([data-disabled]), .g-search-menu__actions [role=menuitem]:not([data-disabled])")?.focus();
  return (
    <div className="g-menu">
      <RMenu.Root
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) setQuery("");
        }}
        modal={false}
      >
        <RMenu.Trigger asChild>{trigger({ "aria-expanded": open, "aria-haspopup": "menu" })}</RMenu.Trigger>
        <RMenu.Portal>
          <RMenu.Content
            ref={contentRef}
            className={cx("g-menu__list g-search-menu", className)}
            side={placement === "up" ? "top" : "bottom"}
            align={align === "right" ? "end" : "start"}
            sideOffset={6}
            collisionPadding={8}
            loop
            aria-label={label}
            onCloseAutoFocus={(e) => {
              if (keepFocus.current) e.preventDefault();
              keepFocus.current = false;
            }}
            onKeyDownCapture={(e) => {
              // Printable keys typed on a row go to the search field instead of the menu's typeahead.
              if (e.target === inputRef.current || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
              e.stopPropagation();
              inputRef.current?.focus();
            }}
          >
            <div className="g-search-menu__search">
              <Icon name="search" />
              <input
                ref={inputRef}
                className="g-search-menu__input"
                value={query}
                placeholder={placeholder}
                aria-label={placeholder}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    e.stopPropagation();
                    focusFirstRow();
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    const first = rows.find((r) => !r.disabled);
                    if (query.trim() && first) {
                      pick(first);
                      setOpen(false);
                      setQuery("");
                    }
                  } else if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation();
                }}
              />
              {filter && filter.length > 0 && (
                <RMenu.Sub>
                  <RMenu.SubTrigger className="g-search-menu__filter" aria-label={filterLabel} title={filterLabel}>
                    <Icon name="filter" />
                  </RMenu.SubTrigger>
                  <RMenu.Portal>
                    <RMenu.SubContent className="g-menu__list g-menu__list--sub" sideOffset={10} alignOffset={-6} collisionPadding={8} loop>
                      {filter.map(row)}
                    </RMenu.SubContent>
                  </RMenu.Portal>
                </RMenu.Sub>
              )}
            </div>
            <RMenu.Separator className="g-menu__sep g-search-menu__sep" />
            {rows.length > 0 ? (
              <div className="g-search-menu__rows">
                {rows.map((it, i) => (
                  <Fragment key={it.id}>
                    {it.group && it.group !== rows[i - 1]?.group && (
                      <>
                        {i > 0 && <RMenu.Separator className="g-menu__sep" />}
                        <RMenu.Label className="g-menu__label">{it.group}</RMenu.Label>
                      </>
                    )}
                    {row(it)}
                  </Fragment>
                ))}
              </div>
            ) : (
              <div className="g-search-menu__empty">{query.trim() ? noMatch : empty}</div>
            )}
            {actions.length > 0 && <div className="g-search-menu__actions">{actions.map(row)}</div>}
          </RMenu.Content>
        </RMenu.Portal>
      </RMenu.Root>
    </div>
  );
}

/** A titled block of settings: a small label above a rounded card whose rows are split by hairlines. */
export function SettingsGroup({ title, action, children, className }: { title?: ReactNode; /** Right of the label (e.g. "Reset"). */ action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("g-sgroup", className)}>
      {(title || action) && (
        <div className="g-sgroup__head">
          {title && <h3 className="g-sgroup__title">{title}</h3>}
          {action && <div className="g-sgroup__action">{action}</div>}
        </div>
      )}
      <div className="g-sgroup__card">{children}</div>
    </section>
  );
}

/**
 * One settings row: title with its description shown underneath, the control on the right,
 * inline "Saved"/error and the admin lock. `stacked` puts the control under the text
 * (multi-line inputs, forms).
 */
export function SettingRow({
  label,
  description,
  error,
  saved,
  locked,
  htmlFor,
  children,
  extra,
  stacked,
  leading,
}: {
  label: ReactNode;
  description?: ReactNode;
  error?: string | null;
  saved?: boolean;
  locked?: string | null;
  htmlFor?: string;
  children?: ReactNode;
  extra?: ReactNode;
  stacked?: boolean;
  /** An icon or logo left of the text (provider marks). */
  leading?: ReactNode;
}) {
  return (
    <div className={cx("g-setrow", stacked && "g-setrow--stacked", leading != null && "g-setrow--leading")}>
      {leading != null && <div className="g-setrow__leading">{leading}</div>}
      <div className="g-setrow__text">
        <div className="g-setrow__head">
          <label className="g-setrow__label" htmlFor={htmlFor}>
            {label}
          </label>
          {locked && (
            <span className="g-field__lock">
              <Icon name="lock" /> {locked}
            </span>
          )}
          {saved && !error && (
            <span className="g-field__saved" role="status">
              Saved
            </span>
          )}
          {extra}
        </div>
        {description && <div className="g-setrow__desc">{description}</div>}
      </div>
      {children != null && <div className="g-setrow__control">{children}</div>}
      {error && (
        <div className="g-field__error g-setrow__error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/** − value + number control (zoom, font sizes). */
export function Stepper({
  value,
  onChange,
  min,
  max,
  step = 1,
  next,
  format,
  label,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  /** Uneven steps (zoom levels): the value after `v` in direction `dir`. */
  next?: (v: number, dir: 1 | -1) => number;
  format?: (v: number) => string;
  label: string;
  disabled?: boolean;
}) {
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  const move = (dir: 1 | -1) => onChange(clamp(next ? next(value, dir) : Math.round((value + dir * step) / step) * step));
  return (
    <div className="g-stepper" role="group" aria-label={label}>
      <button type="button" className="g-stepper__btn" aria-label={`Decrease ${label}`} disabled={disabled || value <= min} onClick={() => move(-1)}>
        <Icon name="minus" size={14} />
      </button>
      <output className="g-stepper__value" aria-live="polite">
        {format ? format(value) : value}
      </output>
      <button type="button" className="g-stepper__btn" aria-label={`Increase ${label}`} disabled={disabled || value >= max} onClick={() => move(1)}>
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}

/** Labelled settings row: description, inline "Saved"/error, admin lock (05 §4). */
export function Field({
  label,
  description,
  error,
  saved,
  locked,
  htmlFor,
  children,
  extra,
  inline,
}: {
  label: ReactNode;
  description?: ReactNode;
  error?: string | null;
  saved?: boolean;
  locked?: string | null;
  htmlFor?: string;
  children: ReactNode;
  extra?: ReactNode;
  /** Label and description on the left, the control on the right (settings rows). */
  inline?: boolean;
}) {
  const head = (
    <div className="g-field__head">
      <label className="g-field__label" htmlFor={htmlFor}>
        {label}
      </label>
      {locked && (
        <span className="g-field__lock">
          <Icon name="lock" /> {locked}
        </span>
      )}
      {saved && !error && <span className="g-field__saved" role="status">Saved</span>}
      {extra}
    </div>
  );
  const err = error && (
    <div className="g-field__error" role="alert">
      {error}
    </div>
  );
  if (inline)
    return (
      <div className="g-field g-field--inline">
        <div className="g-field__text">
          {/* Settings rows stay short: the explanation sits behind an info icon next to the label. */}
          <div className="g-field__head">
            <label className="g-field__label" htmlFor={htmlFor}>
              {label}
            </label>
            {description && (
              <Tooltip content={<span className="g-tooltip__wrap">{description}</span>} side="top">
                <span className="g-field__info" tabIndex={0} role="img" aria-label={typeof description === "string" ? description : "More info"}>
                  <Icon name="info" size={13} />
                </span>
              </Tooltip>
            )}
            {locked && (
              <span className="g-field__lock">
                <Icon name="lock" /> {locked}
              </span>
            )}
            {saved && !error && <span className="g-field__saved" role="status">Saved</span>}
            {extra}
          </div>
        </div>
        <div className="g-field__control">{children}</div>
        {err}
      </div>
    );
  return (
    <div className="g-field">
      {head}
      {description && <div className="g-field__desc">{description}</div>}
      {children}
      {err}
    </div>
  );
}

/** Centred placeholder for a panel or list with nothing in it yet: icon, title, hint, action. */
/** The one search box: 32 px, icon left, optional clear button. `label` names it for screen
 *  readers (defaults to the placeholder). Width comes from the container (100% by default). */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
  onClear,
  clearLabel = "Clear search",
  className,
  autoFocus,
  onKeyDown,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label?: string;
  /** Shows an × while there is text. */
  onClear?: () => void;
  clearLabel?: string;
  className?: string;
  autoFocus?: boolean;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <label className={cx("g-search", className)}>
      <Icon name="search" size={15} />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label ?? placeholder} autoFocus={autoFocus} onKeyDown={onKeyDown} />
      {onClear && value && <IconButton icon="x" size="sm" label={clearLabel} onClick={onClear} />}
    </label>
  );
}

/** Top of a full page (Projects, Artifacts, Connectors): title, optional one-line description, actions on the right. */
export function PageHeader({ title, description, actions, className }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cx("g-pagehead", className)}>
      <div className="g-pagehead__text">
        <h1 className="g-pagehead__title">{title}</h1>
        {description && <p className="g-pagehead__desc">{description}</p>}
      </div>
      {actions && <div className="g-pagehead__actions">{actions}</div>}
    </div>
  );
}

export function EmptyState({ icon, title, hint, action }: { icon?: IconName; title: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="g-empty">
      {icon && (
        <span className="g-empty__icon" aria-hidden>
          <Icon name={icon} size={20} />
        </span>
      )}
      <div className="g-empty__title">{title}</div>
      {hint && <div className="g-empty__hint">{hint}</div>}
      {action && <div className="g-empty__action">{action}</div>}
    </div>
  );
}

/** Circular meter (context ring, D32). `value` is 0..1. */
export function Ring({ value, size = 20, warn, label }: { value: number; size?: number; warn?: boolean; label: string }) {
  const r = (size - 4) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <svg width={size} height={size} className={cx("g-ring", warn && "g-ring--warn")} role="img" aria-label={label}>
      <circle className="g-ring__track" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={3} />
      <circle
        className="g-ring__value"
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={3}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - v)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Progress({ value, warn, label }: { value: number; warn?: boolean; label: string }) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className={cx("g-progress", warn && "g-progress--warn")} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
      <div style={{ width: `${v * 100}%` }} />
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="g-kbd">{children}</kbd>;
}
