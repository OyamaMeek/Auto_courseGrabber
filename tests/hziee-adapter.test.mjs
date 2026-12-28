import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../courseGrabber.js", import.meta.url), "utf8");

const SAMPLE_IMG_1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const SAMPLE_IMG_2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAADYv8WvAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

class MiniClassList {
  constructor(el) {
    this.el = el;
  }
  _set() {
    return new Set(String(this.el._className || "").split(/\s+/).filter(Boolean));
  }
  _write(set) {
    this.el._className = Array.from(set).join(" ");
  }
  add(...names) {
    const s = this._set();
    names.forEach((n) => s.add(n));
    this._write(s);
  }
  remove(...names) {
    const s = this._set();
    names.forEach((n) => s.delete(n));
    this._write(s);
  }
  toggle(name) {
    const s = this._set();
    if (s.has(name)) {
      s.delete(name);
      this._write(s);
      return false;
    }
    s.add(name);
    this._write(s);
    return true;
  }
  contains(name) {
    return this._set().has(name);
  }
}

class MiniElement {
  constructor(tagName, attrs = {}, text = "") {
    this.tagName = tagName.toUpperCase();
    this.nodeType = 1;
    this._attrs = {};
    this._className = "";
    this.children = [];
    this.parentElement = null;
    this.style = {};
    this.classList = new MiniClassList(this);
    this._text = text;
    this.value = attrs.value ?? "";
    this.disabled = Boolean(attrs.disabled);
    this.checked = Boolean(attrs.checked);
    this.focused = false;
    this.onclick = null;
    this.oninput = null;
    this.onchange = null;
    this.onkeydown = null;
    this._listeners = new Map();
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") this._className = String(v);
      else if (k === "id") this._id = String(v);
      else if (k === "value") this.value = String(v);
      else if (k === "disabled") this.disabled = Boolean(v);
      else if (k === "checked") this.checked = Boolean(v);
      else this._attrs[k] = String(v);
    }
  }
  get id() {
    return this._id || "";
  }
  set id(v) {
    this._id = String(v || "");
  }
  get className() {
    return this._className;
  }
  set className(v) {
    this._className = String(v || "");
  }
  get href() {
    return this._attrs.href || "";
  }
  get target() {
    return this._attrs.target || "";
  }
  get textContent() {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? "");
  }
  get firstChild() {
    return this.children[0] || null;
  }
  get rows() {
    return this.tagName === "TABLE" ? this.querySelectorAll("tr") : this.children.filter((c) => c.tagName === "TR");
  }
  get cells() {
    return this.children.filter((c) => c.tagName === "TD" || c.tagName === "TH");
  }
  get innerHTML() {
    return this._innerHTML || "";
  }
  set innerHTML(html) {
    this._innerHTML = String(html || "");
    this.children = [];
    this._text = "";
    // Create placeholder children for IDs so getPanelEl/querySelector work in sandbox
    for (const [, id] of this._innerHTML.matchAll(/id=["']([^"']+)["']/g)) {
      const child = new MiniElement("div", { id });
      this.appendChild(child);
    }
  }
  getAttribute(name) {
    if (name === "id") return this._id ?? null;
    if (name === "class") return this._className || null;
    if (name === "value") return this.value;
    if (name === "disabled") return this.disabled ? "" : null;
    return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
  }
  setAttribute(name, val) {
    if (name === "id") this._id = String(val);
    else if (name === "class") this._className = String(val);
    else if (name === "value") this.value = String(val);
    else if (name === "disabled") this.disabled = true;
    else this._attrs[name] = String(val);
  }
  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
    return this;
  }
  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  focus() {
    this.focused = true;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this._listeners.get(type)?.delete(fn);
  }
  dispatchEvent(event) {
    const ev = event || {};
    if (!ev.target) ev.target = this;
    for (const fn of [...(this._listeners.get(ev.type) || [])]) fn(ev);
    if (ev.type === "input" && typeof this.oninput === "function") this.oninput(ev);
    if (ev.type === "change" && typeof this.onchange === "function") this.onchange(ev);
    return true;
  }
  click() {
    const ev = {
      type: "click",
      target: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    if (this._onWindowClick) this._onWindowClick(ev);
    if (this.tagName === "INPUT" && this._attrs.type === "radio" && !this.disabled) {
      this.checked = true;
    }
    if (typeof this.onclick === "function") this.onclick(ev);
    for (const fn of [...(this._listeners.get("click") || [])]) fn(ev);
    return ev;
  }
  matches(selector) {
    return selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .some((part) => matchesDescendantSelector(this, part));
  }
  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(selector) {
    const out = [];
    const visit = (node) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function matchesCompound(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  if (compound === "*") return true;
  let rest = compound;
  const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const tokenRe =
    /#([a-zA-Z0-9_-]+)|\.([a-zA-Z0-9_-]+)|:disabled|\[([a-zA-Z0-9_:-]+)(?:=?(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
  let matched = 0;
  for (const m of rest.matchAll(tokenRe)) {
    matched += m[0].length;
    if (m[0] === ":disabled") {
      if (!el.disabled) return false;
    } else if (m[1]) {
      if (el.id !== m[1]) return false;
    } else if (m[2]) {
      if (!el.classList.contains(m[2])) return false;
    } else if (m[3]) {
      const attr = m[3];
      const hasEq = m[0].includes("=");
      const expected = m[4] ?? m[5] ?? m[6] ?? "";
      const actual = el.getAttribute(attr);
      if (!hasEq) {
        if (actual === null) return false;
      } else if (String(actual ?? "") !== expected) {
        return false;
      }
    }
  }
  return matched === rest.length;
}

function matchesDescendantSelector(el, selector) {
  const parts = selector.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return false;
  if (!matchesCompound(el, parts[parts.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchesCompound(cur, parts[i])) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

function createHzieeSandbox({
  url = "http://example.edu/selection/student/course-selection/public",
  term = "2026-2027-2",
  tabs = ["校公选课", "英语选修课", "创新创业教育实践课程"],
  activeTab = "校公选课",
  pagesByTab = null,
  menus = [],
  captchaSrc = SAMPLE_IMG_1,
  captchaValue = "",
  fetchImpl = null,
  localStorage = null,
} = {}) {
  const head = new MiniElement("head");
  const body = new MiniElement("body");
  const root = new MiniElement("html").append(head, body);

  const locationObj = new URL(url);
  const windowListeners = new Map();
  const logs = [];
  const alerts = [];

  const dispatchWindowEvent = (type, event) => {
    const ev = event && typeof event === "object" ? event : {};
    ev.type = type;
    for (const fn of [...(windowListeners.get(type) || [])]) {
      fn(ev);
    }
    return ev;
  };

  // Navigation menu links
  const nav = new MiniElement("nav", { class: "course-nav" });
  const menuElements = new Map();
  for (const m of menus) {
    const a = new MiniElement("a", { href: m.href }, m.label);
    a._onWindowClick = (ev) => dispatchWindowEvent("click", ev);
    a.onclick = (ev) => {
      if (typeof m.onClick === "function") m.onClick(ev);
    };
    nav.appendChild(a);
    menuElements.set(m.label, a);
  }
  body.appendChild(nav);

  // Public tabs
  const tabsWrap = new MiniElement("div", { class: "el-tabs" });
  const tabEls = new Map();
  let tabNames = tabs.slice();
  let currentTab = activeTab;
  let currentPage = 1;
  let tableLoading = false;

  const loadingMask = new MiniElement("div", { class: "el-loading-mask" });
  loadingMask.style.display = "none";
  body.appendChild(loadingMask);

  const actionBar = new MiniElement("div", { class: "course-action-bar" }, `当前学期：${term} `);
  const captchaInput = new MiniElement("input", {
    placeholder: "验证码",
    value: captchaValue,
  });
  const captchaImg = new MiniElement("img", {
    class: "captcha-image",
    src: captchaSrc,
  });
  const selectBtn = new MiniElement("button", { class: "select-course-button" }, "选定课程");
  selectBtn._onWindowClick = (ev) => dispatchWindowEvent("click", ev);
  actionBar.append(captchaInput, captchaImg, selectBtn);
  body.appendChild(actionBar);

  // Table
  const headerTable = new MiniElement("table", { class: "el-table__header" });
  const headerRow = new MiniElement("tr");
  for (const col of ["选择", "选课课号", "课程名称", "授课教师", "上课时间", "余量", "选课状态"]) {
    headerRow.appendChild(new MiniElement("th", {}, col));
  }
  headerTable.appendChild(headerRow);
  const bodyTable = new MiniElement("table", { class: "el-table__body" });

  // Pagination
  const pagination = new MiniElement("div", { class: "el-pagination" });
  const prevBtn = new MiniElement("button", { class: "btn-prev" }, "上一页");
  const pager = new MiniElement("ul", { class: "el-pager" });
  const activePageEl = new MiniElement("li", { class: "is-active" }, "1");
  pager.appendChild(activePageEl);
  const nextBtn = new MiniElement("button", { class: "btn-next" }, "下一页");
  pagination.append(prevBtn, pager, nextBtn);

  body.append(tabsWrap, headerTable, bodyTable, pagination);

  const dataStore = pagesByTab || {
    [activeTab]: [
      [
        {
          id: "(2026-2027-2)-A0000001-00001-1",
          name: "示例公选课A",
          teacher: "张老师",
          time: "周一第1-2节",
          remaining: 5,
          status: "未选",
          disabled: false,
        },
      ],
    ],
  };

  function getPages() {
    return dataStore[currentTab] || dataStore._default || [];
  }

  function renderTable() {
    const pages = getPages();
    const pageRows = pages[currentPage - 1] || [];
    bodyTable.children = [];
    for (const r of pageRows) {
      const tr = new MiniElement("tr");
      const radio = new MiniElement("input", {
        type: "radio",
        value: r.id,
        disabled: Boolean(r.disabled),
        checked: Boolean(r.checked),
      });
      radio.onclick = () => {
        for (const item of pageRows) item.checked = item.id === r.id;
      };
      tr.append(
        new MiniElement("td").append(radio),
        new MiniElement("td", {}, r.id),
        new MiniElement("td", {}, r.name),
        new MiniElement("td", {}, r.teacher || "王老师"),
        new MiniElement("td", {}, r.time || "周三第3-4节"),
        new MiniElement("td", {}, String(r.remaining)),
        new MiniElement("td", {}, r.status),
      );
      bodyTable.appendChild(tr);
    }
    activePageEl.textContent = String(currentPage);
    prevBtn.disabled = currentPage <= 1;
    nextBtn.disabled = currentPage >= pages.length;
  }

  function renderTabs() {
    tabsWrap.children = [];
    tabEls.clear();
    for (const name of tabNames) {
      const tab = new MiniElement(
        "div",
        {
          role: "tab",
          class: name === currentTab ? "el-tabs__item is-active" : "el-tabs__item",
          "aria-selected": name === currentTab ? "true" : "false",
        },
        name,
      );
      tab.onclick = () => {
        currentTab = name;
        currentPage = 1;
        renderTabs();
        renderTable();
      };
      tabsWrap.appendChild(tab);
      tabEls.set(name, tab);
    }
  }

  prevBtn.onclick = () => {
    if (currentPage > 1) {
      currentPage -= 1;
      renderTable();
    }
  };
  nextBtn.onclick = () => {
    if (currentPage < getPages().length) {
      currentPage += 1;
      renderTable();
    }
  };

  renderTabs();
  renderTable();

  const documentObj = {
    readyState: "complete",
    head,
    body,
    documentElement: root,
    createElement: (tag) => new MiniElement(tag),
    getElementById: (id) => root.querySelector(`#${id}`),
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const windowObj = {
    document: documentObj,
    location: locationObj,
    alert: (msg) => alerts.push(String(msg)),
    addEventListener: (type, fn) => {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      windowListeners.get(type)?.delete(fn);
    },
    getComputedStyle: (el) => ({
      display: el.style?.display ?? "block",
      visibility: el.style?.visibility ?? "visible",
    }),
  };

  const ctx = {
    window: windowObj,
    globalThis: windowObj,
    document: documentObj,
    location: locationObj,
    getComputedStyle: windowObj.getComputedStyle,
    URL,
    AbortController,
    Event: class MockEvent {
      constructor(type, opts = {}) {
        this.type = type;
        this.bubbles = Boolean(opts.bubbles);
      }
    },
    console: {
      log: (...args) => logs.push(args.join(" ")),
      warn: (...args) => logs.push(args.join(" ")),
      error: (...args) => logs.push(args.join(" ")),
    },
    alert: windowObj.alert,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: fetchImpl || (() => Promise.reject(new Error("unexpected fetch"))),
    ...(localStorage ? { localStorage } : {}),
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    RegExp,
    JSON,
    Set,
    Map,
    Promise,
    Error,
  };

  vm.runInNewContext(source, ctx);
  windowObj.grab.hziee.setTimings({
    tickMs: 5,
    tableMaxTicks: 40,
    menuMaxTicks: 20,
    captchaMaxTicks: 20,
    targetTimeoutMs: 60,
    resultTimeoutMs: 120,
    captchaTimeoutMs: 500,
    captchaRetryDelaysMs: [5, 5],
  });

  function setLoading(flag) {
    tableLoading = flag;
    loadingMask.style.display = flag ? "block" : "none";
  }

  function pushMessage(text, className = "el-message el-message--error") {
    const msg = new MiniElement("div", { class: className, role: "alert" });
    msg.appendChild(new MiniElement("p", { class: "el-message__content" }, text));
    body.appendChild(msg);
    return msg;
  }

  function setUrl(newUrl) {
    const parsed = new URL(newUrl);
    locationObj.href = parsed.href;
  }

  return {
    window: windowObj,
    document: documentObj,
    grab: windowObj.grab,
    hziee: windowObj.grab.hziee,
    body,
    bodyTable,
    actionBar,
    captchaInput,
    captchaImg,
    selectBtn,
    menuElements,
    logs,
    alerts,
    dataStore,
    setLoading,
    pushMessage,
    setUrl,
    dispatchWindowEvent,
    renderTable,
    renderTabs,
    setCurrentPage(p) {
      currentPage = p;
      renderTable();
    },
    setCurrentTab(t) {
      currentTab = t;
      currentPage = 1;
      renderTabs();
      renderTable();
    },
    setTabs(newTabs, nextActive) {
      tabNames = newTabs.slice();
      currentTab = nextActive ?? tabNames[0] ?? "";
      currentPage = 1;
      renderTabs();
      renderTable();
    },
  };
}

test("自动检测 HZIEE 页面模式与显式模式切换", () => {
  const hzieeEnv = createHzieeSandbox();
  assert.equal(hzieeEnv.hziee.detectMode(), "hziee");
  assert.equal(hzieeEnv.hziee.getMode(), "hziee");

  assert.equal(hzieeEnv.hziee.setMode("zhengfang"), true);
  assert.equal(hzieeEnv.hziee.getMode(), "zhengfang");

  assert.equal(hzieeEnv.hziee.setMode("auto"), true);
  assert.equal(hzieeEnv.hziee.getMode(), "hziee");

  assert.equal(hzieeEnv.hziee.setMode("invalid"), false);
});

test("HZIEE 课号校验、单类别清单与多门课 items 排序及备选校验", () => {
  const { hziee } = createHzieeSandbox();
  const { checkList, readCourseConfig, readCourseItems } = hziee.helpers;

  assert.throws(() => checkList(["123456"]), /完整选课课号/);
  assert.throws(
    () =>
      checkList([
        "(2026-2027-2)-A0000001-00001-1",
        "(2025-2026-2)-A0000001-00001-2",
      ]),
    /不同学期/,
  );
  assert.throws(
    () =>
      checkList([
        "(2026-2027-2)-A0000001-00001-1",
        "(2026-2027-2)-A0000001-00001-1",
      ]),
    /课号重复/,
  );

  assert.throws(
    () => readCourseConfig({ category: "未知分类", courses: [] }),
    /category/,
  );
  assert.throws(
    () =>
      readCourseConfig({
        category: "校公选课",
        courses: [
          "(2026-2027-2)-A0000001-00001-1",
          "(2026-2027-2)-A0000001-00001-2",
          "(2026-2027-2)-A0000001-00001-3",
          "(2026-2027-2)-A0000001-00001-4",
        ],
      }),
    /最多填写三个志愿/,
  );

  const items = readCourseItems({
    items: [
      {
        name: "示例英语课",
        category: "英语选修课",
        id: "(2026-2027-2)-E0000001-00001-1",
      },
      {
        name: "示例体育A",
        category: "体育课选课",
        id: "(2026-2027-2)-P0000001-00001-1",
        alternatives: [
          { name: "示例体育B", id: "(2026-2027-2)-P0000002-00001-2" },
        ],
      },
      {
        name: "示例校公选",
        category: "校公选课",
        id: "(2026-2027-2)-R0000001-00001-1",
      },
    ],
  });

  assert.deepEqual(
    items.map((g) => g.category),
    ["体育课选课", "校公选课", "英语选修课"],
  );
  assert.equal(items[0].name, "示例体育A → 示例体育B");
  assert.equal(items[0].courses.length, 2);
});

test("DeepSeek 验证码解析、429/无效码自动重试、401 立即停止且零密钥泄露", async () => {
  const calls = [];
  const secretKey = "sk-test-never-leak-99999";
  let mode = "retry_then_ok";

  const env = createHzieeSandbox({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, auth: init.headers.Authorization, body });
      if (mode === "auth_401") {
        return { ok: false, status: 401, text: async () => '{"error":{"message":"bad key"}}' };
      }
      if (calls.length === 1) {
        return { ok: false, status: 429, text: async () => '{"error":{"message":"rate limit"}}' };
      }
      if (calls.length === 2) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ choices: [{ message: { content: "无法识别" } }] }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ choices: [{ message: { content: "```text\n7391\n```" } }] }),
      };
    },
  });

  const { parseCaptchaCode, recognizeCaptcha } = env.hziee.helpers;
  assert.equal(parseCaptchaCode("验证码是 4820。"), "4820");
  assert.equal(parseCaptchaCode([{ text: "ab" }, { text: "12" }]), "ab12");
  assert.equal(parseCaptchaCode("无法识别 123456"), "");

  env.hziee.setConfig({ apiKey: secretKey, model: "deepseek-flash" });
  const safeCfg = env.hziee.getConfig();
  assert.equal(safeCfg.hasApiKey, true);
  assert.equal("apiKey" in safeCfg, false);

  const code = await recognizeCaptcha(SAMPLE_IMG_1);
  assert.equal(code, "7391");
  assert.equal(calls.length, 3);
  assert.equal(calls[0].auth, `Bearer ${secretKey}`);
  assert.match(calls[1].body.messages[0].content[0].text, /仔细逐位辨认/);

  calls.length = 0;
  mode = "auth_401";
  await assert.rejects(
    () => recognizeCaptcha(SAMPLE_IMG_1),
    (err) => err.reason === "auth" && err.retryable === false,
  );
  assert.equal(calls.length, 1);

  assert.equal(
    env.logs.some((line) => line.includes(secretKey) || line.includes("7391")),
    false,
  );
});

