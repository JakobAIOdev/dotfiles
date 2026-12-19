// node --test ~/.config/herdr-app/mods/jakob-launcher/model.test.js
import test from "node:test";
import assert from "node:assert/strict";
import {
  expandPath, isInside, parseProfiles, otherRepos, findOpenSpace, missingTabs,
  newSpace, spaceArgs, tabArgs, buildRows, scoreProject, fuzzyScore, remember, tilde,
} from "./model.js";

const H = "/Users/me";

test("expandPath", () => {
  assert.equal(expandPath("~", H), H);
  assert.equal(expandPath("~/GitRepos/x/", H), `${H}/GitRepos/x`);
  assert.equal(expandPath("/abs//p/./q", H), "/abs/p/q");
  assert.equal(expandPath("apps/web", H, `${H}/r`), `${H}/r/apps/web`);
  assert.equal(expandPath("../other", H, `${H}/r`), `${H}/other`);
  assert.equal(expandPath("", H), null);
  assert.equal(expandPath(3, H), null);
  assert.equal(tilde(`${H}/a`, H), "~/a");
});

test("isInside", () => {
  assert.ok(isInside("/a/b", "/a/b"));
  assert.ok(isInside("/a/b/c", "/a/b/"));
  assert.ok(!isInside("/a/bc", "/a/b"));
  assert.ok(!isInside(null, "/a"));
});

const GOOD = JSON.stringify({
  $comment: "x",
  projects: [
    {
      name: "Vintrack", folder: "~/GitRepos/vintrack", group: "Personal", accent: "#2DD4BF",
      tabs: [
        { name: "Claude · Backend", argv: ["claude"], folder: "apps/vinted-service", agent: true },
        { name: "Dev stack", command: "make dev-logs" },
        { name: "Start", command: "make dev", confirm: true },
        { name: "Shell" },
      ],
    },
    { name: "Portfolio", folder: "~/GitRepos/portfolio" },
  ],
});

test("parseProfiles: valid file", () => {
  const r = parseProfiles(GOOD, H);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
  const [v, p] = r.projects;
  assert.equal(v.folder, `${H}/GitRepos/vintrack`);
  assert.equal(v.group, "Personal");
  assert.equal(v.tabs[0].folder, `${H}/GitRepos/vintrack/apps/vinted-service`);
  assert.deepEqual(v.tabs[0].argv, ["claude"]);
  assert.ok(v.tabs[0].agent);
  assert.deepEqual(v.tabs[1].argv, ["sh", "-c", "make dev-logs"]);
  assert.equal(v.tabs[1].label, "make dev-logs");
  assert.ok(v.tabs[2].confirm);
  assert.equal(v.tabs[3].argv, null);
  assert.equal(p.group, "Projects");
  assert.equal(p.tabs.length, 1, "no tabs: one shell");
});

test("parseProfiles: missing file and bad JSON", () => {
  assert.ok(parseProfiles(null, H).missing);
  const r = parseProfiles('{\n  "projects": [\n    { "name": "x", }\n  ]\n}', H);
  assert.equal(r.projects.length, 0);
  assert.match(r.errors[0], /not valid JSON/);
  assert.match(parseProfiles("[]", H).errors[0], /must be an object/);
  assert.match(parseProfiles("{}", H).errors[0], /"projects" must be an array/);
});

test("parseProfiles: per-project errors keep the rest", () => {
  const r = parseProfiles(JSON.stringify({
    projects: [
      { folder: "~/a" },
      { name: "NoFolder" },
      { name: "Both", folder: "~/b", tabs: [{ name: "x", argv: ["a"], command: "b" }] },
      { name: "BadArgv", folder: "~/c", tabs: [{ name: "x", argv: "lazygit" }] },
      { name: "DupTab", folder: "~/d", tabs: [{ name: "x" }, { name: "x" }] },
      { name: "NoTabName", folder: "~/e", tabs: [{ argv: ["x"] }] },
      { name: "Ok", folder: "~/ok", color: "red", accent: "teal", tabs: [{ name: "t", folder: "/elsewhere" }] },
      { name: "ok", folder: "~/ok2" },
    ],
  }), H);
  assert.deepEqual(r.projects.map((p) => p.name), ["Ok"]);
  assert.equal(r.errors.length, 7);
  assert.match(r.errors.join("\n"), /"name" is required/);
  assert.match(r.errors.join("\n"), /"NoFolder": "folder" is required/);
  assert.match(r.errors.join("\n"), /not both/);
  assert.match(r.errors.join("\n"), /non-empty array of strings/);
  assert.match(r.errors.join("\n"), /duplicate tab name/);
  assert.match(r.errors.join("\n"), /duplicate project name/);
  assert.match(r.warnings.join("\n"), /unknown key "color"/);
  assert.match(r.warnings.join("\n"), /"accent" must be/);
  assert.match(r.warnings.join("\n"), /outside the project folder/);
});

