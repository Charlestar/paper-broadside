import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  createLibraryNavigator,
  createPendingSearch,
  createStagePointers,
  handleFilterEscape,
} from "../src/swarm-interaction.mjs";
import { routes } from "../src/swarm-location.ts";

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makePointerHarness({
  list = true,
  progress = 1,
  closing = false,
  listTouchPull = false,
} = {}) {
  const state = { list, progress, closing, listTouchPull };
  const log = {
    starts: 0,
    captures: [],
    hovers: [],
    dragChanges: [],
    pinches: [],
    swipes: [],
    pans: [],
    cancelPulls: 0,
  };
  let dragAttr = false;
  const formTargets = new Set();
  const pointers = createStagePointers({
    isClosing: () => state.closing,
    atList: () => state.list,
    getProgress: () => state.progress,
    inForm: (target) => formTargets.has(target),
    isListTouchPull: () => state.listTouchPull,
    onStart: () => {
      log.starts += 1;
    },
    onCapture: (e) => {
      log.captures.push(e.pointerId);
    },
    onHover: (e) => {
      log.hovers.push({ id: e.pointerId, x: e.clientX, y: e.clientY });
    },
    onDragChange: (active) => {
      dragAttr = active;
      log.dragChanges.push(active);
    },
    onPinch: (amount, x, y) => {
      log.pinches.push({ amount, x, y });
    },
    onSwipe: (amount) => {
      log.swipes.push(amount);
    },
    onPan: (dx, dy) => {
      log.pans.push({ dx, dy });
    },
    onCancelPull: () => {
      log.cancelPulls += 1;
    },
  });
  return {
    state,
    log,
    formTargets,
    pointers,
    get dragAttr() {
      return dragAttr;
    },
  };
}

test("Bug 1: 列表页单指触摸抬起或取消后正确清理，不触发幽灵双指缩放", () => {
  const fx = makePointerHarness({ list: true, progress: 1 });

  // 第 1 次单指触摸并滚动，浏览器触发 pointercancel（不走 setPointerCapture）
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 1,
    pointerType: "touch",
    clientX: 120,
    clientY: 400,
    target: {},
  });
  assert.equal(fx.log.captures.length, 0);
  assert.equal(fx.pointers.activeCount, 1);
  fx.pointers.onPointerMove({
    pointerId: 1,
    pointerType: "touch",
    clientX: 120,
    clientY: 320,
  });
  assert.equal(fx.log.pinches.length, 0);
  assert.equal(fx.dragAttr, false);
  fx.pointers.onPointerRelease(1);
  assert.equal(fx.pointers.activeCount, 0);

  // 第 2 次单指触摸移动并滑出舞台后通过 window pointerup 抬起
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 2,
    pointerType: "touch",
    clientX: 180,
    clientY: 260,
    target: {},
  });
  assert.equal(fx.pointers.activeCount, 1);
  fx.pointers.onPointerMove({
    pointerId: 2,
    pointerType: "touch",
    clientX: 140,
    clientY: 360,
  });
  assert.equal(fx.log.pinches.length, 0, "第 2 次单指移动不应误入双指缩放");
  assert.equal(fx.dragAttr, false, "单指列表滚动不应粘住 data-drag");
  fx.pointers.onPointerRelease(2);
  assert.equal(fx.pointers.activeCount, 0);

  // 切回标题页（非列表）后，单指拖动正常平移而非误判双指捏合
  fx.state.list = false;
  fx.state.progress = 0.72;
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 3,
    pointerType: "touch",
    clientX: 200,
    clientY: 200,
    target: {},
  });
  assert.deepEqual(fx.log.captures, [3]);
  fx.pointers.onPointerMove({
    pointerId: 3,
    pointerType: "touch",
    clientX: 230,
    clientY: 215,
  });
  assert.equal(fx.log.pinches.length, 0);
  assert.deepEqual(fx.log.pans, [{ dx: 30, dy: 15 }]);
  assert.equal(fx.dragAttr, true);
  fx.pointers.onPointerRelease(3);
  assert.equal(fx.dragAttr, false);
  assert.equal(fx.pointers.shouldSuppressClick(), true);

  // 下一次轻点未超过 5px 阈值，不拦截 click
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 4,
    pointerType: "touch",
    clientX: 100,
    clientY: 100,
    target: {},
  });
  fx.pointers.onPointerMove({
    pointerId: 4,
    pointerType: "touch",
    clientX: 102,
    clientY: 102,
  });
  fx.pointers.onPointerRelease(4);
  assert.equal(fx.pointers.shouldSuppressClick(), false);
});

