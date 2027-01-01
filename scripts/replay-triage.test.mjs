import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assess,
  batches,
  inspect,
  markdown,
  paperKeys,
} from "./replay-triage.mjs";
import { fields } from "../src/submission.mjs";
const path = "submissions/test/README.md";
const tree = new Map([[path, { mode: "100644", size: 12 }]]);
const md = fields
  .map(
    ([k]) =>
      "## " +
      k +
      "\n" +
      (k === "来源定位" ? "https://example.org v1 p3" : k + "内容"),
  )
  .join("\n") + "\n\n## 证据摘抄\n\n### 原文 · 文本\n来源 https://example.org/paper\n定位 v1 表 1\n批注 核对两轮的分母\n~~~\n两轮⟦平均⟧\n~~~\n\n" + "## 附录\n";
const p = {
  number: 2,
  headRefOid: "a".repeat(40),
  createdAt: "2026-12-31",
  baseRefName: "main",
  author: { login: "a" },
  comments: [],
  reviews: [],
  body: "",
  changedFiles: 1,
  files: [{ path, changeType: "ADDED" }],
  statusCheckRollup: [
    { name: "build", workflowName: "PR Check", conclusion: "SUCCESS" },
  ],
};
test("空白稿只报根因，旧稿不按新模板退回", () => {
  assert.deepEqual(assess(p, tree, () => "\n").errors, ["正文为空"]);
  assert.equal(
    assess({ ...p, createdAt: "2026-12-29" }, tree, () => "旧正文").state,
    "旧稿待适配",
  );
  assert.equal(assess(p, tree, () => "旧正文").state, "待修复");
  assert.equal(
    inspect(md + " [证据](evidence/a)", path, tree, false).notes.length,
    1,
  );
});
test("批量记录按投稿人、编号和版本关联", () => {
  const c = {
    body: "**第二组** 原有确认不必重做 #2 aaaaaaaa",
    author: { login: "x" },
    url: "test",
  };
  const src = { ...p, number: 3, comments: [c] };
  assert.ok(batches([src, p]).get(2).partial);
  assert.equal(batches([src, { ...p, headRefOid: "b".repeat(40) }]).size, 0);
  assert.equal(batches([src, { ...p, author: { login: "other" } }]).size, 0);
});
test("声明只给候选，Draft 不自动拦截，缺数据和明确保留不进入候选", () => {
  const q = {
    ...p,
    isDraft: true,
    body:
      p.headRefOid +
      " 投稿人已核对正文附件摘抄互动分享，利益关系无，同意公开并授权 MITNC CC BY，已脱敏 GPT-6",
  };
  const route = (x) => assess({ ...q, ...x }, tree, () => md).state;
  assert.equal(route({}), "独立核查候选");
  assert.equal(route({ changedFiles: 2 }), "数据不全");
  assert.equal(route({ body: q.body + " 保留 Draft" }), "待确认核对");
  assert.equal(
    route({ body: q.body.replace(p.headRefOid, "bbbbbbb") }),
    "人工分流",
  );
  assert.equal(route({ statusCheckRollup: [] }), "等待系统");
  assert.equal(route({ files: [{ path: "src/test.js" }] }), "非投稿");
});
test("评论中的代填模板、他人声明或已撤回的授权不可放行", () => {
  const body =
    p.headRefOid +
    " 投稿人已核对正文附件摘抄互动分享，利益关系无，同意公开并授权 MITNC CC BY，已脱敏 GPT-6";
  for (const change of [
    { body: "<!-- " + body + " -->" },
    { body: "> " + body },
    { comments: [{ author: { login: "b" }, body }] },
    { body: body + "撤回授权" },
    { body, reviewDecision: "CHANGES_REQUESTED" },
  ]) {
    assert.notEqual(
      assess({ ...p, ...change }, tree, () => md).state,
      "独立核查候选",
    );
  }
});
test("附件异常、工程混改和孤立附件需要人工判断", () => {
  const attachment = {
    path: "submissions/test/evidence/a",
    changeType: "ADDED",
  };
  const q = { ...p, changedFiles: 2, files: [...p.files, attachment] };
  const t = new Map(tree).set(attachment.path, { size: 0, mode: "100644" });
  assert.equal(assess(q, t, () => md).state, "人工分流");
  assert.equal(
    assess({ ...p, files: [attachment] }, t, () => md).state,
    "人工分流",
  );
  assert.equal(
    assess({ ...q, files: [...p.files, { path: "src/a.js" }] }, t, () => md)
      .state,
    "人工分流",
  );
});
test("历史 Registry 的 PR 构建可识别，当前检查优先", () => {
  const old = [
    { name: "build", workflowName: "Registry", conclusion: "SUCCESS" },
    { name: "deploy", workflowName: "Registry", conclusion: "SKIPPED" },
  ];
  const check = (checks) =>
    assess({ ...p, statusCheckRollup: checks }, tree, () => md).build;
  assert.equal(check(old), "SUCCESS");
  assert.equal(check(old.slice(0, 1)), "UNKNOWN");
  assert.equal(
    check([
      ...old,
      { name: "build", workflowName: "PR Check", conclusion: "FAILURE" },
    ]),
    "FAILURE",
  );
});

