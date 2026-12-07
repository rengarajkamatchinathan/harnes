// The bundled connector directory: well-known MCP servers the Connectors page offers with one
// click. Remote entries use Streamable HTTP (legacy SSE endpoints are not supported) and sign in
// with OAuth unless they ask for a token; local entries run a command (npx / uvx).
//
// Adding an entry: check the endpoint is Streamable HTTP and whether it supports dynamic client
// registration (if not, ask for `oauthClientId` / `oauthClientSecret` inputs, like Asana).
import type { IconName } from "@genie/ui";

export type CatalogInputTarget =
  /** An environment variable of a local server. */
  | { kind: "env"; name: string }
  /** An HTTP header of a remote server; `{value}` in `format` is replaced. */
  | { kind: "header"; name: string; format?: string }
  /** Extra command-line arguments (whitespace-separated). */
  | { kind: "args" }
  | { kind: "oauthClientId" }
  | { kind: "oauthClientSecret" };

export interface CatalogInput {
  key: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
  optional?: boolean;
  target: CatalogInputTarget;
}

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  /** Tile colour behind `glyph` (entries with a brand mark in brandIcons.ts use its colours). */
  color: string;
  /** For entries without a brand mark: an app icon to show. */
  glyph?: IconName;
  kind: "http" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  inputs?: CatalogInput[];
  /** How the connector signs in, shown on the card. */
  auth: "oauth" | "token" | "none";
  docs: string;
  /** Who publishes the server. */
  developer: string;
  homepage: string;
  category: string;
  /** A paragraph for the detail page (falls back to `description`). */
  about?: string;
}

