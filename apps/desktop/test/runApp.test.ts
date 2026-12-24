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
  it("shows commands as plain code blocks, an unlabelled one-liner labelled Shell", async () => {
    const { isBareCommand, renderSettled } = await import("../src/markdown/markdown");
    expect(isBareCommand("npm run dev", "")).toBe(true);
    expect(isBareCommand("npm run dev", "bash")).toBe(false);
    expect(isBareCommand("npm install\nnpm run dev", "")).toBe(false);
    expect(isBareCommand("const x = 1", "")).toBe(false);
    const html = renderSettled("```\nbun run dev\n```");
    expect(html).toContain("code-block");
    expect(html).toContain("Shell");
    expect(html).not.toContain("code-run");
  });

  it("formats the time on the current step", async () => {
    const { elapsed } = await import("../src/ui/chat/Transcript");
    expect(elapsed(9_400)).toBe("9s");
    expect(elapsed(69_000)).toBe("1m 9s");
  });
});