const makeSubmission = (source, extra = "") =>
  fields
    .map(([k]) => "## " + k + "\n" + (k === "来源定位" ? source : k + "内容"))
    .join("\n") + extra;

test("已注销账号（author: null）在批量记录与分流评估中不崩溃且不可冒充投稿人", () => {
  const ghostComment = {
    body: "**第一组** 确认 #2 aaaaaaaa",
    author: null,
    url: "https://github.com/stlin256/paper-broadside/pull/3#issuecomment-1",
    createdAt: "2026-12-31T01:00:00Z",
  };
  const src = { ...p, number: 3, comments: [ghostComment] };
  const map = batches([src, p, { ...p, number: 4, author: null }]);
  assert.equal(map.get(2)?.authorReply, false);
  assert.equal(map.has(4), false);

  const validDeclaration =
    p.headRefOid +
    " 投稿人已核对正文附件摘抄互动分享，利益关系无，同意公开并授权 MITNC CC BY，已脱敏 GPT-6";
  // Ghost comment carrying declaration + followup wording must neither throw nor pass as own.
  const withGhostFollowup = assess(
    {
      ...p,
      comments: [
        {
          author: null,
          body: validDeclaration + " 已核对",
          url: "https://github.com/stlin256/paper-broadside/pull/2#issuecomment-2",
          createdAt: "2026-12-31T02:00:00Z",
        },
      ],
    },
    tree,
    () => md,
  );
  assert.equal(withGhostFollowup.followup, undefined);
  assert.notEqual(withGhostFollowup.state, "独立核查候选");

  // Ghost comment carrying a review hint still routes safely without throwing.
  const withGhostHint = assess(
    {
      ...p,
      comments: [
        {
          author: null,
          body: "请操作者补充确认",
          url: "https://github.com/stlin256/paper-broadside/pull/2#issuecomment-3",
          createdAt: "2026-12-31T03:00:00Z",
        },
      ],
    },
    tree,
    () => md,
  );
  assert.equal(
    withGhostHint.hint,
    "https://github.com/stlin256/paper-broadside/pull/2#issuecomment-3",
  );
  assert.equal(withGhostHint.state, "待确认核对");

  // Ghost PR author routes to manual triage safely.
  assert.equal(
    assess({ ...p, author: null }, tree, () => md).state,
    "人工分流",
  );
});