test("Bug 1: 列表页及前序层级的真实双指捏合仍正常工作，且切换层级清空指针状态", () => {
  const fx = makePointerHarness({ list: true, progress: 1 });

  // Step 3 真实双指同时按下并向内收拢
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 10,
    pointerType: "touch",
    clientX: 100,
    clientY: 300,
    target: {},
  });
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 11,
    pointerType: "touch",
    clientX: 300,
    clientY: 300,
    target: {},
  });
  assert.equal(fx.pointers.activeCount, 2);
  fx.pointers.onPointerMove({
    pointerId: 11,
    pointerType: "touch",
    clientX: 220,
    clientY: 300,
  });
  assert.equal(fx.log.pinches.length, 1);
  assert(fx.log.pinches[0].amount < 0, "双指收拢应产生负向缩放量");
  assert.equal(fx.dragAttr, true);

  // 中途松开一指放弃捏合：移除 data-drag 并取消 pull 状态
  fx.pointers.onPointerRelease(11);
  assert.equal(fx.pointers.activeCount, 1);
  assert.equal(fx.dragAttr, false);
  assert.equal(fx.log.cancelPulls, 1);
  fx.pointers.onPointerRelease(10);
  assert.equal(fx.pointers.activeCount, 0);

  // 再次双指收拢触发 go() -> clear()：残留指针与 data-drag 立即清零
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 12,
    pointerType: "touch",
    clientX: 100,
    clientY: 300,
    target: {},
  });
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 13,
    pointerType: "touch",
    clientX: 300,
    clientY: 300,
    target: {},
  });
  fx.pointers.onPointerMove({
    pointerId: 13,
    pointerType: "touch",
    clientX: 200,
    clientY: 300,
  });
  assert.equal(fx.dragAttr, true);
  fx.pointers.clear();
  assert.equal(fx.pointers.activeCount, 0);
  assert.equal(fx.dragAttr, false);

  // Step 1/2 真实双指放大仍可触发正向 pinch，松开一指后余指可直接平移
  fx.state.list = false;
  fx.state.progress = 0.38;
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 20,
    pointerType: "touch",
    clientX: 150,
    clientY: 200,
    target: {},
  });
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 21,
    pointerType: "touch",
    clientX: 250,
    clientY: 200,
    target: {},
  });
  fx.pointers.onPointerMove({
    pointerId: 21,
    pointerType: "touch",
    clientX: 310,
    clientY: 200,
  });
  assert(fx.log.pinches.at(-1).amount > 0, "Step 1 双指张开应产生正向缩放量");
  fx.pointers.onPointerRelease(21);
  fx.pointers.onPointerMove({
    pointerId: 20,
    pointerType: "touch",
    clientX: 152,
    clientY: 201,
  });
  assert.deepEqual(
    fx.log.pans.at(-1),
    { dx: 2, dy: 1 },
    "松开第二指后，第一指应顺畅平移而非被旧 deadzone 吞掉",
  );
  fx.pointers.reset();
  assert.equal(fx.pointers.activeCount, 0);
  assert.equal(fx.pointers.shouldSuppressClick(), false);

  // Step 0 单指上滑进入 onSwipe；表单内指针和列表页鼠标指针被忽略
  fx.state.progress = 0.1;
  const formNode = {};
  fx.formTargets.add(formNode);
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 30,
    pointerType: "touch",
    clientX: 100,
    clientY: 300,
    target: formNode,
  });
  assert.equal(fx.pointers.activeCount, 0);
  fx.pointers.onPointerDown({
    button: 0,
    pointerId: 31,
    pointerType: "touch",
    clientX: 100,
    clientY: 300,
    target: {},
  });
  fx.pointers.onPointerMove({
    pointerId: 31,
    pointerType: "touch",
    clientX: 100,
    clientY: 243,
  });
  assert.equal(fx.log.swipes.length, 1);
  assert(fx.log.swipes[0] > 0);

  // 确认 swarm-journey.ts 已接入 createStagePointers 与 window 级抬起/取消清理
  const journeySource = readFileSync("src/swarm-journey.ts", "utf8");
  assert(journeySource.includes("createStagePointers("));
  assert.match(journeySource, /window\.addEventListener\(\s*"pointerup"/);
  assert.match(journeySource, /window\.addEventListener\(\s*"pointercancel"/);
  assert(journeySource.includes("pointers.clear()"));
  assert(journeySource.includes("pointers.reset()"));
});