test("otherRepos excludes profiled folders", () => {
  const { projects } = parseProfiles(GOOD, H);
  const r = otherRepos([`${H}/GitRepos/vintrack`, `${H}/GitRepos/zeta`, `${H}/GitRepos/Alpha`, `${H}/GitRepos/zeta/`], projects);
  assert.deepEqual(r.map((p) => p.name), ["Alpha", "zeta"]);
  assert.equal(r[0].kind, "repo");
  assert.equal(r[0].tabs[0].argv, null);
});

const spaces = [
  { id: "s1", name: "AdventOfCode", folder: `${H}/GitRepos/vintrack`, machine: null, tabs: [{ id: "t1", name: "1" }] },
  { id: "s2", name: "vintrack", folder: `${H}/GitRepos/aoc`, machine: null, tabs: [{ id: "t2", name: "Dev stack" }, { id: "t3", name: "Git" }] },
  { id: "s3", name: "remote", folder: `${H}/GitRepos/vintrack`, machine: "vps", tabs: [] },
  { id: "s4", name: "other", folder: `${H}/x`, machine: null, tabs: [{ id: "t4", name: "1" }] },
];
const panes = [
  { tab: "t1", cwd: `${H}/GitRepos/aoc` },
  { tab: "t2", cwd: `${H}/GitRepos/vintrack/apps/worker` },
  { tab: "t3", cwd: `${H}/GitRepos/vintrack` },
  { tab: "t4", cwd: `${H}/x` },
];

test("findOpenSpace prefers name and pane cwd over space.folder", () => {
  const { projects } = parseProfiles(GOOD, H);
  assert.equal(findOpenSpace(projects[0], spaces, panes)?.id, "s2");
  // Only the folder matches: still found.
  assert.equal(findOpenSpace(projects[0], [spaces[0], spaces[3]], panes)?.id, "s1");
  // Remote spaces never count.
  assert.equal(findOpenSpace(projects[0], [spaces[2]], []), null);
  assert.equal(findOpenSpace(projects[1], spaces, panes), null);
});

test("missingTabs compares names case-insensitively", () => {
  const { projects } = parseProfiles(GOOD, H);
  assert.deepEqual(missingTabs(projects[0], spaces[1]).map((t) => t.name), ["Claude · Backend", "Start", "Shell"]);
  assert.deepEqual(missingTabs(projects[0], { tabs: [{ name: "dev STACK" }] }).map((t) => t.name), ["Claude · Backend", "Start", "Shell"]);
  assert.equal(missingTabs(projects[0], null).length, 4);
});

test("newSpace finds the created space", () => {
  const before = [{ id: "a", name: "x" }];
  assert.equal(newSpace(before, [...before, { id: "b", name: "Other" }, { id: "c", name: "Vintrack" }], "Vintrack").id, "c");
  assert.equal(newSpace(before, [...before, { id: "b", name: "Other" }], "Vintrack").id, "b");
  assert.equal(newSpace(before, before, "x"), null);
});

test("command args", () => {
  const { projects } = parseProfiles(GOOD, H);
  const v = projects[0];
  assert.deepEqual(spaceArgs(v, v.tabs[0]), { name: "Vintrack", folder: `${H}/GitRepos/vintrack/apps/vinted-service`, tab: "Claude · Backend", argv: ["claude"] });
  assert.deepEqual(tabArgs(v.tabs[3], "s9"), { name: "Shell", space: "s9", folder: `${H}/GitRepos/vintrack`, focus: false });
  assert.deepEqual(tabArgs(v.tabs[1], "s9").argv, ["sh", "-c", "make dev-logs"]);
});

test("search and rows", () => {
  const { projects } = parseProfiles(GOOD, H);
  const repos = otherRepos([`${H}/GitRepos/vintrack-freeproxy`, `${H}/GitRepos/zeta`], projects);
  assert.ok(fuzzyScore("vt", "Vintrack") > 0);
  assert.equal(fuzzyScore("zz", "Vintrack"), -1);
  assert.ok(scoreProject("vin", projects[0], H) > scoreProject("vin", repos[0], H));
  assert.ok(scoreProject("dev stack", projects[0], H) > 0, "tab names match");
  const q = buildRows(projects, repos, [], "vint", H);
  assert.equal(q[0].p.name, "Vintrack");
  assert.ok(q.every((r) => r.kind === "item"));
  const rows = buildRows(projects, repos, [repos[1].id, "p:Portfolio"], "", H);
  assert.deepEqual(rows.map((r) => r.kind === "head" ? `#${r.label}` : r.p.name),
    ["#Personal", "Vintrack", "#Projects", "Portfolio", "#Other repos", "zeta", "vintrack-freeproxy"]);
  assert.deepEqual(remember(["a", "b", "c"], "c"), ["c", "a", "b"]);
});