test("batches 大小写不敏感匹配 SHA 且容忍缺失 headRefOid", () => {
  const upperComment = {
    body: "**第一组** 确认 #2 AAAAAAAA #3 BbBbBbBb",
    author: { login: "a" },
    url: "https://github.com/stlin256/paper-broadside/pull/9#issuecomment-1",
  };
  const pr2 = { ...p, number: 2, headRefOid: "a".repeat(40) };
  const pr3 = { ...p, number: 3, headRefOid: "B".repeat(40) };
  const pr4 = { ...p, number: 4, headRefOid: undefined };
  const src = { ...p, number: 9, comments: [upperComment] };
  const found = batches([src, pr2, pr3, pr4]);
  assert.equal(found.get(2)?.authorReply, true);
  assert.equal(found.get(3)?.authorReply, true);
  assert.equal(found.has(4), false);

  const upperBody =
    p.headRefOid.toUpperCase() +
    " 投稿人已核对正文附件摘抄互动分享，利益关系无，同意公开并授权 MITNC CC BY，已脱敏 GPT-6";
  const res = assess({ ...p, body: upperBody }, tree, () => md);
  assert.equal(res.binding, "完整 SHA");
  assert.equal(res.state, "独立核查候选");
});

test("paperKeys 正确解码百分号 DOI、剔除末尾标点并统一 arXiv 变体与 DataCite DOI", () => {
  // Percent-encoded DOIs must decode and never truncate at % into colliding prefixes.
  assert.deepEqual(
    paperKeys("https://doi.org/10.18653/v1%2F2023.emnlp-main.20"),
    ["10.18653/v1/2023.emnlp-main.20"],
  );
  assert.deepEqual(
    paperKeys("https://doi.org/10.18653/v1%2F2024.acl-long.99"),
    ["10.18653/v1/2024.acl-long.99"],
  );
  assert.deepEqual(paperKeys("DOI: 10.18653/v1%2F2023.emnlp-main.20."), [
    "10.18653/v1/2023.emnlp-main.20",
  ]);
  assert.deepEqual(
    paperKeys("https://dl.acm.org/doi/10.18653/v1%2F2023.emnlp-main.20"),
    ["10.18653/v1/2023.emnlp-main.20"],
  );
  assert.deepEqual(
    paperKeys(
      "https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0053834",
    ),
    ["10.1371/journal.pone.0053834"],
  );
  // Malformed percent-encoding in doi.org URL must neither throw nor truncate to 10.18653/v1.
  assert.deepEqual(paperKeys("https://doi.org/10.18653/v1%ZZ"), []);

  // Trailing punctuation, balanced parentheses, and adjacent links.
  for (const sample of [
    "https://doi.org/10.1000/abc.",
    "(https://doi.org/10.1000/abc),",
    "https://doi.org/10.1000/abc;",
    "https://doi.org/10.1000/abc），见表1",
    "[论文](https://doi.org/10.1000/abc).",
    "https://doi.org/10.1000/abc/",
    "10.1000/abc/表1",
    "doi={10.1000/abc}",
  ])
    assert.deepEqual(paperKeys(sample), ["10.1000/abc"], sample);

  // Lookalike schemeless hostnames must not falsely match arxiv.org.
  assert.deepEqual(paperKeys("evil-arxiv.org/abs/2406.01574"), []);
  assert.deepEqual(paperKeys("url={https://arxiv.org/abs/2406.01574}"), [
    "2406.01574",
  ]);

  assert.deepEqual(
    paperKeys("[论文](https://doi.org/10.1016/S0140-6736(20)30183-5)."),
    ["10.1016/s0140-6736(20)30183-5"],
  );
  assert.deepEqual(
    paperKeys("[https://doi.org/10.1000/a](https://arxiv.org/abs/2401.12345)"),
    ["10.1000/a", "2401.12345"],
  );

  // Modern arXiv URLs (/abs, /pdf, /html, export.arxiv.org), prefixes, and DataCite DOIs.
  for (const sample of [
    "https://arxiv.org/abs/2406.01574v6",
    "https://arxiv.org/pdf/2406.01574v6.pdf",
    "https://arxiv.org/html/2406.01574v1",
    "https://arxiv.org/html/2406.01574v1/#S3.T1",
    "https://export.arxiv.org/abs/2406.01574v2",
    "https://export.arxiv.org/html/2406.01574v1",
    "https://www.arxiv.org/pdf/2406.01574.pdf",
    "arxiv.org/html/2406.01574v1",
    "arXiv:2406.01574v3",
    "arXiv：2406.01574",
    "10.48550/arXiv.2406.01574",
    "https://doi.org/10.48550/arXiv.2406.01574v2",
    "https://dx.doi.org/10.48550/ARXIV.2406.01574/",
  ])
    assert.deepEqual(paperKeys(sample), ["2406.01574"], sample);

  // Old-style arXiv IDs across URLs, prefixes, percent-encoding, and DataCite DOIs.
  for (const sample of [
    "https://arxiv.org/abs/hep-th/9901001v2",
    "https://arxiv.org/html/hep-th/9901001",
    "https://export.arxiv.org/pdf/hep-th/9901001v1.pdf",
    "https://arxiv.org/abs/hep-th%2F9901001",
    "export.arxiv.org/abs/hep-th/9901001",
    "arXiv:hep-th/9901001v2",
    "arXiv：hep-th/9901001",
    "10.48550/arXiv.hep-th/9901001",
    "https://doi.org/10.48550/arXiv.hep-th%2F9901001v1",
  ])
    assert.deepEqual(paperKeys(sample), ["hep-th/9901001"], sample);

  assert.deepEqual(paperKeys("https://arxiv.org/abs/math.GT/0309136v2"), [
    "math.gt/0309136",
  ]);
  assert.deepEqual(paperKeys(""), []);
  assert.deepEqual(paperKeys(null), []);
});