test("公选课标签切换 + 跨页跳过满员志愿 + 手填验证码优先并执行单次提交", async () => {
  const id1 = "(2026-2027-2)-R0000001-00001-1";
  const id2 = "(2026-2027-2)-R0000002-00001-1";
  let submitCount = 0;
  let solverCalled = false;

  const env = createHzieeSandbox({
    activeTab: "英语选修课",
    captchaValue: "2468",
    pagesByTab: {
      英语选修课: [
        [{ id: "(2026-2027-2)-E0000001-00001-1", name: "英语课", remaining: 10, status: "未选" }],
      ],
      校公选课: [
        [{ id: id1, name: "第一志愿（已满）", remaining: 0, status: "未选" }],
        [{ id: id2, name: "第二志愿（可选）", remaining: 3, status: "未选" }],
      ],
    },
  });

  env.selectBtn.onclick = () => {
    submitCount += 1;
  };

  const result = await env.hziee.run(
    { category: "校公选课", courses: [id1, id2] },
    {
      solveCaptcha: async () => {
        solverCalled = true;
        return "9999";
      },
    },
  );

  assert.equal(result.ok, true);
  assert.equal(result.submitted, true);
  assert.equal(submitCount, 1);
  assert.equal(solverCalled, false);
  assert.equal(env.hziee.getState().submitted, true);

  // 未重置待核实前拒绝二次提交
  const second = await env.hziee.run({ category: "校公选课", courses: [id1, id2] });
  assert.equal(submitCount, 1);
  assert.match(second.message, /请核实结果/);
});

