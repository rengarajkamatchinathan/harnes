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