test("来源定位提取忽略注释与代码围栏内的伪标题和示例标识符", () => {
  const docWithDecoys =
    "<!--\r\n```md\r\n## 来源定位\r\nhttps://arxiv.org/abs/2401.99999\r\n-->\r\n" +
    "~~~md\r\n## 来源定位\r\nhttps://doi.org/10.18653/v1%2F2024.acl-long.99\r\n~~~\t\r\n" +
    makeSubmission(
      "<!-- https://arxiv.org/abs/2401.88888 -->\r\nhttps://doi.org/10.18653/v1%2F2023.emnlp-main.20 v1 p3",
      "\r\n```md\r\n## 来源定位\r\nhttps://arxiv.org/abs/2401.77777\r\n```\r\n",
    );
  const res = assess(p, tree, () => docWithDecoys);
  assert.deepEqual(res.keys, ["10.18653/v1/2023.emnlp-main.20"]);

  // Legacy submission without ## 来源定位 still ignores commented and fenced decoys.
  const legacyDoc = [
    "<!-- https://arxiv.org/abs/2401.99999 -->",
    "~~~md",
    "## 来源定位",
    "https://arxiv.org/abs/2401.88888",
    "~~~",
    "实际核对论文：https://export.arxiv.org/html/hep-th/9901001v2",
  ].join("\r\n");
  const legacyRes = assess(
    { ...p, createdAt: "2026-12-29" },
    tree,
    () => legacyDoc,
  );
  assert.deepEqual(legacyRes.keys, ["hep-th/9901001"]);
});