test("提交前复核：表格短暂加载/暂缺可等待恢复，持续缺失或图片更新则停止提交", async () => {
  const id1 = "(2026-2027-2)-R0000001-00001-1";
  let submitCount = 0;

  const env = createHzieeSandbox({
    pagesByTab: {
      校公选课: [[{ id: id1, name: "复核测试课", remaining: 2, status: "未选" }]],
    },
  });
  env.selectBtn.onclick = () => {
    submitCount += 1;
  };

  // 识别完成后表格短暂 loading，20ms 后恢复
  const okResult = await env.hziee.run(
    { category: "校公选课", courses: [id1] },
    {
      solveCaptcha: async () => {
        env.setLoading(true);
        setTimeout(() => env.setLoading(false), 15);
        return "1357";
      },
    },
  );
  assert.equal(okResult.ok, true);
  assert.equal(submitCount, 1);

  // 重置并测试识别期间验证码图片变化
  env.hziee.resetSubmitted();
  env.captchaInput.value = "";
  const imgChanged = await env.hziee.run(
    { category: "校公选课", courses: [id1] },
    {
      solveCaptcha: async () => {
        env.captchaImg.setAttribute("src", SAMPLE_IMG_2);
        return "1357";
      },
    },
  );
  assert.equal(imgChanged.ok, false);
  assert.match(imgChanged.message, /验证码图片已更新/);
  assert.equal(submitCount, 1);
});