test("Bug 2: 关闭筛选抽屉或移除筛选标签后，Escape 放行到文档层级以退出弹层/旅程", () => {
  const input = { name: "q" };
  const toggle = { name: "toggle" };
  const chip = { name: "chip" };
  const resetBtn = { name: "reset" };

  let drawerOpen = true;
  let query = "transformer";
  let focused = toggle;
  let blurred = 0;
  let documentEscapes = 0;

  function dispatchEscape(
    target,
    { isComposing = false, key = "Escape" } = {},
  ) {
    let stopped = false;
    let prevented = false;
    const event = {
      key,
      target,
      isComposing,
      stopPropagation() {
        stopped = true;
      },
      preventDefault() {
        prevented = true;
      },
    };
    const handled = handleFilterEscape(event, {
      isDrawerOpen: () => drawerOpen,
      isInputTarget: (t) => t === input,
      hasQuery: () => !!query,
      closeDrawer: () => {
        drawerOpen = false;
        focused = toggle;
      },
      clearQuery: () => {
        query = "";
      },
      blurInput: () => {
        blurred += 1;
        focused = null;
      },
    });
    if (!stopped && !prevented && key === "Escape" && !isComposing) {
      documentEscapes += 1;
    }
    return { handled, stopped, prevented };
  }

  // 1) 抽屉展开时按 Escape：收起抽屉并将焦点移到 toggle，不冒泡到 document
  const first = dispatchEscape(input);
  assert.deepEqual(first, { handled: true, stopped: true, prevented: true });
  assert.equal(drawerOpen, false);
  assert.equal(focused, toggle);
  assert.equal(query, "transformer", "关闭抽屉时不应同时清空搜索词");
  assert.equal(documentEscapes, 0);

  // 2) 焦点在 toggle 且抽屉已关闭时再按 Escape：不拦截，直接传给 document
  const second = dispatchEscape(toggle);
  assert.deepEqual(second, {
    handled: false,
    stopped: false,
    prevented: false,
  });
  assert.equal(documentEscapes, 1);
  assert.equal(query, "transformer");

  // 3) 焦点在筛选标签移除按钮或重置按钮时：同样放行到 document
  assert.equal(dispatchEscape(chip).stopped, false);
  assert.equal(dispatchEscape(resetBtn).stopped, false);
  assert.equal(documentEscapes, 3);

  // 4) 焦点在 input 且有搜索词：先清空搜索词，再按 Escape 失焦，之后外部 Escape 到达 document
  const clearStep = dispatchEscape(input);
  assert.deepEqual(clearStep, {
    handled: true,
    stopped: true,
    prevented: true,
  });
  assert.equal(query, "");
  assert.equal(blurred, 0);
  assert.equal(documentEscapes, 3);

  const blurStep = dispatchEscape(input);
  assert.deepEqual(blurStep, { handled: true, stopped: true, prevented: true });
  assert.equal(blurred, 1);
  assert.equal(documentEscapes, 3);

  // 5) IME 组合输入期间按 Escape：只 stopPropagation，不清空、不失焦、不关抽屉
  drawerOpen = true;
  query = "zhong";
  const composing = dispatchEscape(input, { isComposing: true });
  assert.deepEqual(composing, {
    handled: true,
    stopped: true,
    prevented: false,
  });
  assert.equal(drawerOpen, true);
  assert.equal(query, "zhong");

  // 6) 非 Escape 键直接忽略
  assert.deepEqual(dispatchEscape(input, { key: "Enter" }), {
    handled: false,
    stopped: false,
    prevented: false,
  });

  const filtersSource = readFileSync("src/swarm-filters.ts", "utf8");
  assert(filtersSource.includes("handleFilterEscape("));
});