test("inspect 忽略 HTML 注释与反引号/波浪线围栏中的示例 evidence 链接，且不被注释内未闭合围栏迷惑", () => {
  const withIgnoredExamples =
    md +
    "\r\n<!-- [注释示例](evidence/comment.png) -->\r\n" +
    "<!--\r\n多行注释 [示例](evidence/multiline.png)\r\n-->\r\n" +
    "```markdown\r\n[反引号示例](evidence/backtick.png)\r\n```\t\r\n" +
    "~~~markdown\r\n[波浪线示例](evidence/tilde.png)\r\n~~~\t\r\n" +
    "````md\r\n```\r\n[嵌套示例](evidence/nested.png)\r\n```\r\n````\r\n";
  assert.deepEqual(inspect(withIgnoredExamples, path, tree, false), {
    errors: [],
    notes: [],
  });

  // Unclosed backtick or tilde fence inside an HTML comment must NOT hide real links after it.
  for (const opener of ["```md", "~~~md"]) {
    const doc =
      md +
      `\r\n<!--\r\n${opener}\r\n[注释内示例](evidence/ignored.png)\r\n-->\r\n` +
      "[真实缺失](evidence/missing.png)\r\n";
    assert.deepEqual(inspect(doc, path, tree, false).notes, [
      "本地附件链接未匹配",
    ]);
  }

  // Unclosed HTML comment inside a fence must NOT hide real links after the fence.
  const commentInFence =
    md +
    "\r\n~~~html\r\n<!-- unclosed\r\n[围栏内示例](evidence/ignored.png)\r\n~~~\t\r\n" +
    "[真实缺失](evidence/missing.png)\r\n";
  assert.deepEqual(inspect(commentInFence, path, tree, false).notes, [
    "本地附件链接未匹配",
  ]);

  // Inline comment followed by backticks on the same line must NOT open a fence.
  const inlineCommentTicks =
    md + "\r\n<!-- note --> ```\r\n[真实缺失](evidence/missing.png)\r\n";
  assert.deepEqual(inspect(inlineCommentTicks, path, tree, false).notes, [
    "本地附件链接未匹配",
  ]);

  // Unclosed <!-- typo earlier in prose must NOT stop a later fenced code block from being stripped.
  const unclosedCommentBeforeFence =
    md +
    "\r\n<!-- typo without closing\r\n```md\r\n[围栏示例](evidence/ignored.png)\r\n```\r\n";
  assert.deepEqual(
    inspect(unclosedCommentBeforeFence, path, tree, false).notes,
    [],
  );
});

test("markdown 转义表格单元格中的竖线、反斜杠竖线和换行", () => {
  const lines = [];
  const orig = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    markdown([
      {
        number: 42,
        sha: "abcdef1234567890",
        draft: true,
        state: "待修复",
        build: "FAIL|1\n2",
        binding: "短 SHA\r\n|测试",
        errors: ["错误 A | B\r\n第二行", "反斜杠\\|竖线"],
        notes: ["注释\n续行"],
        matches: ["PIR-1|2"],
      },
    ]);
  } finally {
    console.log = orig;
  }
  const output = lines.join("\n");
  const dataRow = output.split("\n").filter((l) => l.startsWith("| [#42]"));
  assert.equal(dataRow.length, 1);
  // Every unescaped pipe divides the 5 columns -> exactly 6 unescaped pipes in a 5-column row.
  const unescapedPipes = dataRow[0].match(/(?<!\\)(?:\\\\)*\|/g);
  assert.equal(unescapedPipes?.length, 6, dataRow[0]);
  assert.match(dataRow[0], /错误 A \\\| B 第二行/);
  assert.match(dataRow[0], /反斜杠\\\\\\\|竖线/);
  assert.match(dataRow[0], /FAIL\\\|1 2/);
  assert.match(dataRow[0], /短 SHA \\\|测试/);
  assert.match(dataRow[0], /PIR-1\\\|2/);
});

test("CLI 入口守卫在直接执行时正常运行 --offline --json", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "replay-triage-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "outputs", "triage"), { recursive: true });
  mkdirSync(join(dir, "data", "cases"), { recursive: true });
  writeFileSync(join(dir, "outputs", "triage", "open.json"), "[]");
  const script = join(import.meta.dirname, "replay-triage.mjs");
  const res = spawnSync(process.execPath, [script, "--offline", "--json"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), []);
});