test("明确拒选自动顺延下一志愿，未知失败保留待核实锁", async () => {
  const id1 = "(2026-2027-2)-R0000001-00001-1";
  const id2 = "(2026-2027-2)-R0000002-00001-1";
  const submittedIds = [];

  const env = createHzieeSandbox({
    pagesByTab: {
      校公选课: [
        [
          { id: id1, name: "第一志愿", remaining: 1, status: "未选" },
          { id: id2, name: "第二志愿", remaining: 4, status: "未选" },
        ],
      ],
    },
  });

  env.selectBtn.onclick = () => {
    const checked = env.dataStore["校公选课"][0].find((r) => r.checked);
    submittedIds.push(checked?.id);
    if (submittedIds.length === 1) {
      env.pushMessage("选课失败：名额不足");
      env.captchaInput.value = "";
    }
  };

  const result = await env.hziee.run(
    { category: "校公选课", courses: [id1, id2] },
    { solveCaptcha: async () => "6688" },
  );

  assert.equal(result.ok, true);
  assert.deepEqual(submittedIds, [id1, id2]);
  assert.equal(env.hziee.getState().submitted, true);
});

test("独立多门课 items：站内菜单防重载切换 + 表格确认已选后继续下一门", async () => {
  const peId = "(2026-2027-2)-P0000001-00001-1";
  const pubId = "(2026-2027-2)-R0000001-00001-1";
  let preventDefaultCalled = false;
  const submitted = [];

  const env = createHzieeSandbox({
    url: "http://example.edu/selection/student/course-selection/pe",
    tabs: [],
    activeTab: "pe",
    menus: [
      {
        label: "公选课选课",
        href: "http://example.edu/selection/student/course-selection/public",
        onClick(ev) {
          preventDefaultCalled = Boolean(ev.defaultPrevented);
          env.setUrl("http://example.edu/selection/student/course-selection/public");
          env.dataStore["校公选课"] = [
            [{ id: pubId, name: "示例公选", remaining: 3, status: "未选" }],
          ];
          env.setTabs(["校公选课", "英语选修课"], "校公选课");
        },
      },
    ],
    pagesByTab: {
      pe: [[{ id: peId, name: "示例体育", remaining: 2, status: "未选" }]],
    },
  });

  env.selectBtn.onclick = () => {
    const pageRows =
      env.dataStore[env.window.location.pathname.endsWith("/pe") ? "pe" : "校公选课"][0];
    const checked = pageRows.find((r) => r.checked);
    submitted.push(checked?.id);
    if (checked) {
      checked.status = "已选";
      env.renderTable();
      env.captchaInput.value = "";
    }
  };

  const result = await env.hziee.run(
    {
      items: [
        { name: "示例公选", category: "校公选课", id: pubId },
        { name: "示例体育", category: "体育课选课", id: peId },
      ],
    },
    { solveCaptcha: async () => "4321" },
  );

  assert.equal(result.ok, true, result.message);
  assert.equal(preventDefaultCalled, true);
  assert.deepEqual(submitted, [peId, pubId]);
  assert.equal(env.hziee.getState().submitted, false);
});