test("Bug 3: 懒加载 swarm.json 期间切换视图标签保留待提交搜索词并在加载完成后作用于新视图", async () => {
  const indexLoad = deferred();
  let mode = "fields";
  let urlQuery = "";
  let inputValue = "";
  let outputText = "219 条案件";
  let totalText = "219 条案件";
  let hiddenOrInert = false;
  let lastControls;
  const changes = [];
  let submits = 0;

  const search = createPendingSearch({
    loadText: () => indexLoad.promise,
    isHiddenOrInert: () => hiddenOrInert,
    getInputValue: () => inputValue,
    setInputValue: (v) => {
      inputValue = v;
    },
    setOutput: (text) => {
      outputText = text;
    },
    getTotal: () => totalText,
    onSyncControls: (params) => {
      lastControls = params.toString();
    },
    onChange: (value, animate) => {
      changes.push({ mode, value, animate });
      urlQuery = value;
      search.sync(urlQuery, { preservePending: false });
    },
    onSubmit: () => {
      submits += 1;
    },
  });

  // 初始渲染同步
  search.sync("");
  assert.equal(inputValue, "");
  assert.equal(search.isPending, false);

  // 用户在 fields 模式输入关键词，此时 swarm.json 仍在加载
  const pendingApply = search.update("q", "transformer");
  assert.equal(inputValue, "transformer");
  assert.equal(outputText, "加载索引…");
  assert.equal(search.isPending, true);
  assert.equal(lastControls, "q=transformer");

  // 加载完成前连续切换模式标签（list -> cases），URL query 仍为 ""
  mode = "list";
  let synced = search.sync(urlQuery, { preservePending: true });
  assert.equal(synced.keepPending, true);
  assert.equal(synced.committed.toString(), "");
  assert.equal(synced.params.get("q"), "transformer");
  assert.equal(inputValue, "transformer");
  assert.equal(outputText, "加载索引…");

  mode = "cases";
  synced = search.sync(urlQuery, { preservePending: true });
  assert.equal(synced.keepPending, true);
  assert.equal(inputValue, "transformer");

  // 索引加载完成：待提交搜索词应用到当前的新视图 cases
  indexLoad.resolve();
  await pendingApply;
  assert.equal(search.isPending, false);
  assert.deepEqual(changes, [
    { mode: "cases", value: "q=transformer", animate: false },
  ]);
  assert.equal(urlQuery, "q=transformer");
  assert.equal(inputValue, "transformer");
  assert.equal(submits, 0);
});

