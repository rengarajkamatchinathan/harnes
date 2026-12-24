// Window-size–driven layout state for the app frame (05 §1).
//
// Wide windows show the sidebar inline (collapsible, persisted). When the window is narrow, or
// an open right panel would squeeze the conversation below a readable width, the sidebar turns
// into an overlay drawer instead, and below `NARROW` the right panel covers the main column.
import { createContext, useContext, useSyncExternalStore } from "react";

/** Below this width the sidebar is a drawer and the right panel goes full width. */
export const NARROW = 860;
/** The conversation column never gets narrower than this while the sidebar is inline. */
export const MIN_MAIN = 480;
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 288;
/** Width of the collapsed sidebar's icon strip (keep in step with ui/sidebar.css). */
export const RAIL_W = 52;
export const PANEL_MIN = 320;
export const PANEL_DEFAULT = 600;

export interface ShellState {
  /** Sidebar is an overlay drawer (not part of the grid). */
  overlay: boolean;
  /** Right panel covers the main column. */
  narrow: boolean;
  drawerOpen: boolean;
  setDrawer: (open: boolean) => void;
  /** The sidebar is not visible (collapsed inline, or drawer closed). */
  sidebarHidden: boolean;
  /** Page headers show their own sidebar toggle/back/forward: the sidebar is hidden, or is still
   *  sliding in (so the button under the pointer never vanishes mid-animation). */
  headerControls: boolean;
  /** Collapse/expand the inline sidebar, or open/close the drawer in the overlay layout. */
  toggleSidebar: () => void;
  /** The right panel's width as shown, and how wide each column may be dragged right now. */
  panelWidth: number;
  panelMax: number;
  sidebarMax: number;
}

export const ShellContext = createContext<ShellState>({ overlay: false, narrow: false, drawerOpen: false, setDrawer: () => {}, sidebarHidden: false, headerControls: false, toggleSidebar: () => {}, panelWidth: 600, panelMax: 600, sidebarMax: SIDEBAR_MAX });
export const useShell = () => useContext(ShellContext);

const subscribe = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};

export function useWindowWidth(): number {
  return useSyncExternalStore(
    subscribe,
    () => window.innerWidth,
    () => 1280,
  );
}

/** Pure layout decision (for tests). */
/** Width of the session details column. */
export const DETAILS_W = 300;

/**
 * `sidebarWidth` is the width the sidebar takes in the grid: pass 0 while it is collapsed, so a
 * hidden sidebar never squeezes the panel or pushes the layout into the drawer.
 */
export function layoutFor(width: number, o: { sidebarWidth: number; panelOpen: boolean; panelWidth: number; detailsOpen?: boolean }) {
  const narrow = width < NARROW;
  const details = !narrow && o.detailsOpen ? DETAILS_W : 0;
  // The panel gives way first (down to PANEL_MIN); only when even that would squeeze the
  // conversation does the sidebar turn into a drawer.
  const overlay = narrow || ((o.panelOpen || details > 0) && width - (o.panelOpen ? PANEL_MIN : 0) - details - o.sidebarWidth < MIN_MAIN);
  // Keep the panel from eating the conversation: at most width − sidebar − details − MIN_MAIN (min 320).
  const room = width - (overlay ? 0 : o.sidebarWidth) - details - MIN_MAIN;
  const panelMax = Math.max(PANEL_MIN, room);
  const panelWidth = narrow ? width : Math.min(Math.max(PANEL_MIN, o.panelWidth), panelMax);
  // Widening the sidebar must not squeeze the conversation either (nor flip it into a drawer).
  const sidebarMax = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, width - (o.panelOpen ? panelWidth : 0) - details - MIN_MAIN));
  return { narrow, overlay, panelWidth, panelMax, sidebarMax };
}

/** Docs/Slides/Sheets chats show chat + editor side by side from this window width up. */
export const WORKSPACE_MIN = 1100;

/** Whether a workspace chat gets the side-by-side layout (else its editor sits in the panel). */
export function workspaceLayout(width: number, kind: string | null | undefined): boolean {
  return !!kind && width >= WORKSPACE_MIN;
}