test("人工接管保护：面板外操作立即中止，面板内操作不触发接管", async () => {
  const id1 = "(2026-2027-2)-R0000001-00001-1";
  const env = createHzieeSandbox({
    pagesByTab: {
      校公选课: [[{ id: id1, name: "接管测试课", remaining: 2, status: "未选" }]],
    },
  });

  let submitCount = 0;
  env.selectBtn.onclick = () => {
    submitCount += 1;
  };

  // 面板内点击不触发接管
  const panelEl = env.document.getElementById("courseGrabberUI");
  const insideResult = await env.hziee.run(
    { category: "校公选课", courses: [id1] },
    {
      solveCaptcha: async () => {
        env.dispatchWindowEvent("pointerdown", { target: panelEl });
        return "2222";
      },
    },
  );
  assert.equal(insideResult.ok, true);
  assert.equal(submitCount, 1);

  // 面板外点击立即中止
  env.hziee.resetSubmitted();
  env.captchaInput.value = "";
  const outsideResult = await env.hziee.run(
    { category: "校公选课", courses: [id1] },
    {
      solveCaptcha: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        env.dispatchWindowEvent("pointerdown", { target: env.body });
        await new Promise((resolve) => setTimeout(resolve, 20));
        return "3333";
      },
    },
  );
  assert.equal(outsideResult.ok, false);
  assert.match(outsideResult.message, /已停止自动操作/);
  assert.equal(submitCount, 1);
});