test("Bug 3 边界: popstate/外部查询变更会取消挂起搜索，加载失败后仍可回车重试", async () => {
  // 1) popstate（preservePending: false）覆盖挂起搜索并忽略过期 resolve
  {
    const indexLoad = deferred();
    let inputValue = "";
    let outputText = "";
    const changes = [];
    const search = createPendingSearch({
      loadText: () => indexLoad.promise,
      isHiddenOrInert: () => false,
      getInputValue: () => inputValue,
      setInputValue: (v) => {
        inputValue = v;
      },
      setOutput: (text) => {
        outputText = text;
      },
      getTotal: () => "10 条案件",
      onSyncControls: () => {},
      onChange: (value) => changes.push(value),
    });

    const inFlight = search.update("q", "stale");
    assert.equal(search.isPending, true);
    const popped = search.sync("f8=%E6%B3%9B+AI", { preservePending: false });
    assert.equal(popped.keepPending, false);
    assert.equal(inputValue, "");
    assert.equal(search.isPending, false);

    indexLoad.resolve();
    await inFlight;
    assert.deepEqual(changes, [], "已取消的挂起搜索不应在 popstate 后回写");
    assert.equal(outputText, "加载索引…");
  }

  // 2) 切标签期间加载失败 -> 保留输入词并显示错误 -> 回车重试成功并触发 onSubmit
  {
    const firstLoad = deferred();
    let ready = false;
    let inputValue = "";
    let outputText = "";
    let submits = 0;
    const changes = [];
    const search = createPendingSearch({
      loadText: () => (ready ? undefined : firstLoad.promise),
      isHiddenOrInert: () => false,
      getInputValue: () => inputValue,
      setInputValue: (v) => {
        inputValue = v;
      },
      setOutput: (text) => {
        outputText = text;
      },
      getTotal: () => "5 条案件",
      onSyncControls: () => {},
      onChange: (value) => changes.push(value),
      onSubmit: () => {
        submits += 1;
      },
    });

    const failed = search.update("q", "retryme");
    search.sync("", { preservePending: true });
    firstLoad.reject(new Error("offline"));
    await failed;
    assert.equal(outputText, "加载失败，回车重试");
    assert.equal(inputValue, "retryme");
    assert.deepEqual(changes, []);

    ready = true;
    await search.apply(false, true);
    assert.deepEqual(changes, ["q=retryme"]);
    assert.equal(submits, 1);
    assert.equal(outputText, "5 条案件");
  }

  // 3) 加载中途切标签后又清空输入：立即恢复 total 并同步控件
  {
    const indexLoad = deferred();
    let inputValue = "";
    let outputText = "20 条案件";
    let controls = "";
    const changes = [];
    const search = createPendingSearch({
      loadText: () => indexLoad.promise,
      isHiddenOrInert: () => false,
      getInputValue: () => inputValue,
      setInputValue: (v) => {
        inputValue = v;
      },
      setOutput: (text) => {
        outputText = text;
      },
      getTotal: () => "20 条案件",
      onSyncControls: (p) => {
        controls = p.toString();
      },
      onChange: (v) => changes.push(v),
    });

    const first = search.update("q", "temp");
    search.sync("", { preservePending: true });
    assert.equal(controls, "q=temp");
    await search.reset();
    assert.equal(inputValue, "");
    assert.equal(controls, "");
    assert.equal(outputText, "20 条案件");
    assert.equal(search.isPending, false);
    indexLoad.resolve();
    await first;
    assert.deepEqual(changes, [""]);
  }

  // 4) 全新/空闲实例（revision === 0, pendingRevision === 0）调用 preservePending: true 不得误判挂起
  {
    let inputValue = "";
    const fresh = createPendingSearch({
      loadText: () => undefined,
      isHiddenOrInert: () => false,
      getInputValue: () => inputValue,
      setInputValue: (v) => {
        inputValue = v;
      },
      setOutput: () => {},
      getTotal: () => "10 条案件",
      onSyncControls: () => {},
      onChange: () => {},
    });
    assert.equal(fresh.isPending, false);
    const synced = fresh.sync("q=hello", { preservePending: true });
    assert.equal(synced.keepPending, false);
    assert.equal(synced.params.get("q"), "hello");
    assert.equal(inputValue, "hello");
    assert.equal(fresh.isPending, false);
  }

  const swarmSource = readFileSync("src/swarm.ts", "utf8");
  assert(swarmSource.includes("switchMode(next, true, true)"));
  assert(swarmSource.includes("preservePending && nextQuery === query"));
});