export const CATALOG: CatalogEntry[] = [
  {
    id: "linear",
    name: "Linear",
    description: "Find, create and update issues, projects and comments.",
    color: "#5E6AD2",
    kind: "http",
    url: "https://mcp.linear.app/mcp",
    auth: "oauth",
    docs: "https://linear.app/docs/mcp",
    developer: "Linear",
    homepage: "https://linear.app",
    category: "Project management",
    about: "Connect Linear so Claude can find issues, summarize project status, create and update issues, and add comments for you.",
  },
  {
    id: "notion",
    name: "Notion",
    description: "Search, read and edit pages and databases in your workspace.",
    color: "#2F2F2F",
    kind: "http",
    url: "https://mcp.notion.com/mcp",
    auth: "oauth",
    docs: "https://developers.notion.com/docs/mcp",
    developer: "Notion",
    homepage: "https://www.notion.so",
    category: "Docs & knowledge",
    about: "Connect Notion so Claude can search your workspace, read pages and databases for context, and create or update pages.",
  },
  {
    id: "atlassian",
    name: "Atlassian",
    description: "Jira issues and Confluence pages through Atlassian Rovo.",
    color: "#1868DB",
    kind: "http",
    url: "https://mcp.atlassian.com/v1/mcp",
    auth: "oauth",
    docs: "https://support.atlassian.com/atlassian-rovo-mcp-server/",
    developer: "Atlassian",
    homepage: "https://www.atlassian.com",
    category: "Project management",
    about: "Connect Jira and Confluence through Atlassian Rovo so Claude can search issues and pages, summarize work, and create or update tickets.",
  },
  {
    id: "asana",
    name: "Asana",
    description: "Coordinate tasks, projects and goals. Needs an Asana MCP app (client ID and secret).",
    color: "#F06A6A",
    kind: "http",
    url: "https://mcp.asana.com/v2/mcp",
    auth: "oauth",
    inputs: [
      {
        key: "clientId",
        label: "OAuth client ID",
        target: { kind: "oauthClientId" },
      },
      {
        key: "clientSecret",
        label: "OAuth client secret",
        secret: true,
        optional: true,
        target: { kind: "oauthClientSecret" },
      },
    ],
    docs: "https://developers.asana.com/docs/using-asanas-mcp-server",
    developer: "Asana",
    homepage: "https://asana.com",
    category: "Project management",
    about:
      "Connect Asana so Claude can find tasks and projects, report on goals and progress, and create or update tasks. Asana's server needs an MCP app registered in your Asana developer console: enter its client ID when you add it.",
  },
  {
    id: "sentry",
    name: "Sentry",
    description: "Investigate errors, issues and releases.",
    color: "#362D59",
    kind: "http",
    url: "https://mcp.sentry.dev/mcp",
    auth: "oauth",
    docs: "https://docs.sentry.io/product/sentry-mcp/",
    developer: "Sentry",
    homepage: "https://sentry.io",
    category: "Developer tools",
    about: "Connect Sentry so Claude can look up errors and issues, read stack traces and release health, and help you find the cause.",
  },
  {
    id: "supabase",
    name: "Supabase",
    description: "Manage databases, authentication and storage.",
    color: "#3ECF8E",
    kind: "http",
    url: "https://mcp.supabase.com/mcp",
    auth: "oauth",
    docs: "https://supabase.com/docs/guides/getting-started/mcp",
    developer: "Supabase",
    homepage: "https://supabase.com",
    category: "Developer tools",
    about: "Connect Supabase so Claude can inspect your projects, query and change databases, and manage authentication and storage.",
  },
  {
    id: "vercel",
    name: "Vercel",
    description: "Analyze, debug and manage projects and deployments.",
    color: "#000000",
    kind: "http",
    url: "https://mcp.vercel.com",
    auth: "oauth",
    docs: "https://vercel.com/docs/mcp/vercel-mcp",
    developer: "Vercel",
    homepage: "https://vercel.com",
    category: "Developer tools",
    about: "Connect Vercel so Claude can look at projects and deployments, read build logs, and help debug failed deploys.",
  },
  {
    id: "stripe",
    name: "Stripe",
    description: "Payments, customers, invoices and the Stripe docs.",
    color: "#635BFF",
    kind: "http",
    url: "https://mcp.stripe.com",
    auth: "oauth",
    docs: "https://docs.stripe.com/mcp",
    developer: "Stripe",
    homepage: "https://stripe.com",
    category: "Finance",
    about: "Connect Stripe so Claude can look up customers, payments and invoices, and search the Stripe documentation.",
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    description: "Search models, datasets, Spaces and papers.",
    color: "#FF9D00",
    kind: "http",
    url: "https://huggingface.co/mcp",
    auth: "oauth",
    docs: "https://huggingface.co/settings/mcp",
    developer: "Hugging Face",
    homepage: "https://huggingface.co",
    category: "AI & data",
    about: "Connect Hugging Face so Claude can search models, datasets, Spaces and papers on the Hub.",
  },
  {
    id: "github",
    name: "GitHub",
    description: "Repositories, issues, pull requests and Actions. Uses a personal access token.",
    color: "#24292F",
    kind: "http",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "token",
    inputs: [
      {
        key: "token",
        label: "Personal access token",
        placeholder: "github_pat_…",
        secret: true,
        target: {
          kind: "header",
          name: "Authorization",
          format: "Bearer {value}",
        },
      },
    ],
    docs: "https://github.com/github/github-mcp-server",
    developer: "GitHub",
    homepage: "https://github.com",
    category: "Developer tools",
    about: "Connect GitHub so Claude can read repositories and code, work with issues and pull requests, and check Actions runs. Uses a personal access token you create in GitHub settings.",
  },
  {
    id: "filesystem",
    glyph: "folder",
    name: "Filesystem",
    description: "Read and write files in the folders you allow.",
    color: "#4B5563",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem"],
    auth: "none",
    inputs: [
      {
        key: "paths",
        label: "Allowed folders",
        placeholder: "C:\\Users\\me\\Documents",
        target: { kind: "args" },
      },
    ],
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
    developer: "Model Context Protocol",
    homepage: "https://modelcontextprotocol.io",
    category: "Files",
    about: "Runs on this computer and lets Claude read, search and write files, but only inside the folders you list.",
  },
  {
    id: "playwright",
    glyph: "pointer",
    name: "Playwright",
    description: "Drive a real browser: navigate, click, fill forms, take snapshots.",
    color: "#2EAD33",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    auth: "none",
    docs: "https://github.com/microsoft/playwright-mcp",
    developer: "Microsoft",
    homepage: "https://playwright.dev",
    category: "Browser",
    about: "Runs on this computer and lets Claude drive a real browser: open pages, click, type, fill forms and read what's on screen.",
  },
  {
    id: "fetch",
    glyph: "globe",
    name: "Fetch",
    description: "Fetch web pages and convert them to Markdown. Needs uv.",
    color: "#0EA5E9",
    kind: "stdio",
    command: "uvx",
    args: ["mcp-server-fetch"],
    auth: "none",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
    developer: "Model Context Protocol",
    homepage: "https://modelcontextprotocol.io",
    category: "Web",
    about: "Runs on this computer and lets Claude fetch web pages and read them as Markdown. Needs uv (uvx) installed.",
  },
  {
    id: "memory",
    glyph: "memory",
    name: "Memory",
    description: "A local knowledge graph the model can read and extend.",
    color: "#A855F7",
    kind: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    auth: "none",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
    developer: "Model Context Protocol",
    homepage: "https://modelcontextprotocol.io",
    category: "Memory",
    about: "Runs on this computer and keeps a small knowledge graph Claude can read and add to across chats.",
  },
];