test("grab.start 与定时开抢支持导入的 HZIEE 清单", async () => {
  const id1 = "(2026-2027-2)-R0000001-00001-1";
  let submitCount = 0;
  const env = createHzieeSandbox({
    captchaValue: "5566",
    pagesByTab: {
      校公选课: [[{ id: id1, name: "集成测试课", remaining: 2, status: "未选" }]],
    },
  });
  env.selectBtn.onclick = () => {
    submitCount += 1;
  };

  assert.equal(
    env.hziee.setCourseConfig({ category: "校公选课", courses: [id1] }),
    true,
  );
  // TARGET_COURSES 为空时，HZIEE 模式仍允许设定定时开抢
  const future = new Date(Date.now() + 60_000).toISOString();
  assert.equal(env.grab.schedule(future), true);
  env.grab.cancelSchedule();

  const res = await env.grab.start();
  assert.equal(res.ok, true);
  assert.equal(submitCount, 1);
});

test("在 /selection/student/selected 页面自动识别 HZIEE 模式并可跨路由切换到选课页", async () => {
  const peId = "(2026-2027-2)-P0000001-00001-1";
  const submitted = [];

  const env = createHzieeSandbox({
    url: "http://124.160.107.92:1004/selection/student/selected",
    tabs: [],
    activeTab: "selected",
    menus: [
      {
        label: "体育课选课",
        href: "http://124.160.107.92:1004/selection/student/course-selection/pe",
        onClick() {
          env.setUrl("http://124.160.107.92:1004/selection/student/course-selection/pe");
          env.dataStore.pe = [
            [{ id: peId, name: "示例体育课", remaining: 3, status: "未选" }],
          ];
          env.setCurrentTab("pe");
        },
      },
    ],
    pagesByTab: { selected: [[]] },
  });

  assert.equal(env.hziee.detectMode(), "hziee");
  env.selectBtn.onclick = () => {
    const row = env.dataStore.pe[0].find((r) => r.checked);
    submitted.push(row?.id);
    if (row) {
      row.status = "已选";
      env.renderTable();
    }
  };

  const res = await env.hziee.run(
    {
      items: [{ name: "示例体育课", category: "体育课选课", id: peId }],
    },
    { solveCaptcha: async () => "8899" },
  );

  assert.equal(res.ok, true, res.message);
  assert.deepEqual(submitted, [peId]);
});

