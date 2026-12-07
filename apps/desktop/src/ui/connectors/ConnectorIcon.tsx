// A connector's tile: the brand mark for directory services, a glyph for local tools, and the
// MCP mark for custom servers.
import type { CSSProperties } from "react";
import type { McpServerInfo } from "@genie/protocol";
import { Icon } from "@genie/ui";
import { BRAND_ICONS, type BrandIcon } from "./brandIcons";
import type { CatalogEntry } from "./catalog";

function Mark({ icon, size }: { icon: BrandIcon; size: number }) {
  const g = Math.round(size * 0.58);
  return (
    <svg width={g} height={g} viewBox="0 0 24 24" fill={icon.fg} aria-hidden focusable="false">
      <path d={icon.path} />
    </svg>
  );
}

export function ConnectorIcon({ entry, size = 36 }: { entry?: CatalogEntry; size?: number }) {
  const box = {
    width: size,
    height: size,
    borderRadius: Math.max(6, Math.round(size * 0.24)),
  } as CSSProperties;
  const brand = entry && BRAND_ICONS[entry.id];
  if (brand)
    return (
      <span className="connector-tile" style={{ ...box, "--tile": brand.bg } as CSSProperties} aria-hidden>
        <Mark icon={brand} size={size} />
      </span>
    );
  if (entry?.glyph)
    return (
      <span className="connector-tile" style={{ ...box, "--tile": entry.color } as CSSProperties} aria-hidden>
        <Icon name={entry.glyph} size={Math.round(size * 0.5)} />
      </span>
    );
  // Custom server: the MCP mark on a neutral tile.
  const mcp = BRAND_ICONS.mcp;
  return (
    <span className="connector-tile connector-tile--plain" style={box} aria-hidden>
      {mcp ? <Mark icon={{ ...mcp, fg: "currentColor" }} size={size} /> : <Icon name="plug" size={Math.round(size * 0.5)} />}
    </span>
  );
}

/** A connector's status as a small coloured dot (pulses while connecting). */
export function StatusDot({ status }: { status: McpServerInfo["status"] }) {
  return <span className={`connector-dot connector-dot--${status}`} aria-hidden />;
}