test("Bug 4: data-ready 后 popstate 加载全文索引失败时恢复可见错误与重试按钮，重试成功重新展示视图", async () => {
  let href = "https://example.org/cases/";
  let route = { mode: "fields", query: "", within: "" };
  let ready = false;
  let loadingMsg = "正在载入案件图谱…";
  let retryVisible = false;
  let failureResets = 0;
  const restored = [];
  const revealed = [];
  let loader = () => undefined;

  const nav = createLibraryNavigator({
    readRoute: () => route,
    getHref: () => href,
    loadText: () => loader(),
    isReady: () => ready,
    setReady: (value) => {
      ready = value;
    },
    setLoadingState: (msg, showRetry) => {
      loadingMsg = msg;
      retryVisible = showRetry;
    },
    onFailureReset: () => {
      failureResets += 1;
    },
    onRestore: () => {
      restored.push(href);
    },
    onReveal: (mode) => {
      assert.equal(
        ready,
        true,
        "onReveal 运行前必须已重新设置 data-ready 以便正确测量画布",
      );
      revealed.push({ mode, href });
    },
  });

  // 1) 初始无 ?q= 载入：直接设置 data-ready
  nav.navigate();
  assert.equal(ready, true);
  assert.deepEqual(revealed, [{ mode: "fields", href }]);

  // 2) popstate 跳转到需要全文索引的 ?q=foo，loadText() 失败
  const failFirst = deferred();
  loader = () => failFirst.promise;
  href = "https://example.org/cases/?q=foo";
  route = { mode: "fields", query: "q=foo", within: "" };
  nav.navigate();
  assert.equal(ready, true, "请求进行中不提前闪烁隐藏已就绪页面");
  failFirst.reject(new Error("503"));
  await flushMicrotasks();
  assert.equal(ready, false, "失败后应移除 data-ready 使错误与重试按钮可见");
  assert.equal(failureResets, 1, "失败后应重置旅程并恢复静态列表兜底");
  assert.equal(loadingMsg, "全文索引加载失败。");
  assert.equal(retryVisible, true);

  // 3) 点击重试按钮：先显示加载中并隐藏重试，成功后恢复 data-ready 并展示新视图
  const succeedRetry = deferred();
  loader = () => succeedRetry.promise;
  nav.retry();
  assert.equal(loadingMsg, "正在载入全文索引…");
  assert.equal(retryVisible, false);
  loader = () => undefined;
  succeedRetry.resolve();
  await flushMicrotasks();
  assert.equal(ready, true);
  assert.deepEqual(revealed.at(-1), {
    mode: "fields",
    href: "https://example.org/cases/?q=foo",
  });

  // 4) 索引已就绪时再 popstate 跳转到带组内搜索的 within=q%3Dbar：保持 data-ready 并走 onRestore
  href = "https://example.org/cases/#swarm/fields/17/list?within=q%3Dbar";
  route = { mode: "fields", query: "", within: "q=bar" };
  nav.navigate();
  assert.equal(ready, true);
  assert.deepEqual(restored, [href]);

  // 5) 边界：popstate 发起失败请求期间若已切回无查询 URL，过期拒绝不得破坏 data-ready
  const staleFail = deferred();
  loader = () => staleFail.promise;
  href = "https://example.org/cases/?q=slow";
  route = { mode: "fields", query: "q=slow", within: "" };
  nav.navigate();
  href = "https://example.org/cases/";
  route = { mode: "fields", query: "", within: "" };
  nav.navigate();
  staleFail.reject(new Error("stale"));
  await flushMicrotasks();
  assert.equal(
    ready,
    true,
    "过期请求的失败不应撤掉当前无查询页面的 data-ready",
  );
  assert.equal(failureResets, 1);

  // 6) 边界：失败界面（!data-ready）下若用户直接按浏览器返回到无查询页，立即恢复 data-ready
  const failWithin = deferred();
  loader = () => failWithin.promise;
  href = "https://example.org/cases/#swarm/fields/17/list?within=q%3Doffline";
  route = { mode: "fields", query: "", within: "q=offline" };
  nav.navigate();
  failWithin.reject(new Error("offline"));
  await flushMicrotasks();
  assert.equal(ready, false);
  assert.equal(failureResets, 2);

  href = "https://example.org/cases/";
  route = { mode: "fields", query: "", within: "" };
  nav.navigate();
  assert.equal(ready, true);

  const swarmSource = readFileSync("src/swarm.ts", "utf8");
  assert(swarmSource.includes("createLibraryNavigator("));
  assert(swarmSource.includes("journey.reset()"));
  assert(swarmSource.includes("showGallery(false)"));
});