test("油猴环境：优先使用 GM_xmlhttpRequest 调用 DeepSeek 并镜像全局接口到 unsafeWindow", async () => {
  const gmCalls = [];
  const fakeUnsafeWindow = {};
  const documentObj = {
    readyState: "complete",
    head: new MiniElement("head"),
    body: new MiniElement("body"),
    createElement: (tag) => new MiniElement(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const windowObj = { document: documentObj, alert() {} };

  vm.runInNewContext(source, {
    window: windowObj,
    globalThis: windowObj,
    unsafeWindow: fakeUnsafeWindow,
    document: documentObj,
    location: new URL("http://124.160.107.92:1004/selection/student/selected"),
    GM_xmlhttpRequest(opts) {
      gmCalls.push(opts);
      if (gmCalls.length === 1) {
        opts.onload({ status: 429, responseText: '{"error":{"message":"busy"}}' });
      } else {
        opts.onload({
          status: 200,
          responseText: JSON.stringify({ choices: [{ message: { content: "1024" } }] }),
        });
      }
      return { abort() {} };
    },
    URL,
    AbortController,
    console: { log() {}, warn() {}, error() {} },
    alert() {},
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    RegExp,
    JSON,
    Set,
    Map,
    Promise,
    Error,
  });

  assert.equal(fakeUnsafeWindow.grab, windowObj.grab);
  assert.equal(fakeUnsafeWindow.showGrabberUI, windowObj.showGrabberUI);

  windowObj.grab.hziee.setTimings({ captchaRetryDelaysMs: [5, 5] });
  windowObj.grab.hziee.setConfig({ apiKey: "sk-gm-test-key" });
  const code = await windowObj.grab.hziee.helpers.recognizeCaptcha(SAMPLE_IMG_1);
  assert.equal(code, "1024");
  assert.equal(gmCalls.length, 2);
  assert.equal(gmCalls[0].headers.Authorization, "Bearer sk-gm-test-key");
});

test("courseGrabber.user.js 包含一键安装所需的油猴元数据与完整内联源码", () => {
  const userJs = readFileSync(new URL("../courseGrabber.user.js", import.meta.url), "utf8");
  assert.match(userJs, /==UserScript==/);
  assert.match(userJs, /@match\s+http:\/\/124\.160\.107\.92:1004\/selection\/\*/);
  assert.match(userJs, /@include\s+http:\/\/124\.160\.107\.92:1004\/selection\/\*/);
  assert.match(userJs, /@grant\s+GM_xmlhttpRequest/);
  assert.match(userJs, /@grant\s+unsafeWindow/);
  assert.match(userJs, /@connect\s+api\.deepseek\.com/);
  assert.doesNotMatch(userJs, /@require\b/);
  assert.equal(userJs.endsWith(source), true);
});

test("支持导入插件 courses.json（含第一/第二志愿）与 config.json，并渲染与持久化", async () => {
  const storageMap = new Map();
  const mockStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };

  const pluginCoursesJson = {
    items: [
      {
        name: "英语2-阅读",
        category: "英语选修课",
        id: "(2026-2027-2)-J9031032-41171-4",
      },
      {
        name: "体育-木球",
        category: "体育课选课",
        id: "(2026-2027-2)-G0900073-40528-2",
        alternatives: [
          {
            name: "体育-匹克球",
            id: "(2026-2027-2)-G0900218-20189102-3",
          },
        ],
      },
      {
        name: "创新创业教育实践（网易AI开发模块）",
        category: "创新创业教育实践课程",
        id: "(2026-2027-2)-P9002021-29011-1",
      },
      {
        name: "信息检索与利用",
        category: "校公选课",
        id: "(2026-2027-2)-R2122012-20191038-1",
      },
      {
        name: "教育戏剧",
        category: "校公选课",
        id: "(2026-2027-2)-R1920012-04180-1",
      },
    ],
  };

  const secretKey = "sk-plugin-import-never-store-999";
  const env = createHzieeSandbox({ localStorage: mockStorage });

  // 通过文件选择器同时导入 courses.json 与 config.json
  const fileEl = env.document.getElementById("cg-hziee-file");
  assert.ok(fileEl);
  fileEl.files = [
    {
      name: "courses.json",
      text: async () => JSON.stringify(pluginCoursesJson, null, 2),
    },
    {
      name: "config.json",
      text: async () => JSON.stringify({ apiKey: secretKey, model: "deepseek-chat" }),
    },
  ];
  await fileEl.onchange();

  const plan = env.hziee.getPlan();
  assert.equal(plan.kind, "items");
  assert.equal(plan.totalGroups, 5);
  assert.equal(plan.totalChoices, 6);
  assert.equal(plan.backupCount, 1);
  assert.deepEqual(
    plan.groups.map((g) => g.category),
    ["体育课选课", "校公选课", "校公选课", "创新创业教育实践课程", "英语选修课"],
  );
  assert.equal(plan.groups[0].choices[0].label, "第一志愿");
  assert.equal(plan.groups[0].choices[0].name, "体育-木球");
  assert.equal(plan.groups[0].choices[1].label, "第二志愿");
  assert.equal(plan.groups[0].choices[1].name, "体育-匹克球");

  // UI 队列与 HZIEE 预览区均展示第一/第二志愿
  const courseListEl = env.document.getElementById("cg-course-list");
  const planListEl = env.document.getElementById("cg-hziee-plan-list");
  const badgeEl = env.document.getElementById("cg-course-count-badge");
  assert.equal(badgeEl.textContent, "5 门 · JSON");
  assert.match(courseListEl.innerHTML, /第一志愿/);
  assert.match(courseListEl.innerHTML, /第二志愿/);
  assert.match(courseListEl.innerHTML, /体育-木球/);
  assert.match(courseListEl.innerHTML, /体育-匹克球/);
  assert.match(planListEl.innerHTML, /第二志愿/);

  // config.json 已生效且密钥不写入 localStorage 与日志
  assert.equal(env.hziee.getConfig().hasApiKey, true);
  assert.equal(env.hziee.getConfig().model, "deepseek-chat");
  assert.equal(env.logs.join("\n").includes(secretKey), false);
  for (const val of storageMap.values()) {
    assert.equal(val.includes(secretKey), false);
  }

  // 刷新页面后自动从 localStorage 恢复课程清单（但不恢复 apiKey）
  const envReloaded = createHzieeSandbox({ localStorage: mockStorage });
  assert.equal(envReloaded.hziee.getPlan().totalGroups, 5);
  assert.equal(envReloaded.hziee.getPlan().backupCount, 1);
  assert.equal(envReloaded.hziee.getConfig().hasApiKey, false);

  // 清空后同时移除持久化缓存
  envReloaded.hziee.setCourseConfig(null);
  assert.equal(envReloaded.hziee.getPlan(), null);
  assert.equal(storageMap.size, 0);
});

test("插件 items 模式支持第一志愿满员跳过与拒选顺延至第二志愿，并支持单门执行范围", async () => {
  const pe1 = "(2026-2027-2)-G0900073-40528-2";
  const pe2 = "(2026-2027-2)-G0900218-20189102-3";
  const pub1 = "(2026-2027-2)-R2122012-20191038-1";
  const submitted = [];

  // 场景 A：第一志愿满员（余量 0）→ 自动跳过并直接选第二志愿，且通过 setRunScope(0) 仅执行第 1 门
  const envA = createHzieeSandbox({
    url: "http://124.160.107.92:1004/selection/student/course-selection/pe",
    tabs: [],
    activeTab: "pe",
    pagesByTab: {
      pe: [
        [
          { id: pe1, name: "体育-木球", remaining: 0, status: "未选" },
          { id: pe2, name: "体育-匹克球", remaining: 2, status: "未选" },
        ],
      ],
    },
  });
  envA.selectBtn.onclick = () => {
    const row = envA.dataStore.pe[0].find((r) => r.checked);
    submitted.push(row?.id);
    if (row) {
      row.status = "已选";
      envA.renderTable();
      envA.captchaInput.value = "";
    }
  };

  envA.hziee.importPluginJson({
    items: [
      {
        name: "体育-木球",
        category: "体育课选课",
        id: pe1,
        alternatives: [{ name: "体育-匹克球", id: pe2 }],
      },
      { name: "信息检索与利用", category: "校公选课", id: pub1 },
    ],
  });
  envA.hziee.setRunScope(0);

  const resA = await envA.hziee.run(null, { solveCaptcha: async () => "2468" });
  assert.equal(resA.ok, true, resA.message);
  assert.deepEqual(submitted, [pe2]);
  assert.equal(envA.hziee.getChoiceStatuses()[pe1].status, "已满");
  assert.equal(envA.hziee.getChoiceStatuses()[pe2].status, "已选");

  // 场景 B：第一志愿提交后收到明确拒选（名额不足）→ 自动顺延至第二志愿并选上
  const submittedB = [];
  const envB = createHzieeSandbox({
    url: "http://124.160.107.92:1004/selection/student/course-selection/pe",
    tabs: [],
    activeTab: "pe",
    pagesByTab: {
      pe: [
        [
          { id: pe1, name: "体育-木球", remaining: 1, status: "未选" },
          { id: pe2, name: "体育-匹克球", remaining: 3, status: "未选" },
        ],
      ],
    },
  });
  envB.selectBtn.onclick = () => {
    const row = envB.dataStore.pe[0].find((r) => r.checked);
    submittedB.push(row?.id);
    if (row?.id === pe1) {
      envB.pushMessage("选课失败：名额不足");
      envB.captchaInput.value = "";
    } else if (row?.id === pe2) {
      row.status = "已选";
      envB.renderTable();
      envB.captchaInput.value = "";
    }
  };

  const resB = await envB.hziee.run(
    {
      items: [
        {
          name: "体育-木球",
          category: "体育课选课",
          id: pe1,
          alternatives: [{ name: "体育-匹克球", id: pe2 }],
        },
      ],
    },
    { solveCaptcha: async () => "1357" },
  );
  assert.equal(resB.ok, true, resB.message);
  assert.deepEqual(submittedB, [pe1, pe2]);
  assert.equal(envB.hziee.getChoiceStatuses()[pe1].status, "已拒选");
  assert.equal(envB.hziee.getChoiceStatuses()[pe2].status, "已选");
});
