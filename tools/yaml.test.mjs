import assert from "node:assert/strict";
import { test } from "node:test";
import { parseYaml } from "./yaml.mjs";

test("a workflow's shape: on stays a string key, nested maps and sequences", () => {
  const doc = parseYaml(`name: ci

on:
  push:
    branches: [main, "release/*"]
  pull_request:

permissions:
  contents: read

jobs:
  check:
    # a comment
    runs-on: \${{ github.event.pull_request.head.repo.fork && 'ubuntu-latest' || 'kosche-ci-ephemeral' }}
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - run: node --test tools/
`);
  assert.deepEqual(doc, {
    name: "ci",
    on: { push: { branches: ["main", "release/*"] }, pull_request: null },
    permissions: { contents: "read" },
    jobs: {
      check: {
        "runs-on": "${{ github.event.pull_request.head.repo.fork && 'ubuntu-latest' || 'kosche-ci-ephemeral' }}",
        "timeout-minutes": 5,
        steps: [
          { uses: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1", with: { "persist-credentials": false } },
          { run: "node --test tools/" },
        ],
      },
    },
  });
});

test("scalars resolve by the 1.2 core schema", () => {
  assert.deepEqual(parseYaml("a: true\nb: False\nc: ~\nd: 012\ne: 1.5\nf: on\ng: yes\nh: 0x1F\ni: '3'\nj:\n"), {
    a: true,
    b: false,
    c: null,
    d: 12,
    e: 1.5,
    f: "on",
    g: "yes",
    h: 31,
    i: "3",
    j: null,
  });
});

test("block scalars: literal, folded, chomping, indentation indicator", () => {
  const doc = parseYaml(`steps:
  - run: |
      echo one
        indented

      echo two
  - run: >-
      folded
      line

      next
  - keep: |+
      a

  - strip: |-
      b
  - explicit: |2
       lead
  - empty: |
x: 1
`);
  assert.deepEqual(doc, {
    steps: [
      { run: "echo one\n  indented\n\necho two\n" },
      { run: "folded line\nnext" },
      { keep: "a\n\n" },
      { strip: "b" },
      { explicit: " lead\n" },
      { empty: "" },
    ],
    x: 1,
  });
});

test("quoted scalars: escapes, '' in single quotes, over lines", () => {
  const doc = parseYaml(`a: "tab\\there \\"q\\" \\u00e9"
b: 'it''s # not a comment'
c: "one
  two

  three"
d: "x # y" # a comment
e: "joined\\
  on"
`);
  assert.deepEqual(doc, { a: 'tab\there "q" \u00e9', b: "it's # not a comment", c: "one two\nthree", d: "x # y", e: "joinedon" });
});

test("plain scalars: over lines, # inside, colons inside", () => {
  const doc = parseYaml(`if: github.event_name == 'push' &&
  github.ref == 'refs/heads/main'
url: https://example.com/a#b
key: a:b
`);
  assert.deepEqual(doc, { if: "github.event_name == 'push' && github.ref == 'refs/heads/main'", url: "https://example.com/a#b", key: "a:b" });
});

test("flow collections, also over lines", () => {
  const doc = parseYaml(`a: [1, "two", {x: y, z: [3]}]
b: {
  labels: [self-hosted,
    macOS],   # trailing comment
  group: "bays"
}
c: []
d: {}
`);
  assert.deepEqual(doc, { a: [1, "two", { x: "y", z: [3] }], b: { labels: ["self-hosted", "macOS"], group: "bays" }, c: [], d: {} });
});

test("a sequence at the key's indent, nested sequences, items that are maps", () => {
  const doc = parseYaml(`branches:
- main
- - nested
  - more
matrix:
  include:
    - os: macos
      arch: arm64
    -
      os: linux
`);
  assert.deepEqual(doc, {
    branches: ["main", ["nested", "more"]],
    matrix: { include: [{ os: "macos", arch: "arm64" }, { os: "linux" }] },
  });
});

test("anchors, aliases and merge keys", () => {
  const doc = parseYaml(`base: &base
  runs-on: ubuntu-latest
  timeout-minutes: 5
jobs:
  a:
    <<: *base
    timeout-minutes: 9
  b: *base
labels: &l [x, y]
again: *l
`);
  assert.deepEqual(doc.jobs.a, { "runs-on": "ubuntu-latest", "timeout-minutes": 9 });
  assert.deepEqual(doc.jobs.b, { "runs-on": "ubuntu-latest", "timeout-minutes": 5 });
  assert.deepEqual(doc.again, ["x", "y"]);
});

test("quoted keys, document markers, an empty file", () => {
  assert.deepEqual(parseYaml('---\n"on": push\n\'a b\': 1\n...\n'), { on: "push", "a b": 1 });
  assert.equal(parseYaml("# only a comment\n"), null);
  assert.equal(parseYaml(""), null);
});

test("refuses what it doesn't read, with the line", () => {
  assert.throws(() => parseYaml("a: !!str 1\n"), /line 1: tags/);
  assert.throws(() => parseYaml("a: 1\n---\nb: 2\n"), /line 2: more than one document/);
  assert.throws(() => parseYaml("a:\n\tb: 1\n"), /line 2: a tab/);
  assert.throws(() => parseYaml("a:\n  b: 1\n c: 2\n"), /line 3/);
  assert.throws(() => parseYaml("a: *nope\n"), /unknown alias/);
  assert.throws(() => parseYaml('a: "open\n'), /never ends/);
});

test("a key named __proto__ is an own key, not the prototype", () => {
  const doc = parseYaml("__proto__:\n  polluted: true\n");
  assert.equal(Object.getPrototypeOf(doc), Object.prototype);
  assert.deepEqual(Object.keys(doc), ["__proto__"]);
  assert.equal({}.polluted, undefined);
});

test("flow collections: an apostrophe in a plain scalar, a quoted scalar over lines with a # in it", () => {
  assert.deepEqual(parseYaml("env: {MESSAGE: it's fine, B: [don't, stop]}\n"), { env: { MESSAGE: "it's fine", B: ["don't", "stop"] } });
  assert.deepEqual(parseYaml('env: {MESSAGE: "hello\n  world # text"} # a comment\n'), { env: { MESSAGE: "hello world # text" } });
  assert.deepEqual(parseYaml("a: ['x # y',\n  'it''s'] # c\n"), { a: ["x # y", "it's"] });
  assert.deepEqual(parseYaml('a: ["one\\\n  two", b]\n'), { a: ["onetwo", "b"] });
});

test("flow collections: a quoted scalar after an anchor, with # and } inside", () => {
  assert.deepEqual(parseYaml('env: {MESSAGE: &msg "hello # world", COPY: *msg}\n'), { env: { MESSAGE: "hello # world", COPY: "hello # world" } });
  assert.deepEqual(parseYaml("a: [&x 'b } c', *x]\n"), { a: ["b } c", "b } c"] });
});

test("keep chomping at the end of the file keeps only the lines that are there", () => {
  assert.deepEqual(parseYaml("a: |+\n  one\n"), { a: "one\n" });
  assert.deepEqual(parseYaml("a: |+\n  one\n\n"), { a: "one\n\n" });
  assert.deepEqual(parseYaml("a: |+\n  one"), { a: "one\n" });
});

test("flow collections: & inside a plain scalar is not an anchor, so a quote after it is a character", () => {
  assert.deepEqual(parseYaml("env: {MESSAGE: foo &bar 'baz}\n"), { env: { MESSAGE: "foo &bar 'baz" } });
  assert.deepEqual(parseYaml('a: [x &y "z, w]\n'), { a: ['x &y "z', "w"] });
});
