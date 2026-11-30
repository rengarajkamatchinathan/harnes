// Ticket 48: "run the app" reads like Claude Desktop — folded rows name what happened
// ("Created launch.json, started preview, captured the page 3 times, and 2 more actions")
// and no row is a bare tool name.
import { describe, expect, it } from "vitest";
import { summarizeTool, toolGroupSummary } from "../src/ui/chat/toolInfo";

describe("folded tool rows", () => {
  it("names created files, previews and page captures, and folds the rest", () => {
    expect(
      toolGroupSummary(
        ["write", "preview_start", "browser_screenshot", "browser_screenshot", "browser_screenshot", "shell", "read"],
        [{ path: ".genie/launch.json" }],
      ),
    ).toBe("Created launch.json, started preview, captured the page 3 times, and 2 more actions");
    expect(toolGroupSummary(["shell", "skill_run"])).toBe("Ran a command, ran skill");
  });

  it("never shows a bare `list`", () => {
    expect(summarizeTool("list", {}, "ok").title).toBe("Listed files");
    expect(summarizeTool("list", { path: "src" }, "ok").title).toBe("Listed `src`");
  });
});

describe("command blocks and the status timer", () => {
  it("offers ▶ only for one-line commands", async () => {
    const { isRunnable } = await import("../src/markdown/markdown");
    expect(isRunnable("npm run dev", "")).toBe(true);
    expect(isRunnable("npm run dev", "bash")).toBe(true);
    expect(isRunnable("Get-ChildItem", "powershell")).toBe(true);
    expect(isRunnable("npm install\nnpm run dev", "bash")).toBe(false);
    expect(isRunnable("const x = 1", "")).toBe(false);
    expect(isRunnable("print('x')", "python")).toBe(false);
  });

  it("formats the time on the current step", async () => {
    const { elapsed } = await import("../src/ui/chat/Transcript");
    expect(elapsed(9_400)).toBe("9s");
    expect(elapsed(69_000)).toBe("1m 9s");
  });
});
