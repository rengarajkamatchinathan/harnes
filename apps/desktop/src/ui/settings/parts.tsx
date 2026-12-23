// Small building blocks shared by the Settings sections, so every card handles notes and
// collapsed details the same way.
import type { ReactNode } from "react";
import { Icon } from "@genie/ui";

/** The one way a card says "loading", "nothing here" or "couldn't load". */
export function CardNote({ children }: { children: ReactNode }) {
  // A div, not a p: some notes hold a loading row (itself a div).
  return <div className="muted settings-note">{children}</div>;
}

/** A collapsed block at the foot of a card (details, raw data); its content continues the card. */
export function CardDisclosure({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <details className="g-sgroup__flush settings-adv">
      <summary>
        <Icon name="chevronRight" size={14} />
        {label}
      </summary>
      <div className="settings-adv__rows">{children}</div>
    </details>
  );
}

/** A collapsed block under a section's cards: raw JSON editors for blocks a section manages. */
export function SectionDisclosure({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <details className="prov-advanced">
      <summary>
        <Icon name="chevronRight" size={14} />
        {label}
      </summary>
      {hint && <p className="muted settings-note">{hint}</p>}
      {children}
    </details>
  );
}