function setupMockBrowser(t, url, { asyncGo = false } = {}) {
  const previous = {
    location: globalThis.location,
    history: globalThis.history,
    window: globalThis.window,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  const popListeners = new Set();
  globalThis.window = {
    addEventListener(type, fn) {
      if (type === "popstate") popListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "popstate") popListeners.delete(fn);
    },
    dispatchPopState() {
      for (const fn of [...popListeners]) fn({ type: "popstate" });
    },
  };
  globalThis.location = new URL(url, "https://example.org/");
  const entries = [[null, globalThis.location]];
  let cursor = 0;
  let pendingGo = null;
  let goCalls = 0;
  globalThis.history = {
    state: null,
    pushState(state, _title, nextUrl) {
      entries.splice(++cursor);
      this.replaceState(state, _title, nextUrl);
    },
    replaceState(state, _title, nextUrl) {
      this.state = state;
      globalThis.location = new URL(nextUrl, globalThis.location);
      entries[cursor] = [state, globalThis.location];
    },
    back() {
      this.go(-1);
    },
    go(delta) {
      goCalls += 1;
      const apply = () => {
        cursor += delta;
        assert.ok(entries[cursor], "历史回退不能越过本次浏览的入口");
        [this.state, globalThis.location] = entries[cursor];
        if (asyncGo) globalThis.window.dispatchPopState();
      };
      if (asyncGo) {
        pendingGo = apply;
      } else {
        apply();
      }
    },
  };
  return {
    get cursor() {
      return cursor;
    },
    get goCalls() {
      return goCalls;
    },
    get popListenerCount() {
      return popListeners.size;
    },
    stackUrls() {
      return entries.map(([, loc]) => loc.pathname + loc.search + loc.hash);
    },
    flushGo() {
      assert.ok(pendingGo, "预期有挂起的异步 history.go()");
      const run = pendingGo;
      pendingGo = null;
      run();
    },
  };
}

for (const asyncGo of [false, true]) {
  test(`Bug 5 (${asyncGo ? "异步浏览器 popstate" : "同步 history"}): 深链步进后点击 × 折叠中间历史且不越过入口`, (t) => {
    const browser = setupMockBrowser(t, "cases/#swarm/fields/17/shape", {
      asyncGo,
    });
    const api = routes(true);

    // 模拟 swarm.ts 注册的 popstate 监听器（早于 leaveView 时挂上的监听）
    const seenRoutes = [];
    if (asyncGo) {
      window.addEventListener("popstate", () => {
        seenRoutes.push(api.readRoute());
      });
    }

    assert.equal(api.visitStep("fields", "17", 1), true);
    assert.equal(api.visitStep("fields", "17", 2), true);
    assert.equal(browser.cursor, 2);

    api.leaveView(false);
    if (asyncGo) {
      // history.go(-2) 尚未落地前，不应过早改写顶层记录
      assert.equal(browser.cursor, 2);
      browser.flushGo();
      assert.equal(seenRoutes.length, 1);
      assert.deepEqual(seenRoutes[0], {
        mode: "fields",
        key: "",
        step: 0,
        query: "",
        within: "",
      });
    }

    assert.equal(browser.cursor, 0, "退出深链旅程后应回到入口槽位 0");
    assert.equal(location.href, "https://example.org/cases/");
    assert.equal(browser.stackUrls()[0], "/cases/");
    assert.equal(
      browser.popListenerCount,
      asyncGo ? 1 : 0,
      "临时 popstate 监听应在落地后清理",
    );
  });
}

