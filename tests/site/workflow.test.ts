import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const site = read(".github/workflows/site.yml");
const installers = read(".github/workflows/build-installers.yml");

describe("site.yml", () => {
  it("rebuilds after the installer workflow, named exactly as that workflow names itself", () => {
    const name = /^name: (.+)$/m.exec(installers)?.[1]?.trim();
    expect(name).toBe("Build installers");
    expect(site).toMatch(new RegExp(`workflow_run:\\n\\s+workflows: \\["${name}"\\]\\n\\s+types: \\[completed\\]`));
  });

  it("builds after that workflow only when it published a release from a v* tag", () => {
    const build = site.slice(site.indexOf("  build:"), site.indexOf("    runs-on:", site.indexOf("  build:")));
    expect(build).toContain("github.event_name != 'workflow_run'");
    expect(build).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(build).toContain("github.event.workflow_run.event == 'push'");
    expect(build).toContain("startsWith(github.event.workflow_run.head_branch, 'v')");
    // The installer workflow publishes on exactly those runs.
    expect(installers).toContain('tags: ["v*"]');
    expect(installers).toContain("if: startsWith(github.ref, 'refs/tags/v')");
  });

  it("keeps the daily backstop and deploys only from main", () => {
    expect(site).toContain('- cron: "17 6 * * *"');
    expect(site).toContain("if: github.ref == 'refs/heads/main'");
  });
});