test("Bug 5 边界: 深链保留模式与查询、先退后进不越界、首页深链 × 与正常站内进入均不退化", (t) => {
  // 1) 非默认模式 + 查询 + 旧 arXiv 别名深链
  {
    const browser = setupMockBrowser(
      t,
      "cases/?q=AI#swarm/fields/cs.RO/shape",
      { asyncGo: true },
    );
    const api = routes(true);
    api.visitStep("arxiv", "cs.RO", 1);
    api.visitStep("arxiv", "cs.RO", 3, undefined, "year=2025");
    assert.equal(browser.cursor, 2);
    api.leaveView(false);
    browser.flushGo();
    assert.equal(browser.cursor, 0);
    assert.equal(location.href, "https://example.org/cases/?q=AI#swarm/arxiv");
    assert.equal(browser.popListenerCount, 0);
  }

  // 2) 从 list 深链先回退到 topics（replaceView，trail=0），再前进到 titles（trail=1），点击 × 只退 1 步不越界
  {
    const browser = setupMockBrowser(t, "cases/#swarm/fields/17/list", {
      asyncGo: true,
    });
    const api = routes(true);
    assert.equal(api.visitStep("fields", "17", 1), true);
    assert.equal(browser.cursor, 0);
    assert.equal(api.visitStep("fields", "17", 2), true);
    assert.equal(browser.cursor, 1);
    api.leaveView(false);
    browser.flushGo();
    assert.equal(browser.cursor, 0);
    assert.equal(location.href, "https://example.org/cases/");
  }

  // 3) 深链未发生步进时点击 × 不调用 history.go，仅替换当前记录
  {
    const browser = setupMockBrowser(
      t,
      "cases/#swarm/cases/%E8%AF%84%E6%B5%8B%E4%B8%8E%E7%BB%93%E8%AE%BA/shape",
      {
        asyncGo: true,
      },
    );
    const api = routes(true);
    api.leaveView(false);
    assert.equal(browser.goCalls, 0);
    assert.equal(browser.cursor, 0);
    assert.equal(location.href, "https://example.org/cases/#swarm/cases");
  }

  // 4) 首页弹层深链步进后关闭（leaveView(true)）同样折叠中间历史回到首页
  {
    const browser = setupMockBrowser(t, "?other=1#swarm/fields/17/shape", {
      asyncGo: true,
    });
    const api = routes(false);
    api.visitStep("fields", "17", 1);
    api.visitStep("fields", "17", 2);
    assert.equal(browser.cursor, 2);
    api.leaveView(true);
    browser.flushGo();
    assert.equal(browser.cursor, 0);
    assert.equal(location.href, "https://example.org/?other=1");
    assert.equal(api.readRoute(), undefined);
    assert.equal(browser.popListenerCount, 0);
  }

  // 5) 正常站内点击进入（swarmChild === true）退出仍直接回退到图谱入口且不改动入口记录
  {
    const browser = setupMockBrowser(t, "cases/?q=AI", { asyncGo: true });
    const api = routes(true);
    api.pushView("cases");
    const atlasUrl = location.href;
    api.pushView("cases", "评测与结论");
    api.visitStep("cases", "评测与结论", 1);
    api.visitStep("cases", "评测与结论", 2);
    assert.equal(browser.cursor, 4);
    api.leaveView(false);
    browser.flushGo();
    assert.equal(browser.cursor, 1);
    assert.equal(location.href, atlasUrl);
    assert.equal(browser.popListenerCount, 0);
  }
});
