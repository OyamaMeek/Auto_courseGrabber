// ==UserScript==
// @name         Auto_courseGrabber (正方 + HZIEE 选课助手)
// @namespace    https://github.com/OyamaMeek/Auto_courseGrabber
// @version      2.4.3
// @description  支持正方教务与 HZIEE 选课系统（跨页查找、志愿顺延、DeepSeek 验证码自动识别、定时开抢与人工接管保护）
// @author       OyamaMeek
// @match        http://124.160.107.92:1004/selection/*
// @include      http://124.160.107.92:1004/selection/*
// @match        *://*/selection/student/*
// @match        *://*/xsxk/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      api.deepseek.com
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/OyamaMeek/Auto_courseGrabber/master/courseGrabber.user.js
// @updateURL    https://raw.githubusercontent.com/OyamaMeek/Auto_courseGrabber/master/courseGrabber.user.js
// ==/UserScript==

// 仓库地址（已归档，欢迎 Fork 二次开发）: https://github.com/ceilf6/Auto_courseGrabber

// 使用方法:
// 1. 登录教务系统并进入选课页面
// 2. 配置目标课程列表 TARGET_COURSES（现在已经支持UI界面，所以在UI界面上配置也没事）
// 3. 按F12打开控制台，粘贴此脚本并执行
// 4. 输入 grab.start() 开始抢课

// 注意!!! 目标课程得在页面中出现（可以在不是选课时间到目标课程展示的页面并打开定时开抢功能、教学班卡片信息本脚本已经自动实现展开所以不重要），DOM树一定得展开否则无法找到 !!!

(function () {
  // ========= 防止重复粘贴/重复执行 =========
  const __CG_GLOBAL__ = typeof window !== "undefined" ? window : globalThis;
  const __CG_LOADED_KEY__ = "__AUTO_COURSE_GRABBER_LOADED__";
  const __CG_INSTANCE_KEY__ = "__AUTO_COURSE_GRABBER_INSTANCE_ID__";
  const __CG_REFRESH_LOCK_KEY__ = "__AUTO_COURSE_GRABBER_LAST_REFRESH_AT__";

  if (__CG_GLOBAL__[__CG_LOADED_KEY__]) {
    try {
      // 尝试停止旧实例（如果旧实例仍挂在 window.grab 上）
      if (__CG_GLOBAL__.grab && typeof __CG_GLOBAL__.grab.stop === "function") {
        __CG_GLOBAL__.grab.stop();
      }
    } catch (e) {
      // 忽略停止失败
    }
    console.warn(
      "[抢课脚本] 检测到脚本已加载过一次：已尝试停止旧实例，并将覆盖为新实例。",
    );
  }

  __CG_GLOBAL__[__CG_LOADED_KEY__] = true;
  __CG_GLOBAL__[__CG_INSTANCE_KEY__] =
    `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  ("use strict");

  // ========== 防御性地保存原生方法引用 ==========
  // 在脚本执行前保存原生的 Array.prototype.filter，防止被页面污染
  // 假如使用猴子补丁，可能会导致原先系统中的功能出错，还是选择耦合度低、入侵性小的方案
  const nativeArrayFilter = Array.prototype.filter;
  const nativeArrayMap = Array.prototype.map;

  /**
   * 安全的数组 filter 函数
   * 使用保存的原生 filter 方法，避免被页面污染
   * @param {Array} array - 要过滤的数组
   * @param {Function} callback - 过滤回调函数
   * @returns {Array} - 过滤后的数组
   */
  function safeFilter(array, callback) {
    if (!array || !Array.isArray(array)) {
      return [];
    }
    try {
      return nativeArrayFilter.call(array, callback);
    } catch (e) {
      // 如果原生方法也失败，回退到手动循环
      const result = [];
      for (let i = 0; i < array.length; i++) {
        try {
          if (callback(array[i], i, array)) {
            result.push(array[i]);
          }
        } catch (err) {
          // 忽略回调执行失败的项
        }
      }
      return result;
    }
  }

  /**
   * 安全的数组 map 函数
   * 使用保存的原生 map 方法，避免被页面污染
   * @param {Array} array - 要映射的数组
   * @param {Function} callback - 映射回调函数
   * @returns {Array} - 映射后的数组
   */
  function safeMap(array, callback) {
    if (!array || !Array.isArray(array)) {
      return [];
    }
    try {
      return nativeArrayMap.call(array, callback);
    } catch (e) {
      // 如果原生方法也失败，回退到手动循环
      const result = [];
      for (let i = 0; i < array.length; i++) {
        try {
          result.push(callback(array[i], i, array));
        } catch (err) {
          result.push(undefined);
        }
      }
      return result;
    }
  }

  // ========== 配置参数 ==========
  // 支持多门课程同时抢课，格式: [{code: '课程号或课程名称', priority: 优先级, timeFilter: 时间过滤, teacherFilter: 教师过滤}]
  // code 字段支持两种输入方式：
  //   1. 课程号（纯数字）：如 '23286514'
  //   2. 课程名称（包含中文）：如 '机器学习'、'计算机控制'
  const TARGET_COURSES = [
    // 示例配置:
    // { code: '23286514', priority: 1 },  // 使用课程号，高优先级，无过滤
    // { code: '机器学习', priority: 1 },  // 使用课程名称，高优先级，无过滤
    // { code: 'CS102', priority: 2, timeFilter: ['星期一', '星期三'] },  // 只选星期一或星期三的课
    // { code: 'CS103', priority: 3, teacherFilter: ['张三', '李四'] }   // 只选张三或李四的课
    // { code: 'CS104', priority: 4, timeFilter: ['第1-2节'], teacherFilter: ['王五'] }  // 同时过滤时间和教师
  ];

  const CHECK_INTERVAL = 1000; // 检查间隔(毫秒)
  const MAX_ATTEMPTS = 3000; // 最大尝试次数
  const MAX_FAILED_ATTEMPTS = 10; // 最大连续失败次数
  const RETRY_DELAY = 3000; // 重试延迟(毫秒)
  const CONCURRENT_ENABLED = true; // 是否启用并发抢课
  const CLICK2EXPEND_ENABLED = true; // 用户设置: 是否在 jQuery 后自动展开目标课程信息，用于时间筛选和教师筛选

  let click2expend_enabled = true; // 用于脚本自动关闭

  // ========== 过滤器配置 ==========
  // 全局时间过滤器（可选）- 留空表示不过滤，支持多个关键词，满足任意一个即可
  // 示例: ['星期一', '星期三', '第1-2节', '第11-12节']
  const GLOBAL_TIME_FILTER = [];

  // 全局教师过滤器（可选）- 留空表示不过滤，支持多个关键词，满足任意一个即可
  // 示例: ['张三', '张三', '讲师']
  const GLOBAL_TEACHER_FILTER = [];

  // ========== 全局状态管理 ==========
  let attemptCount = 0;
  let isRunning = false;
  let intervalId = null;
  let refreshInProgress = false; // 避免刷新分支在 attemptCount 未变化时被重复触发
  let refreshTimeoutId = null; // 刷新后延迟抢课的 timeout

  // 多课程状态管理
  let courseStates = new Map(); // 每门课程的状态: {courseCode: {attempts, failed, tried, conflicted, selecting, success}}
  let selectedCourses = new Set(); // 已成功选上的课程
  let activeCourses = new Set(); // 当前活跃的课程列表

  // 全局选课队列
  let selectingQueue = []; // 正在处理的选课任务队列
  let isProcessingQueue = false; // 是否正在处理队列

  // 定时开抢相关
  let scheduledTime = null; // 计划开抢时间
  let schedulerIntervalId = null; // 定时器ID
  let isScheduled = false; // 是否已设置定时
  let uiLogHook = null; // UI 日志与状态桥接回调（仅面板初始化后注入）

  // ========== 工具函数 ==========

  /**
   * 安全的字符串分割与过滤函数
   * 使用安全的 filter 函数避免被页面污染
   * @param {string} input - 原始输入字符串
   * @param {RegExp} [separatorRegex=/[，,;；]+/] - 分隔符正则
   * @returns {string[]} - 过滤后的非空字符串数组
   */
  function safeParseFilterInput(input, separatorRegex = /[，,;；]+/) {
    if (!input || typeof input !== "string") {
      return [];
    }

    const raw = input.trim();
    if (!raw) {
      return [];
    }

    // 分割字符串
    const splitResult = raw.split(separatorRegex);

    // Trim 每个元素并过滤空字符串
    const trimmed = safeMap(splitResult, (item) => {
      try {
        return String(item).trim();
      } catch (e) {
        return String(item);
      }
    });

    // 过滤空字符串
    return safeFilter(trimmed, (v) => {
      try {
        const str = String(v);
        return str && str.length > 0;
      } catch (e) {
        return false;
      }
    });
  }

  /**
   * 判断输入是否为课程号
   * 正方课程号可能是纯数字，也可能是 2328A009 / CS102 这类字母数字混合格式。
   * @param {string} input - 用户输入
   * @returns {boolean} - 是否为课程号
   */
  function isCourseCode(input) {
    const value = String(input).trim();
    return /^[A-Za-z0-9_-]+$/.test(value) && /\d/.test(value);
  }

  /**
   * 从教学班名称中提取课程名称
   * 教学班名称格式：课程名称-0001
   * @param {string} jxbmc - 教学班名称
   * @returns {string} - 课程名称
   */
  function extractCourseNameFromJxbmc(jxbmc) {
    if (!jxbmc) return "";
    // 移除末尾的 -数字 部分
    const match = jxbmc.match(/^(.+)-\d+$/);
    return match ? match[1].trim() : jxbmc.trim();
  }

  function isCourseHeadMatching(head, courseCodeOrName) {
    const input = String(courseCodeOrName).trim();
    const isCode = isCourseCode(input);

    if (isCode) {
      const codeInput = head.querySelector('input[name="kch_id"]');
      if (codeInput && String(codeInput.value).trim() === input) {
        return true;
      }

      const kcmcText = head.querySelector("span.kcmc")?.textContent || "";
      return kcmcText.includes(input);
    }

    const kcmcSpan = head.querySelector("span.kcmc");
    const courseName =
      kcmcSpan?.querySelector("a")?.textContent?.trim() ||
      kcmcSpan?.textContent?.trim() ||
      "";

    return courseName.toLowerCase().includes(input.toLowerCase());
  }

  function findMatchingCourseHeads(courseCodeOrName) {
    const matchedHeads = [];
    const heads = document.querySelectorAll(".panel-heading.kc_head");

    for (let head of heads) {
      if (isCourseHeadMatching(head, courseCodeOrName)) {
        matchedHeads.push(head);
      }
    }

    return matchedHeads;
  }

  function getCourseSectionFromHead(head) {
    return (
      head.closest(".panel") ||
      head.closest(".panel-info") ||
      head.closest(".panel-default") ||
      head.parentElement
    );
  }

  function getTeachingRowsInCourseSection(head) {
    const rows = [];
    const seen = new Set();
    const addRows = (rowList) => {
      for (let row of rowList) {
        if (!seen.has(row)) {
          seen.add(row);
          rows.push(row);
        }
      }
    };

    const section = getCourseSectionFromHead(head);
    if (section) {
      addRows(section.querySelectorAll("table tbody tr, table tr.body_tr"));
    }

    let sibling = head.nextElementSibling;
    while (sibling && !sibling.matches(".panel-heading.kc_head")) {
      addRows(sibling.querySelectorAll("table tbody tr, table tr.body_tr"));
      sibling = sibling.nextElementSibling;
    }

    return rows;
  }

  /**
   * 展开课程详情（支持课程号和课程名称）
   * @param {string} courseCodeOrName - 课程号或课程名称
   * @returns {boolean} - 是否成功展开
   */
  function expandCourseByCode(courseCodeOrName) {
    const heads = findMatchingCourseHeads(courseCodeOrName);
    for (let head of heads) {
      /*
                                <div class="panel-heading kc_head" onclick="loadJxbxxZzxk(this)"
                                    style="background-color:#C1FFC1;">
                                    <h3 class="panel-title"><span class="kcmc" id="kcmc_23005523">(23005523)<a
                                                href="javascript:void(0);"
                                                onclick="showCourseInfo('23005523')">质量管理</a><i class="l-kc-xf"
                                                style="display: inline;"> - <i id="xf_23005523">5.0</i>
                                                学分</i></span><span>教学班个数：<font class="jxbgsxx">4</font></span><span
                                            id="zt_txt_23005523">状态：<b>已选</b></span></h3><input type="hidden"
                                        name="kch_id" value="23005523"><input type="hidden" name="kcxzzt"
                                        id="kcxzzt_23005523" value="1"><input type="hidden" name="cxbj"
                                        id="cxbj_23005523" value="0"><input type="hidden" name="fxbj" id="fxbj_23005523"
                                        value="0"><input type="hidden" name="xxkbj" id="xxkbj_23005523" value="0"><input
                                        type="hidden" name="czzt" value="0"><a href="javascript:void(0);"
                                        class="expand_close expand1">展开关闭</a>
                                </div>
            */
      // 直接触发 click（等价于用户点击）
      head.click();
      return true;
    }
    return false;
  }

  function forceExpandTargetCourses() {
    const targets = new Set([
      ...activeCourses,
      ...TARGET_COURSES.map((c) => (typeof c === "string" ? c : c.code)),
    ]);

    targets.forEach((code) => {
      expandCourseByCode(code);
    });
  }

  function forceExpandTargetCoursesAggressive() {
    let count = 0;
    const timer = setInterval(() => {
      forceExpandTargetCourses();
      if (++count >= 3) clearInterval(timer);
    }, 300);
  }

  // 彩色日志函数
  function log(message, type = "info", courseCode = null) {
    const timestamp = new Date().toLocaleTimeString();
    const courseTag = courseCode ? `[${courseCode}]` : "";
    const prefix = `[抢课脚本 ${timestamp}]${courseTag}`;

    switch (type) {
      case "success":
        console.log(
          `%c${prefix} ✅ ${message}`,
          "color: #00ff00; font-weight: bold;",
        );
        break;
      case "error":
        console.log(
          `%c${prefix} ❌ ${message}`,
          "color: #ff0000; font-weight: bold;",
        );
        break;
      case "warning":
        console.log(
          `%c${prefix} ⚠️ ${message}`,
          "color: #ffa500; font-weight: bold;",
        );
        break;
      case "info":
        console.log(`%c${prefix} ℹ️ ${message}`, "color: #0099ff;");
        break;
    }

    if (typeof uiLogHook === "function") {
      try {
        uiLogHook(type, message, courseCode);
      } catch (e) {
        // 忽略 UI 日志渲染异常，确保绝不干扰抢课主循环
      }
    }
  }

  // 初始化课程状态
  function initCourseState(courseCode) {
    if (!courseStates.has(courseCode)) {
      courseStates.set(courseCode, {
        attempts: 0,
        failed: 0,
        tried: new Set(),
        conflicted: new Set(),
        selecting: false,
        success: false,
        lastAttempt: 0,
      });
    }
    return courseStates.get(courseCode);
  }

  // 获取课程状态
  function getCourseState(courseCode) {
    return courseStates.get(courseCode) || initCourseState(courseCode);
  }

  // 检查是否所有课程都已完成（成功或失败）
  function allCoursesCompleted() {
    for (let courseCode of activeCourses) {
      const state = getCourseState(courseCode);
      if (!state.success && state.failed < MAX_FAILED_ATTEMPTS) {
        return false;
      }
    }
    return true;
  }

  // 时间模糊匹配函数
  function matchesTimeFilter(timeInfo, timeFilter) {
    // 如果没有配置过滤器，返回true（不过滤）
    if (!timeFilter || timeFilter.length === 0) {
      return true;
    }

    // 如果时间信息为空，返回false
    if (!timeInfo || timeInfo === "未知时间") {
      return false;
    }

    // 检查是否匹配任意一个时间关键词
    for (let keyword of timeFilter) {
      if (timeInfo.includes(keyword)) {
        return true;
      }
    }

    return false;
  }

  // 教师模糊匹配函数
  function matchesTeacherFilter(teacher, teacherFilter) {
    // 如果没有配置过滤器，返回true（不过滤）
    if (!teacherFilter || teacherFilter.length === 0) {
      return true;
    }

    // 如果教师信息为空，返回false
    if (!teacher || teacher === "未知教师") {
      return false;
    }

    // 检查是否匹配任意一个教师关键词
    for (let keyword of teacherFilter) {
      if (teacher.includes(keyword)) {
        return true;
      }
    }

    return false;
  }

  // 检查教学班是否匹配过滤条件
  function matchesFilters(teachingClass, courseCode) {
    // 获取该课程的配置
    const courseConfig = TARGET_COURSES.find((c) => c.code === courseCode);

    // 获取时间和教师过滤器（优先使用课程特定配置，否则使用全局配置）
    const timeFilter =
      (courseConfig && courseConfig.timeFilter) || GLOBAL_TIME_FILTER;
    const teacherFilter =
      (courseConfig && courseConfig.teacherFilter) || GLOBAL_TEACHER_FILTER;

    // 检查时间过滤
    const timeMatch = matchesTimeFilter(
      teachingClass.info.timeInfo,
      timeFilter,
    );
    if (!timeMatch) {
      return { match: false, reason: "时间不匹配过滤条件" };
    }

    // 检查教师过滤
    const teacherMatch = matchesTeacherFilter(
      teachingClass.info.teacher,
      teacherFilter,
    );
    if (!teacherMatch) {
      return { match: false, reason: "教师不匹配过滤条件" };
    }

    return { match: true, reason: "通过过滤" };
  }

  /**
   * 检查教学班行是否匹配目标课程（支持课程号和课程名称）
   * @param {HTMLElement} row - 教学班行元素
   * @param {string} targetCourseCodeOrName - 课程号或课程名称
   * @returns {boolean} - 是否匹配
   */
  function isRowMatchingCourse(row, targetCourseCodeOrName) {
    const input = String(targetCourseCodeOrName).trim();
    const isCode = isCourseCode(input);

    if (isCode) {
      // 按课程号匹配：检查 td.kch_id
      const kchIdCell = row.querySelector("td.kch_id");
      if (kchIdCell && kchIdCell.textContent.trim() === input) {
        return true;
      }
    } else {
      // 按课程名称匹配：检查 td.jxbmc 中的教学班名称
      const jxbmcCell = row.querySelector("td.jxbmc");
      if (jxbmcCell) {
        const jxbmcText = jxbmcCell.textContent.trim();
        const courseName = extractCourseNameFromJxbmc(jxbmcText);
        // 精确匹配或包含匹配
        if (
          courseName === input ||
          courseName.includes(input) ||
          input.includes(courseName)
        ) {
          return true;
        }
      }
    }

    return false;
  }

  // 查找目标课程的所有教学班（支持课程号和课程名称）
  function findAllTeachingClasses(targetCourseCodeOrName) {
    const teachingClasses = [];
    const input = String(targetCourseCodeOrName).trim();
    const seenRows = new Set();

    const pushTeachingClass = (row) => {
      if (!row || seenRows.has(row)) {
        return;
      }

      seenRows.add(row);
      const selectButton = row.querySelector('button, a, input[type="button"]');
      if (!selectButton) {
        return;
      }

      const classInfo = extractTeachingClassInfo(row);
      if (classInfo && classInfo.id) {
        teachingClasses.push({
          row: row,
          info: classInfo,
          button: selectButton,
          courseCode: targetCourseCodeOrName,
        });
      }
    };

    // 方法1：直接遍历所有教学班行，按课程号或课程名称匹配
    const allRows = document.querySelectorAll("table tbody tr.body_tr");

    for (let row of allRows) {
      if (isRowMatchingCourse(row, input)) {
        pushTeachingClass(row);
      }
    }

    // 方法2：新版页面的教学班行可能不再包含课程号，改从匹配的课程头所在区域收集行
    if (teachingClasses.length === 0) {
      const heads = findMatchingCourseHeads(input);
      for (let head of heads) {
        const scopedRows = getTeachingRowsInCourseSection(head);
        for (let row of scopedRows) {
          pushTeachingClass(row);
        }
      }
    }

    // 方法3：如果方法1/2都没找到，再尝试通过课程区域查找
    if (teachingClasses.length === 0) {
      const isCode = isCourseCode(input);
      // 查找包含目标课程的所有元素
      const allElements = document.querySelectorAll("*");
      let courseSection = null;

      // 首先找到课程主行
      for (let element of allElements) {
        const text = element.textContent || "";
        if (isCode) {
          // 课程号匹配
          if (text.includes(`(${input})`) || text.includes(input)) {
            courseSection = element.closest("div, section, table");
            break;
          }
        } else {
          // 课程名称匹配
          if (text.includes(input)) {
            courseSection = element.closest("div, section, table");
            break;
          }
        }
      }

      if (!courseSection) {
        // 如果没找到课程区域，尝试表格行方式
        const courseRows = document.querySelectorAll("table tbody tr");
        for (let row of courseRows) {
          if (isRowMatchingCourse(row, input)) {
            // 找到匹配的行，查找同一表格中的所有教学班
            const table = row.closest("table");
            if (table) {
              const tableRows = table.querySelectorAll("tbody tr");
              for (let classRow of tableRows) {
                if (isRowMatchingCourse(classRow, input)) {
                  pushTeachingClass(classRow);
                }
              }
            }
            break;
          }
        }
      } else {
        // 在课程区域内查找所有教学班行
        const classRows = courseSection.querySelectorAll("tr");
        for (let row of classRows) {
          pushTeachingClass(row);
        }
      }
    }

    log(
      `找到 ${teachingClasses.length} 个教学班`,
      "info",
      targetCourseCodeOrName,
    );
    return teachingClasses;
  }

  // 查找所有目标课程的教学班
  function findAllCoursesTeachingClasses() {
    const allClasses = new Map(); // courseCode -> teachingClasses[]

    for (let courseCode of activeCourses) {
      const classes = findAllTeachingClasses(courseCode);
      if (classes.length > 0) {
        allClasses.set(courseCode, classes);
      }
    }

    return allClasses;
  }

  const DROP_BUTTON_EXCLUDED_TEXTS = ["取消退选", "已退选", "不可退选"];

  function isElementClickable(element) {
    if (!element) {
      return false;
    }

    const tagName = element.tagName;
    return (
      tagName === "BUTTON" ||
      tagName === "A" ||
      (tagName === "INPUT" && element.getAttribute("type") === "button") ||
      Boolean(element.onclick) ||
      Boolean(element.getAttribute("onclick"))
    );
  }

  function findClickableElementByText(root, targetText, excludedTexts = []) {
    if (!root) {
      return null;
    }

    const elements = root.querySelectorAll("*");
    const candidates = [];
    for (let element of elements) {
      const elementText = (element.textContent || "").trim();
      if (!elementText.includes(targetText)) {
        continue;
      }

      if (excludedTexts.some((text) => elementText.includes(text))) {
        continue;
      }

      if (isElementClickable(element)) {
        let depth = 0;
        let current = element.parentElement;
        while (current && current !== root) {
          depth++;
          current = current.parentElement;
        }

        candidates.push({
          element,
          exact: elementText === targetText,
          depth,
          textLength: elementText.length,
          nativeControl:
            element.tagName === "BUTTON" ||
            element.tagName === "A" ||
            (element.tagName === "INPUT" &&
              element.getAttribute("type") === "button"),
        });
      }
    }

    candidates.sort((a, b) => {
      if (a.exact !== b.exact) return a.exact ? -1 : 1;
      if (a.depth !== b.depth) return b.depth - a.depth;
      if (a.nativeControl !== b.nativeControl)
        return a.nativeControl ? -1 : 1;
      return a.textLength - b.textLength;
    });

    return candidates[0]?.element || null;
  }

  function findSelectedCourseRows(courseCodeOrName, root = document) {
    const rows = [];
    const seenRows = new Set();
    const input = String(courseCodeOrName).trim();
    const isCode = isCourseCode(input);

    const addRowsFromSection = (section) => {
      if (!section) {
        return;
      }

      const rowCandidates = section.querySelectorAll(
        "li.list-group-item, table tbody tr, tr",
      );
      for (let row of rowCandidates) {
        if (seenRows.has(row)) {
          continue;
        }

        const dropButton = findClickableElementByText(
          row,
          "退选",
          DROP_BUTTON_EXCLUDED_TEXTS,
        );
        const rowText = row.textContent || "";
        if (!dropButton && !rowText.includes("退选")) {
          continue;
        }

        seenRows.add(row);
        rows.push({
          row: row,
          button: dropButton,
          courseCode: courseCodeOrName,
        });
      }
    };

    const matchesSelectedCourseSection = (section) => {
      const sectionId = section.id || "";
      const courseCodeInput = section.querySelector('input[name="right_kchid"]');
      const sectionCourseCode = courseCodeInput
        ? String(courseCodeInput.value).trim()
        : "";
      const headingText = section.querySelector("h6")?.textContent || "";

      if (isCode) {
        return (
          sectionCourseCode === input ||
          sectionId === `right_${input}` ||
          sectionId === `right_ul_${input}` ||
          headingText.includes(`(${input})`)
        );
      }

      return headingText.includes(input);
    };

    const selectedSections = root.querySelectorAll(
      '.outer_xkxx_list, [id^="right_"]',
    );
    for (let section of selectedSections) {
      if (matchesSelectedCourseSection(section)) {
        addRowsFromSection(section);
      }
    }

    const rightCourseInputs = root.querySelectorAll('input[name="right_kchid"]');
    for (let courseInput of rightCourseInputs) {
      const sectionCourseCode = String(courseInput.value).trim();
      if (isCode && sectionCourseCode !== input) {
        continue;
      }

      const section =
        courseInput.closest(".outer_xkxx_list") ||
        courseInput.closest("ul") ||
        courseInput.parentElement;
      const headingText = section?.querySelector("h6")?.textContent || "";
      if (!isCode && !headingText.includes(input)) {
        continue;
      }

      addRowsFromSection(section);
    }

    return rows;
  }

  function isTeachingClassMatchingIdentifier(teachingClass, courseIdentifier) {
    if (!teachingClass || !teachingClass.row) {
      return false;
    }

    const input = String(courseIdentifier).trim();
    if (!input) {
      return false;
    }

    if (isCourseCode(input)) {
      const kchIdCell = teachingClass.row.querySelector("td.kch_id");
      if (kchIdCell) {
        return kchIdCell.textContent.trim() === input;
      }

      const classCourseCode = String(teachingClass.courseCode || "").trim();
      return classCourseCode === input;
    }

    const className = teachingClass.info?.className || "";
    const courseName = extractCourseNameFromJxbmc(className);
    if (
      courseName &&
      (courseName === input ||
        courseName.includes(input) ||
        input.includes(courseName))
    ) {
      return true;
    }

    const rowText = teachingClass.row.textContent || "";
    return rowText.includes(input);
  }

  // 提取教学班信息
  function extractTeachingClassInfo(row) {
    try {
      let className = "";
      let teacher = "";
      let capacity = "";
      let timeInfo = "";

      // 记录原始文本用于调试
      const fullText = row.textContent || row.innerText || "";

      // 优先使用表格特定类名提取信息（更准确）
      // .jxbmc - 教学班名称
      const jxbmcEl = row.querySelector(".jxbmc, td.jxbmc");
      if (jxbmcEl) {
        className = jxbmcEl.textContent.trim();
      }

      // .jsxmzc - 上课教师（格式：【教师名】职称）
      const jsxmzcEl = row.querySelector(".jsxmzc, td.jsxmzc");
      if (jsxmzcEl) {
        teacher = jsxmzcEl.textContent.trim();
      }

      // .sksj - 上课时间
      const sksjEl = row.querySelector(".sksj, td.sksj");
      if (sksjEl) {
        timeInfo = sksjEl.textContent.trim();
      }

      // .rsxx - 已选/容量（格式：【36/50】）
      const rsxxEl = row.querySelector(".rsxx, td.rsxx");
      if (rsxxEl) {
        capacity = rsxxEl.textContent.trim();
      }

      // 如果通过类名没找到，回退到遍历所有单元格
      if (!className || !teacher || !capacity || !timeInfo) {
        const cells = row.querySelectorAll("td");
        for (let cell of cells) {
          const text = cell.textContent.trim();

          // 提取教学班名称（如：工程化学-0001）
          if (!className && text.includes("-") && text.match(/\d{4}/)) {
            className = text;
          }

          // 提取教师信息
          if (!teacher && text.includes("【") && text.includes("】")) {
            teacher = text;
          }

          // 提取容量信息 - 只选择数字/数字格式
          if (!capacity && text.match(/\d+\/\d+/)) {
            capacity = text;
          }

          // 提取时间信息
          if (
            !timeInfo &&
            (text.includes("星期") ||
              text.includes("第") ||
              text.includes("节"))
          ) {
            timeInfo = text;
          }
        }
      }

      // 如果仍未找到基本信息，尝试从整个行文本中提取
      if (!className || !teacher || !capacity) {
        // 尝试提取教学班名称
        if (!className) {
          const classMatch = fullText.match(/([^-\s]+[-]\d{4})/);
          if (classMatch) {
            className = classMatch[1];
          }
        }

        // 尝试提取教师
        if (!teacher) {
          const teacherMatch = fullText.match(/【([^】]+)】/);
          if (teacherMatch) {
            teacher = `【${teacherMatch[1]}】`;
          }
        }

        // 尝试提取容量
        if (!capacity) {
          const capacityMatch = fullText.match(/(\d+\/\d+|已满)/);
          if (capacityMatch) {
            capacity = capacityMatch[1];
          }
        }

        // 尝试提取时间
        if (!timeInfo) {
          const timeMatch = fullText.match(/(星期[一二三四五六日][^星期]*)/g);
          if (timeMatch) {
            timeInfo = timeMatch.join(" ");
          }
        }
      }

      // 更宽松的信息检查 - 只要有按钮就认为是有效的教学班
      const hasButton =
        row.querySelector('button, a, input[type="button"]') !== null;

      // 生成唯一ID（优先使用 jxb_id）
      const jxbIdEl = row.querySelector(".jxb_id, div.jxb_id");
      const jxbId = jxbIdEl ? jxbIdEl.textContent.trim() : "";
      const uniqueId =
        jxbId ||
        className ||
        teacher ||
        capacity ||
        fullText.substring(0, 20) ||
        `row_${Date.now()}_${Math.random()}`;

      const result = {
        className: className || "未知教学班",
        teacher: teacher || "未知教师",
        capacity: capacity || "未知容量",
        timeInfo: timeInfo || "未知时间",
        id: `${uniqueId}_${teacher || "unknown"}`,
        jxbId: jxbId, // 保存教学班ID，可能用于后续操作
        hasButton: hasButton,
        rawText: fullText.substring(0, 200), // 保留原始文本用于调试
      };

      return result;
    } catch (error) {
      // 返回默认信息而不是null
      return {
        className: "解析失败",
        teacher: "未知教师",
        capacity: "未知容量",
        timeInfo: "未知时间",
        id: `error_${Date.now()}_${Math.random()}`,
        jxbId: "",
        hasButton: false,
        rawText: (row.textContent || "").substring(0, 200),
      };
    }
  }

  // 检查教学班是否可选课
  // 逻辑：只判断 .full 元素（"已满"标识）是否显示
  function checkTeachingClassCapacity(teachingClass) {
    try {
      if (!teachingClass || !teachingClass.row) {
        return false;
      }

      // 检查 .full 元素是否可见
      const fullElement = teachingClass.row.querySelector(".full, td.full");
      if (fullElement) {
        const style = window.getComputedStyle(fullElement);
        const isVisible =
          style.display !== "none" && style.visibility !== "hidden";
        // 如果"已满"可见，返回 false
        if (isVisible) {
          return false;
        }
      }

      // "已满"不可见，可以选课
      return true;
    } catch (error) {
      return false;
    }
  }

  // 检查是否出现时间冲突警告
  function checkTimeConflictWarning() {
    try {
      // 检查页面中是否出现时间冲突警告
      const warningTexts = [
        "所选教学班的上课时间与其他教学班有冲突",
        "上课时间与其他教学班有冲突",
        "时间冲突",
        "时间有冲突",
      ];

      // 查找所有可能包含警告文本的元素
      const allElements = document.querySelectorAll("*");
      for (let element of allElements) {
        const text = element.textContent || element.innerText || "";
        for (let warningText of warningTexts) {
          if (text.includes(warningText)) {
            return true;
          }
        }
      }

      // 检查弹窗或模态框中的警告
      const modals = document.querySelectorAll(
        '.modal, .dialog, .alert, [role="dialog"], [role="alert"]',
      );
      for (let modal of modals) {
        const modalText = modal.textContent || modal.innerText || "";
        for (let warningText of warningTexts) {
          if (modalText.includes(warningText)) {
            return true;
          }
        }
      }

      return false;
    } catch (error) {
      return false;
    }
  }

  // 退选指定课程；courseCode 可为课程号或课程名，课程号匹配更安全
  function dropCourse(courseCode) {
    return new Promise((resolve) => {
      try {
        log(`🔄 开始退选课程: ${courseCode}`, "info", courseCode);

        const selectedCourseRows = findSelectedCourseRows(courseCode);
        if (!isCourseCode(courseCode) && selectedCourseRows.length > 1) {
          log(
            `替换课程 ${courseCode} 匹配到多个已选课程，已放弃退选；请改用课程号避免误退`,
            "warning",
            courseCode,
          );
          resolve(false);
          return;
        }

        let dropClass =
          selectedCourseRows.find((selectedRow) => selectedRow.button) || null;

        if (dropClass) {
          log(`已在已选课程列表中找到课程 ${courseCode}`, "info", courseCode);
        } else {
          if (selectedCourseRows.length > 0) {
            log(
              `已选课程列表中找到 ${courseCode}，但未找到可点击的退选按钮，尝试回退查找教学班`,
              "warning",
              courseCode,
            );
          }

          // 回退：部分页面会把已选课程同时保留在左侧课程卡片中
          const teachingClasses = findAllTeachingClasses(courseCode);

          if (teachingClasses.length === 0) {
            log(`未找到课程 ${courseCode} 的教学班`, "warning", courseCode);
            resolve(false);
            return;
          }

          // 查找包含"退选"按钮的教学班
          const dropCandidates = [];
          for (let tc of teachingClasses) {
            if (!isTeachingClassMatchingIdentifier(tc, courseCode)) {
              continue;
            }

            const dropButton = findClickableElementByText(
              tc.row,
              "退选",
              DROP_BUTTON_EXCLUDED_TEXTS,
            );
            if (dropButton) {
              dropCandidates.push({
                ...tc,
                button: dropButton,
              });
            }
          }

          if (dropCandidates.length === 0) {
            log(
              `未匹配替换课程 ${courseCode} 的可退选教学班`,
              "warning",
              courseCode,
            );
            resolve(false);
            return;
          }

          if (!isCourseCode(courseCode) && dropCandidates.length > 1) {
            log(
              `替换课程 ${courseCode} 匹配到多个可退选教学班，已放弃退选；请改用课程号避免误退`,
              "warning",
              courseCode,
            );
            resolve(false);
            return;
          }

          dropClass = dropCandidates[0] || null;
        }

        if (!dropClass) {
          log(`课程 ${courseCode} 未找到可退选的教学班`, "warning", courseCode);
          resolve(false);
          return;
        }

        // 查找退选按钮
        const row = dropClass.row;
        let dropButton =
          dropClass.button ||
          findClickableElementByText(row, "退选", DROP_BUTTON_EXCLUDED_TEXTS);

        if (!dropButton) {
          log(`未找到课程 ${courseCode} 的退选按钮`, "warning", courseCode);
          resolve(false);
          return;
        }

        log(`找到退选按钮，正在点击...`, "info", courseCode);
        dropButton.click();

        // 等待模态框出现并确认退选
        setTimeout(() => {
          log(`等待退选确认模态框...`, "info", courseCode);

          // 多种方式查找模态框中的确定按钮
          let confirmButton = null;

          // 方法1: 查找模态框内的确定按钮（优先）
          const modals = document.querySelectorAll(
            '.modal, .bootbox, [role="dialog"]',
          );
          for (let modal of modals) {
            // 检查模态框是否包含退选相关文本
            const modalText = modal.textContent || "";
            if (modalText.includes("退选") || modalText.includes("你是否")) {
              // 在这个模态框内查找确定按钮
              const buttons = modal.querySelectorAll(
                'button, input[type="button"], a',
              );
              for (let btn of buttons) {
                const btnText = btn.textContent.trim();
                const btnId = btn.id || "";
                const btnHandler = btn.getAttribute("data-bb-handler") || "";

                // 匹配确定按钮的多种特征
                if (
                  btnText.includes("确定") ||
                  btnText.includes("确认") ||
                  btnText.includes("OK") ||
                  btnId === "btn_ok" ||
                  btnHandler === "ok" ||
                  btnHandler === "confirm"
                ) {
                  confirmButton = btn;
                  log(
                    `✅ 找到模态框确定按钮 (${btnText || btnId})`,
                    "info",
                    courseCode,
                  );
                  break;
                }
              }
              if (confirmButton) break;
            }
          }

          // 方法2: 直接查找带有特定ID的确定按钮
          if (!confirmButton) {
            confirmButton = document.querySelector(
              '#btn_ok, button[data-bb-handler="ok"], button[data-bb-handler="confirm"]',
            );
            if (confirmButton) {
              log(`✅ 通过ID找到确定按钮`, "info", courseCode);
            }
          }

          // 方法3: 查找所有可见的确定按钮（最后备选）
          if (!confirmButton) {
            const allButtons = document.querySelectorAll(
              'button, input[type="button"], a.btn',
            );
            for (let btn of allButtons) {
              const text = btn.textContent.trim();
              // 检查按钮是否可见
              const style = window.getComputedStyle(btn);
              const isVisible =
                style.display !== "none" &&
                style.visibility !== "hidden" &&
                btn.offsetParent !== null;

              if (
                isVisible &&
                (text === "确定" || text === "确  定" || text.includes("确定"))
              ) {
                confirmButton = btn;
                log(`✅ 找到可见的确定按钮`, "info", courseCode);
                break;
              }
            }
          }

          if (confirmButton) {
            log(`正在点击确定按钮...`, "info", courseCode);
            confirmButton.click();

            // 等待退选操作完成
            setTimeout(() => {
              log(`✅ 已确认退选课程 ${courseCode}`, "success", courseCode);
              resolve(true);
            }, 1500);
          } else {
            log(`❌ 未找到退选确认按钮`, "error", courseCode);
            resolve(false);
          }
        }, 800); // 增加等待时间，确保模态框完全加载
      } catch (error) {
        log(`退选课程失败: ${error.message}`, "error", courseCode);
        resolve(false);
      }
    });
  }

  // 尝试选择教学班
  function selectTeachingClass(teachingClass) {
    if (!teachingClass || !teachingClass.row) return false;

    const courseCode = teachingClass.courseCode;
    const classId = teachingClass.info.id;
    const state = getCourseState(courseCode);

    // 检查是否已经因时间冲突被跳过
    if (state.conflicted.has(classId)) {
      log(
        `教学班 ${teachingClass.info.className} 已知时间冲突，跳过`,
        "warning",
        courseCode,
      );
      return false;
    }

    try {
      log(
        `尝试选择教学班: ${teachingClass.info.className} (${teachingClass.info.teacher})`,
        "info",
        courseCode,
      );
      log(`时间: ${teachingClass.info.timeInfo}`, "info", courseCode);
      log(`容量: ${teachingClass.info.capacity}`, "info", courseCode);

      // 标记正在选课
      state.selecting = true;

      // 查找该行中真正的选课按钮或链接
      const row = teachingClass.row;
      const rowText = row.textContent || "";

      // 查找包含"选课"文本的元素 - 更精确的查找逻辑
      let selectElement = null;
      const allElements = row.querySelectorAll("*");

      // 优先级1: 查找明确的"选课"文本
      for (let element of allElements) {
        const elementText = element.textContent.trim();
        if (elementText === "选课") {
          // 确保不是退选按钮，且是可点击的
          if (
            !elementText.includes("退选") &&
            (element.tagName === "BUTTON" ||
              element.tagName === "A" ||
              element.onclick ||
              element.getAttribute("onclick"))
          ) {
            selectElement = element;
            break;
          }
        }
      }

      // 优先级2: 查找包含"选课"的可点击元素
      if (!selectElement) {
        for (let element of allElements) {
          const elementText = element.textContent.trim();
          if (elementText.includes("选课") && !elementText.includes("退选")) {
            if (
              element.tagName === "BUTTON" ||
              element.tagName === "A" ||
              element.onclick ||
              element.getAttribute("onclick")
            ) {
              selectElement = element;
              break;
            }
          }
        }
      }

      // 优先级3: 查找可点击的按钮或链接（但要排除明确的退选或其他功能）
      if (!selectElement) {
        const clickableElements = row.querySelectorAll(
          'button, a, input[type="button"], [onclick]',
        );
        for (let element of clickableElements) {
          const elementText = element.textContent.trim();
          // 只有在排除了明确的其他功能按钮后才选择
          if (
            !elementText.includes("退选") &&
            !elementText.includes("详情") &&
            !elementText.includes("查看") &&
            !elementText.includes("取消") &&
            !elementText.includes("关闭") &&
            elementText.length > 0 &&
            (element.tagName === "BUTTON" ||
              element.tagName === "A" ||
              element.onclick ||
              element.getAttribute("onclick"))
          ) {
            selectElement = element;
            break;
          }
        }
      }

      if (selectElement) {
        log("找到选课元素，正在点击...", "info", courseCode);

        // 记录已尝试的教学班
        state.tried.add(classId);

        // 点击选课元素
        selectElement.click();

        // 等待并检查结果
        setTimeout(() => {
          // 首先检查是否有时间冲突警告
          if (checkTimeConflictWarning()) {
            log(
              `🛑 教学班 ${teachingClass.info.className} 时间冲突！`,
              "error",
              courseCode,
            );

            // 记录冲突的教学班
            state.conflicted.add(classId);

            // 尝试关闭警告弹窗
            const cancelButtons = document.querySelectorAll(
              'button, input[type="button"], a',
            );
            for (let btn of cancelButtons) {
              const text = btn.textContent.trim();
              if (
                text.includes("取消") ||
                text.includes("关闭") ||
                text.includes("确定")
              ) {
                btn.click();
                log("已关闭时间冲突警告弹窗", "info", courseCode);
                break;
              }
            }

            log(`继续尝试其他教学班...`, "info", courseCode);
            state.selecting = false;
            return;
          }

          // 如果没有时间冲突，查找并点击确认按钮
          const confirmButtons = document.querySelectorAll(
            'button, input[type="button"], a',
          );
          for (let btn of confirmButtons) {
            const text = btn.textContent.trim();
            if (
              text.includes("确定") ||
              text.includes("确认") ||
              text.includes("提交") ||
              text.includes("OK")
            ) {
              btn.click();
              log("已点击确认按钮", "info", courseCode);

              // 点击确认后再次检查是否出现时间冲突警告
              setTimeout(() => {
                if (checkTimeConflictWarning()) {
                  log(
                    `🛑 确认后检测到时间冲突: ${teachingClass.info.className}`,
                    "error",
                    courseCode,
                  );
                  state.conflicted.add(classId);

                  // 关闭冲突警告
                  const closeButtons = document.querySelectorAll(
                    'button, input[type="button"], a',
                  );
                  for (let closeBtn of closeButtons) {
                    const closeText = closeBtn.textContent.trim();
                    if (
                      closeText.includes("确定") ||
                      closeText.includes("取消") ||
                      closeText.includes("关闭")
                    ) {
                      closeBtn.click();
                      break;
                    }
                  }
                  state.selecting = false;
                } else {
                  // 等待更长时间再验证是否真正选课成功
                  setTimeout(() => {
                    // 重新查找教学班，验证是否真的选上了
                    const updatedClasses = findAllTeachingClasses(courseCode);
                    let reallySelected = false;

                    for (let updatedClass of updatedClasses) {
                      if (
                        updatedClass.info.className ===
                        teachingClass.info.className
                      ) {
                        const updatedRowText = updatedClass.row
                          ? updatedClass.row.textContent
                          : "";
                        if (updatedRowText.includes("退选")) {
                          reallySelected = true;
                          break;
                        }
                      }
                    }

                    if (reallySelected) {
                      // 真正选课成功，重置失败计数器
                      state.failed = 0;
                      state.success = true;
                      selectedCourses.add(courseCode);
                      activeCourses.delete(courseCode); // 从活跃列表中移除

                      log(
                        `🎊 确认选课成功: ${teachingClass.info.className}！`,
                        "success",
                        courseCode,
                      );

                      // 显示成功通知
                      try {
                        if (
                          window.Notification &&
                          Notification.permission === "granted"
                        ) {
                          new Notification("抢课成功！", {
                            body: `成功选择: ${courseCode} - ${teachingClass.info.className}`,
                            icon: "/favicon.ico",
                          });
                        }

                        // 检查是否所有课程都已完成
                        if (activeCourses.size === 0) {
                          alert(
                            `🎉 所有课程抢课完成！\n成功课程: ${Array.from(selectedCourses).join(", ")}`,
                          );
                          stopGrabbing();
                        }
                      } catch (e) {
                        // 忽略通知错误
                      }
                    } else {
                      // 实际上没有选课成功，增加重试计数
                      state.failed++;
                      log(
                        `⚠️ 选课请求已发送但未确认成功 (失败次数: ${state.failed}/${MAX_FAILED_ATTEMPTS})`,
                        "warning",
                        courseCode,
                      );

                      if (state.failed >= MAX_FAILED_ATTEMPTS) {
                        log(
                          `❌ 课程 ${courseCode} 连续失败 ${MAX_FAILED_ATTEMPTS} 次，停止该课程抢课`,
                          "error",
                          courseCode,
                        );
                        activeCourses.delete(courseCode);

                        // 检查是否所有课程都已完成
                        if (
                          activeCourses.size === 0 &&
                          selectedCourses.size === 0
                        ) {
                          alert(
                            `抢课脚本已停止\n原因: 所有课程都无法选课成功\n建议: 检查网络连接或手动刷新页面后重试`,
                          );
                          stopGrabbing();
                        }
                      }
                    }
                    state.selecting = false;
                  }, 3000); // 等待3秒再验证
                }
              }, 1000);

              break;
            }
          }
        }, 500);

        return true;
      } else {
        log("未找到可点击的选课元素", "warning", courseCode);
        state.selecting = false;
        return false;
      }
    } catch (error) {
      log(`选择教学班失败: ${error.message}`, "error", courseCode);
      state.selecting = false;
      return false;
    }
  }

  // 刷新课程列表
  function refreshCourseList() {
    try {
      // 全局节流：避免重复实例/重复触发导致的“刷新触发两次”
      const now = Date.now();
      const last = __CG_GLOBAL__[__CG_REFRESH_LOCK_KEY__] || 0;
      if (now - last < 300) {
        return;
      }
      __CG_GLOBAL__[__CG_REFRESH_LOCK_KEY__] = now;

      const searchBtn = document.querySelector(
        'button[onclick*="search"], input[value*="搜索"], input[value*="查询"]',
      );
      if (searchBtn) {
        searchBtn.click();
        log("已触发课程列表刷新");
      } else {
        // 如果没有搜索按钮，尝试刷新页面数据
        if (typeof jQuery !== "undefined" && jQuery("#searchBox").length) {
          jQuery("#searchBox").trigger("searchResult");
          log("已触发jQuery搜索刷新");
        }
      }

      // 🔥 刷新后强制恢复展开
      if (click2expend_enabled && CLICK2EXPEND_ENABLED)
        setTimeout(forceExpandTargetCoursesAggressive, 600);
    } catch (e) {
      log(`刷新课程列表失败: ${e.message}`, "warning");
    }
  }

  // 单个课程抢课逻辑
  function attemptGrabSingleCourse(courseCode) {
    const state = getCourseState(courseCode);

    // 检查是否正在选课
    if (state.selecting) {
      return;
    }

    // 检查是否已成功
    if (state.success) {
      return;
    }

    // 检查是否达到最大失败次数
    if (state.failed >= MAX_FAILED_ATTEMPTS) {
      return;
    }

    state.attempts++;

    // 查找所有教学班
    const teachingClasses = findAllTeachingClasses(courseCode);
    if (teachingClasses.length === 0) {
      log("未找到教学班，尝试重新展开课程", "warning", courseCode);
      if (click2expend_enabled && CLICK2EXPEND_ENABLED)
        forceExpandTargetCoursesAggressive();
      return;
    }

    // 设置标志：是否有时间不冲突但人数已满的教学班
    let hasNonConflictedFullClass = false;

    // 逐个尝试所有教学班
    for (let tc of teachingClasses) {
      // 确保教学班信息完整
      if (!tc || !tc.info || !tc.info.id) {
        continue;
      }

      const classId = tc.info.id;

      // 检查是否已经因时间冲突被标记
      if (state.conflicted.has(classId)) {
        continue;
      }

      // 检查是否已经尝试过
      if (state.tried.has(classId)) {
        continue;
      }

      // 检查是否有选课按钮（排除退选按钮）
      const rowText = tc.row ? tc.row.textContent : "";
      if (rowText.includes("退选")) {
        continue;
      }

      if (!rowText.includes("选课")) {
        continue;
      }

      // ========== 应用过滤器 ==========
      const filterResult = matchesFilters(tc, courseCode);

      // 调试日志：显示过滤器配置和匹配结果
      const courseConfig = TARGET_COURSES.find((c) => c.code === courseCode);
      if (
        courseConfig &&
        (courseConfig.timeFilter || courseConfig.teacherFilter)
      ) {
        log(`🔍 过滤器检查 - 教学班: ${tc.info.className}`, "info", courseCode);
        if (courseConfig.timeFilter) {
          log(
            `   时间过滤器: [${courseConfig.timeFilter.join(", ")}]`,
            "info",
            courseCode,
          );
          log(`   教学班时间: ${tc.info.timeInfo}`, "info", courseCode);
        }
        if (courseConfig.teacherFilter) {
          log(
            `   教师过滤器: [${courseConfig.teacherFilter.join(", ")}]`,
            "info",
            courseCode,
          );
          log(`   教学班教师: ${tc.info.teacher}`, "info", courseCode);
        }
        log(
          `   匹配结果: ${filterResult.match ? "✅通过" : "❌" + filterResult.reason}`,
          "info",
          courseCode,
        );
      }

      if (!filterResult.match) {
        // 不满足过滤条件，跳过此教学班
        log(
          `⏭️ 跳过教学班 ${tc.info.className}: ${filterResult.reason}`,
          "info",
          courseCode,
        );
        log(
          `   教师: ${tc.info.teacher}, 时间: ${tc.info.timeInfo}`,
          "info",
          courseCode,
        );
        continue;
      }

      // 检查容量
      const hasCapacity = checkTeachingClassCapacity(tc);

      if (hasCapacity) {
        // 有余量，检查是否需要先退选其他课程
        log(
          `🎯 发现有余量的教学班: ${tc.info.className}`,
          "success",
          courseCode,
        );
        log(`📚 教师: ${tc.info.teacher}`, "info", courseCode);
        log(`⏰ 时间: ${tc.info.timeInfo}`, "info", courseCode);
        log(`👥 容量: ${tc.info.capacity}`, "info", courseCode);

        // 获取课程配置
        const courseConfig = TARGET_COURSES.find((c) => c.code === courseCode);

        // 如果配置了替换课程，先执行退选
        if (courseConfig && courseConfig.replaceCode) {
          log(
            `🔄 检测到需要替换课程 ${courseConfig.replaceCode}，立即执行退选...`,
            "warning",
            courseCode,
          );

          // 异步执行退选，然后选课
          dropCourse(courseConfig.replaceCode).then((dropSuccess) => {
            if (dropSuccess) {
              log(
                `✅ 退选成功，立即选择新课程 ${courseCode}`,
                "success",
                courseCode,
              );

              // 等待页面更新后立即选课
              setTimeout(() => {
                selectTeachingClass(tc);
              }, 1500);
            } else {
              log(`❌ 退选失败，放弃本次选课`, "error", courseCode);
              state.selecting = false;
            }
          });
          return; // 等待异步退选完成
        } else {
          // 没有配置替换课程，直接选课
          const selectResult = selectTeachingClass(tc);
          if (selectResult) {
            return; // 尝试选课后等待结果
          }
        }
      } else {
        // 没有余量，但时间不冲突，设置标志
        hasNonConflictedFullClass = true;
      }
    }

    // 检查是否所有教学班都时间冲突
    if (
      !hasNonConflictedFullClass &&
      state.conflicted.size > 0 &&
      state.conflicted.size === teachingClasses.length
    ) {
      log("🛑 所有教学班都存在时间冲突，停止该课程抢课！", "error", courseCode);
      activeCourses.delete(courseCode);

      if (activeCourses.size === 0) {
        alert(
          `⚠️ 时间冲突警告\n\n课程 ${courseCode} 的所有教学班都与您已选课程时间冲突。\n冲突的教学班数量: ${state.conflicted.size}\n\n请手动检查课程表并解决时间冲突问题。`,
        );
        stopGrabbing();
      }
      return;
    }

    // 重置已尝试列表，继续轮询
    if (state.attempts % 10 === 0 && state.tried.size > 0) {
      state.tried.clear();
      log(`已重置尝试列表，继续监控`, "info", courseCode);
    }
  }

  // 主抢课逻辑（多课程并发版）
  function attemptGrabCourse() {
    attemptCount++;

    if (attemptCount > MAX_ATTEMPTS) {
      log(`已达到最大尝试次数 ${MAX_ATTEMPTS}，停止抢课`, "warning");
      stopGrabbing();
      return;
    }

    if (activeCourses.size === 0) {
      log("所有课程已完成", "success");
      stopGrabbing();
      return;
    }

    log(`第 ${attemptCount} 次尝试抢课 (活跃课程: ${activeCourses.size})`);

    // 按优先级排序课程
    const sortedCourses = Array.from(activeCourses).sort((a, b) => {
      const courseA = TARGET_COURSES.find((c) => c.code === a);
      const courseB = TARGET_COURSES.find((c) => c.code === b);
      const priorityA = courseA ? courseA.priority : 999;
      const priorityB = courseB ? courseB.priority : 999;
      return priorityA - priorityB;
    });

    // 并发模式：同时尝试所有课程
    if (CONCURRENT_ENABLED) {
      for (let courseCode of sortedCourses) {
        attemptGrabSingleCourse(courseCode);
      }
    } else {
      // 顺序模式：按优先级依次尝试
      for (let courseCode of sortedCourses) {
        const state = getCourseState(courseCode);
        if (!state.selecting) {
          attemptGrabSingleCourse(courseCode);
          break; // 只尝试一个课程，等待结果
        }
      }
    }
  }

  // 开始抢课
  function startGrabbing(customCourses = null) {
    if (hzieeGetEffectiveMode() === "hziee") {
      return hzieeStartFromGrab(customCourses);
    }

    if (isRunning) {
      log("抢课脚本已在运行中！", "warning");
      return;
    }

    // 使用自定义课程或默认课程
    const coursesToGrab = customCourses || TARGET_COURSES;

    if (!coursesToGrab || coursesToGrab.length === 0) {
      log("❌ 未配置目标课程！请先配置 TARGET_COURSES 或传入课程列表", "error");
      alert(
        '请先配置目标课程！\n\n在脚本中修改 TARGET_COURSES 数组，或使用：\ncourseGrabber.start([{code: "课程号", priority: 1}])',
      );
      return;
    }

    // 请求通知权限
    if (window.Notification && Notification.permission === "default") {
      Notification.requestPermission();
    }

    isRunning = true;
    attemptCount = 0;
    refreshInProgress = false;
    if (refreshTimeoutId) {
      clearTimeout(refreshTimeoutId);
      refreshTimeoutId = null;
    }

    // 初始化课程状态
    courseStates.clear();
    selectedCourses.clear();
    activeCourses.clear();

    for (let course of coursesToGrab) {
      const courseCode = typeof course === "string" ? course : course.code;
      activeCourses.add(courseCode);
      initCourseState(courseCode);
    }

    // 自动判断是否需要展开功能（用于时间/教师过滤）
    // 如果没有任何过滤器配置，则无需展开课程详情
    const needsFiltering = (() => {
      // 检查全局过滤器
      if (GLOBAL_TIME_FILTER.length > 0 || GLOBAL_TEACHER_FILTER.length > 0) {
        return true;
      }
      // 检查每门课程的单独过滤器
      for (let course of coursesToGrab) {
        if (typeof course === "object") {
          if (
            (course.timeFilter && course.timeFilter.length > 0) ||
            (course.teacherFilter && course.teacherFilter.length > 0)
          ) {
            return true;
          }
        }
      }
      return false;
    })();

    // 根据是否需要过滤自动设置 click2expend_enabled
    if (!needsFiltering) {
      click2expend_enabled = false;
      log("📌 未检测到时间/教师过滤器配置，已自动禁用课程展开功能", "info");
    } else {
      click2expend_enabled = true;
      log("📌 检测到过滤器配置，已自动启用课程展开功能", "info");
    }

    log(`🚀 开始监控 ${activeCourses.size} 门课程`, "success");
    log(`📋 课程列表: ${Array.from(activeCourses).join(", ")}`, "info");
    log(`⏱️ 检查间隔: ${CHECK_INTERVAL / 1000} 秒`, "info");
    log(`🎯 最大尝试次数: ${MAX_ATTEMPTS}`, "info");
    log(`⚡ 并发模式: ${CONCURRENT_ENABLED ? "启用" : "禁用"}`, "info");

    // 显示过滤器配置
    if (GLOBAL_TIME_FILTER.length > 0) {
      log(`🔍 全局时间过滤: ${GLOBAL_TIME_FILTER.join(", ")}`, "info");
    }
    if (GLOBAL_TEACHER_FILTER.length > 0) {
      log(`🔍 全局教师过滤: ${GLOBAL_TEACHER_FILTER.join(", ")}`, "info");
    }

    // 显示每门课程的特定过滤器
    for (let course of coursesToGrab) {
      if (typeof course === "object") {
        if (course.timeFilter && course.timeFilter.length > 0) {
          log(
            `🔍 [${course.code}] 时间过滤: ${course.timeFilter.join(", ")}`,
            "info",
            course.code,
          );
        }
        if (course.teacherFilter && course.teacherFilter.length > 0) {
          log(
            `🔍 [${course.code}] 教师过滤: ${course.teacherFilter.join(", ")}`,
            "info",
            course.code,
          );
        }
      }
    }

    // 立即执行一次
    attemptGrabCourse();

    // 设置定时器
    intervalId = setInterval(() => {
      // 每8次尝试刷新一次课程列表
      // 注意：attemptCount 在 attemptGrabCourse() 内部自增；如果这里先走“刷新分支”，
      // attemptGrabCourse() 会被延迟 1s，这段时间内 attemptCount 不变，会导致下一次 interval 再次满足 %8===0，
      // 从而出现“已触发jQuery搜索刷新”连续打印两次的现象。
      if (attemptCount > 0 && attemptCount % 3 === 0 && !refreshInProgress) {
        refreshInProgress = true;
        refreshCourseList();
        refreshTimeoutId = setTimeout(() => {
          refreshInProgress = false;
          refreshTimeoutId = null;
          attemptGrabCourse();
        }, 1000); // 刷新后等待1秒再尝试
      } else {
        attemptGrabCourse();
      }
    }, CHECK_INTERVAL);
  }

  // 停止抢课
  function stopGrabbing() {
    if (hzieeRunning && hzieeAbortController) {
      hzieeStopInternal("已停止自动操作，请在当前页面手动选课");
    }

    if (!isRunning) {
      log("抢课脚本未运行", "info");
      return;
    }

    isRunning = false;
    refreshInProgress = false;
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (refreshTimeoutId) {
      clearTimeout(refreshTimeoutId);
      refreshTimeoutId = null;
    }

    log("⏹️ 抢课脚本已停止", "warning");
  }

  // ========== HZIEE（Element UI）选课适配引擎 ==========
  // 适配范围：体育课选课 / 公选课选课（校公选课、英语选修课、创新创业教育实践课程）/ 本专业选课
  // 特性：跨页翻页查找、公选课标签与站内菜单切换、多志愿顺延、DeepSeek 验证码自动识别与重试、
  //       提交前暂缺恢复复核、单次提交保护与人工随时接管保护。
  const HZIEE_DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
  const HZIEE_CAPTCHA_ATTEMPTS = 3;
  const HZIEE_CAPTCHA_RETRY_DELAYS_MS = [200, 500];
  const HZIEE_CAPTCHA_REQUEST_TIMEOUT_MS = 20000;
  const HZIEE_FULL_ID_REGEX = /^\(\d{4}-\d{4}-\d\)-[A-Za-z0-9]+-[A-Za-z0-9]+-\d+$/;
  const HZIEE_PUBLIC_CATEGORIES = [
    "校公选课",
    "英语选修课",
    "创新创业教育实践课程",
  ];
  const HZIEE_ALL_CATEGORIES = [
    "本专业选课",
    "体育课选课",
    ...HZIEE_PUBLIC_CATEGORIES,
  ];
  const HZIEE_ITEM_CATEGORY_ORDER = [
    "体育课选课",
    "校公选课",
    "创新创业教育实践课程",
    "英语选修课",
    "本专业选课",
  ];

  const HZIEE_CONFIG_STORAGE_KEY = "__AUTO_COURSE_GRABBER_HZIEE_COURSE_CONFIG_V1__";
  let hzieeModeOverride = "auto"; // "auto" | "zhengfang" | "hziee"
  let hzieeSelectedCategory = "";
  let hzieeCourseConfig = null; // 可导入 { items } / { category, courses } / [id...]
  let hzieeSelectedItemIndex = -1; // -1: 全部按顺序；>=0: 仅执行指定门次
  const hzieeChoiceStatuses = new Map(); // id -> { status, remaining, name }
  let hzieeRunning = false;
  let hzieeSubmitted = false;
  let hzieePendingCourse = null;
  let hzieeProgress = null;
  let hzieeExpectedUrl = null;
  let hzieeAbortController = null;
  let hzieeLastRunPromise = null;
  const hzieeConfig = {
    apiKey: "",
    model: "deepseek-flash",
    endpoint: HZIEE_DEEPSEEK_ENDPOINT,
    solveCaptcha: null,
  };
  const hzieeTimings = {
    tickMs: 100,
    tableMaxTicks: 100,
    menuMaxTicks: 30,
    captchaMaxTicks: 80,
    targetTimeoutMs: 2500,
    resultTimeoutMs: 5000,
    captchaTimeoutMs: HZIEE_CAPTCHA_REQUEST_TIMEOUT_MS,
    captchaRetryDelaysMs: HZIEE_CAPTCHA_RETRY_DELAYS_MS.slice(),
  };

  function hzieeIsSupportedUrl(href) {
    const urlStr = String(href || "");
    return /\/selection\/student\/course-selection\/(pe|public|major)(?:[?#].*)?$/.test(
      urlStr,
    );
  }

  function hzieeIsSelectionAppUrl(href) {
    const urlStr = String(href || "");
    return /\/selection\/student\/(?:selected|course-selection\/(?:pe|public|major))(?:[?#].*)?$/.test(
      urlStr,
    );
  }

  function hzieeDetectAdapterMode() {
    try {
      const href =
        typeof location !== "undefined" && location && location.href
          ? location.href
          : "";
      if (hzieeIsSelectionAppUrl(href)) {
        return "hziee";
      }
      if (typeof document !== "undefined" && document && typeof document.querySelector === "function") {
        const hasActionBar = Boolean(document.querySelector(".course-action-bar"));
        const hasElTable = Boolean(document.querySelector("table.el-table__body"));
        const hasSelectBtn = Boolean(
          document.querySelector(".course-action-bar button.select-course-button"),
        );
        if (hasActionBar && (hasElTable || hasSelectBtn)) {
          return "hziee";
        }
      }
    } catch (e) {
      // 忽略检测异常，回退默认正方模式
    }
    return "zhengfang";
  }

  function hzieeGetEffectiveMode() {
    if (hzieeModeOverride === "hziee" || hzieeModeOverride === "zhengfang") {
      return hzieeModeOverride;
    }
    return hzieeDetectAdapterMode();
  }

  function hzieeSetMode(mode) {
    const normalized = String(mode || "auto").trim().toLowerCase();
    if (!["auto", "zhengfang", "hziee"].includes(normalized)) {
      log("⚠️ 适配模式仅支持 auto / zhengfang / hziee", "warning");
      return false;
    }
    hzieeModeOverride = normalized;
    if (typeof syncHzieePanelState === "function") {
      syncHzieePanelState();
    }
    return true;
  }

  function hzieeSleep(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        return reject(signal.reason || new Error("已停止自动操作"));
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason || new Error("已停止自动操作"));
      };
      const timer = setTimeout(() => {
        if (signal && typeof signal.removeEventListener === "function") {
          signal.removeEventListener("abort", onAbort);
        }
        resolve();
      }, ms);
      if (signal && typeof signal.addEventListener === "function") {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  function hzieeThrowIfAborted(signal) {
    if (!signal || !signal.aborted) return;
    if (typeof signal.throwIfAborted === "function") {
      signal.throwIfAborted();
    }
    throw signal.reason || new Error("已停止自动操作，请在当前页面手动选课");
  }

  function hzieeParseCaptchaCode(value) {
    if (Array.isArray(value)) {
      value = value
        .map((part) =>
          typeof part === "string"
            ? part
            : part && typeof part.text === "string"
              ? part.text
              : "",
        )
        .join("");
    }
    if (typeof value !== "string") return "";
    const text = value
      .trim()
      .replace(/^```[a-zA-Z0-9_-]*\s*/, "")
      .replace(/\s*```$/, "")
      .trim();
    const digits = text.match(/(?:^|\D)(\d{4})(?=\D|$)/);
    if (digits) return digits[1];
    const alnum = text.match(/(?:^|[^A-Za-z0-9])([A-Za-z0-9]{4})(?![A-Za-z0-9])/);
    if (alnum) return alnum[1];
    const compact = text.replace(/[^A-Za-z0-9]/g, "");
    return compact.length === 4 ? compact : "";
  }

  function hzieeReadDeepSeekContent(data) {
    if (!data || !Array.isArray(data.choices) || !data.choices[0]) return "";
    const content = data.choices[0].message && data.choices[0].message.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) =>
          typeof part === "string"
            ? part
            : part && typeof part.text === "string"
              ? part.text
              : "",
        )
        .join("");
    }
    return "";
  }

  function hzieeBuildDeepSeekPayload(model, imageDataUrl, retry = false) {
    const prompt = retry
      ? "这是一张 4 位数字验证码图片，请仔细逐位辨认，忽略干扰线和噪点，从左到右读出四个数字。只输出四个数字，不要输出任何其他文字。"
      : "这是一张 4 位数字验证码图片，忽略干扰线和噪点，从左到右读出四个数字。只输出四个数字，不要输出解释、空格、标点或 Markdown。";
    return {
      model:
        typeof model === "string" && model.trim()
          ? model.trim()
          : "deepseek-flash",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: imageDataUrl, detail: "high" } },
          ],
        },
      ],
      thinking: { type: "disabled" },
      temperature: 0,
      max_tokens: 32,
      stream: false,
    };
  }

  function hzieeIsSupportedCaptchaDataUrl(value) {
    return (
      typeof value === "string" &&
      /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(value)
    );
  }

  function hzieeCaptchaError(message, reason, retryable = false) {
    const error = new Error(message);
    error.reason = reason;
    error.retryable = retryable;
    return error;
  }

  function hzieeCaptchaFailureLabel(reason) {
    return (
      {
        timeout: "识别超时",
        network: "网络异常",
        "rate-limit": "接口繁忙",
        server: "接口暂时不可用",
        auth: "请检查识别配置",
        config: "请检查识别配置",
        "invalid-code": "未返回有效验证码",
        response: "返回内容异常",
        http: "接口请求失败",
      }[reason] || ""
    );
  }

  async function hzieeUpscaleCaptchaDataUrl(imageDataUrl, scale = 3) {
    try {
      if (
        typeof OffscreenCanvas === "function" &&
        typeof createImageBitmap === "function" &&
        typeof atob === "function" &&
        typeof btoa === "function"
      ) {
        const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(
          imageDataUrl,
        );
        if (!match) return imageDataUrl;
        const binary = atob(match[2].replace(/\s+/g, ""));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const bitmap = await createImageBitmap(
          new Blob([bytes], { type: match[1] }),
        );
        const canvas = new OffscreenCanvas(
          bitmap.width * scale,
          bitmap.height * scale,
        );
        const context = canvas.getContext("2d");
        if (!context) return imageDataUrl;
        context.imageSmoothingEnabled = false;
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        if (typeof bitmap.close === "function") bitmap.close();
        const png = await canvas.convertToBlob({ type: "image/png" });
        const out = new Uint8Array(await png.arrayBuffer());
        let text = "";
        for (let i = 0; i < out.length; i += 0x8000) {
          text += String.fromCharCode(...out.subarray(i, i + 0x8000));
        }
        return "data:image/png;base64," + btoa(text);
      }
      if (
        typeof Image === "function" &&
        typeof document !== "undefined" &&
        typeof document.createElement === "function"
      ) {
        return await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            try {
              const canvas = document.createElement("canvas");
              canvas.width = img.width * scale;
              canvas.height = img.height * scale;
              const ctx = canvas.getContext && canvas.getContext("2d");
              if (!ctx || typeof canvas.toDataURL !== "function") {
                resolve(imageDataUrl);
                return;
              }
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
              resolve(canvas.toDataURL("image/png"));
            } catch (e) {
              resolve(imageDataUrl);
            }
          };
          img.onerror = () => resolve(imageDataUrl);
          img.src = imageDataUrl;
        });
      }
    } catch (e) {
      // 不支持放大或转换失败时沿用原图
    }
    return imageDataUrl;
  }

  function hzieeGetGmRequest() {
    if (typeof GM_xmlhttpRequest === "function") return GM_xmlhttpRequest;
    if (typeof GM === "object" && GM && typeof GM.xmlHttpRequest === "function") {
      return GM.xmlHttpRequest.bind(GM);
    }
    return null;
  }

  function hzieeGmPostJson(gmRequest, url, headers, body, timeoutMs, outerSignal) {
    return new Promise((resolve, reject) => {
      hzieeThrowIfAborted(outerSignal);
      let settled = false;
      let handle = null;
      const cleanup = () => {
        if (outerSignal && typeof outerSignal.removeEventListener === "function") {
          outerSignal.removeEventListener("abort", onOuterAbort);
        }
      };
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn(val);
      };
      const onOuterAbort = () => {
        try {
          if (handle && typeof handle.abort === "function") handle.abort();
        } catch (e) {}
        finish(
          reject,
          outerSignal.reason || new Error("已停止自动操作，请在当前页面手动选课"),
        );
      };
      if (outerSignal && typeof outerSignal.addEventListener === "function") {
        outerSignal.addEventListener("abort", onOuterAbort, { once: true });
      }
      try {
        handle = gmRequest({
          method: "POST",
          url,
          headers,
          data: body,
          timeout: timeoutMs,
          onload: (res) => {
            const status = Number(res && res.status) || 0;
            const textVal =
              res && typeof res.responseText === "string" ? res.responseText : "";
            finish(resolve, {
              ok: status >= 200 && status < 300,
              status,
              text: async () => textVal,
            });
          },
          ontimeout: () => {
            finish(
              reject,
              hzieeCaptchaError("连接 DeepSeek 超时：请检查网络后重试", "timeout", true),
            );
          },
          onerror: (err) => {
            const msg =
              err && typeof err.error === "string"
                ? err.error
                : err && err.message
                  ? err.message
                  : "网络请求失败";
            finish(
              reject,
              hzieeCaptchaError("连接 DeepSeek 失败：" + msg, "network", true),
            );
          },
          onabort: () => {
            if (outerSignal && outerSignal.aborted) {
              finish(
                reject,
                outerSignal.reason || new Error("已停止自动操作，请在当前页面手动选课"),
              );
            } else {
              finish(
                reject,
                hzieeCaptchaError("连接 DeepSeek 超时：请检查网络后重试", "timeout", true),
              );
            }
          },
        });
      } catch (error) {
        finish(
          reject,
          hzieeCaptchaError(
            "连接 DeepSeek 失败：" + (error && error.message ? error.message : error),
            "network",
            true,
          ),
        );
      }
    });
  }

  async function hzieeRequestCaptchaCode(
    { apiKey, model, endpoint },
    image,
    retryAttempt,
    outerSignal,
  ) {
    const gmRequest = hzieeGetGmRequest();
    if (!gmRequest && typeof fetch !== "function") {
      throw hzieeCaptchaError("当前环境不支持 fetch 请求", "network", false);
    }
    hzieeThrowIfAborted(outerSignal);
    const targetUrl = endpoint || HZIEE_DEEPSEEK_ENDPOINT;
    const reqHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer " + apiKey,
    };
    const reqBody = JSON.stringify(
      hzieeBuildDeepSeekPayload(model, image, retryAttempt),
    );
    const controller =
      !gmRequest && typeof AbortController === "function"
        ? new AbortController()
        : null;
    let timedOut = false;
    const onOuterAbort = () => {
      if (controller) controller.abort(outerSignal.reason);
    };
    if (controller && outerSignal && typeof outerSignal.addEventListener === "function") {
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }
    const timer = controller
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, hzieeTimings.captchaTimeoutMs)
      : null;
    try {
      let response;
      try {
        if (gmRequest) {
          response = await hzieeGmPostJson(
            gmRequest,
            targetUrl,
            reqHeaders,
            reqBody,
            hzieeTimings.captchaTimeoutMs,
            outerSignal,
          );
        } else {
          response = await fetch(targetUrl, {
            method: "POST",
            headers: reqHeaders,
            body: reqBody,
            signal: controller ? controller.signal : undefined,
          });
        }
      } catch (error) {
        hzieeThrowIfAborted(outerSignal);
        if (error && error.reason) throw error;
        if (timedOut || (controller && controller.signal.aborted)) {
          throw hzieeCaptchaError(
            "连接 DeepSeek 超时：请检查网络后重试",
            "timeout",
            true,
          );
        }
        throw hzieeCaptchaError(
          "连接 DeepSeek 失败：" + (error && error.message ? error.message : error),
          "network",
          true,
        );
      }
      let raw;
      try {
        raw = await response.text();
      } catch (error) {
        hzieeThrowIfAborted(outerSignal);
        if (timedOut || (controller && controller.signal.aborted)) {
          throw hzieeCaptchaError(
            "读取 DeepSeek 响应超时：请检查网络后重试",
            "timeout",
            true,
          );
        }
        throw hzieeCaptchaError(
          "读取 DeepSeek 响应失败：" + (error && error.message ? error.message : error),
          "network",
          true,
        );
      }
      let data = null;
      try {
        data = JSON.parse(raw);
      } catch (e) {}
      if (!response.ok) {
        const status = response.status;
        const reason =
          status === 429
            ? "rate-limit"
            : status === 401 || status === 403
              ? "auth"
              : status >= 500
                ? "server"
                : "http";
        const retryable =
          status === 429 || status >= 500 || status === 408 || status === 425;
        throw hzieeCaptchaError(
          "DeepSeek API 请求失败（HTTP " + status + "）",
          reason,
          retryable,
        );
      }
      if (!data) {
        throw hzieeCaptchaError("DeepSeek 返回了无法解析的响应", "response", true);
      }
      const code = hzieeParseCaptchaCode(hzieeReadDeepSeekContent(data));
      if (!code) {
        throw hzieeCaptchaError("DeepSeek 未返回有效的 4 位验证码", "invalid-code", true);
      }
      return code;
    } finally {
      if (timer) clearTimeout(timer);
      if (controller && outerSignal && typeof outerSignal.removeEventListener === "function") {
        outerSignal.removeEventListener("abort", onOuterAbort);
      }
    }
  }

  async function hzieeRecognizeCaptcha(image, runtimeConfig = null, signal = null) {
    if (!hzieeIsSupportedCaptchaDataUrl(image)) {
      throw hzieeCaptchaError("验证码图片不是受支持的图片 data URL", "config");
    }
    const cfg = runtimeConfig || hzieeConfig;
    const apiKey = typeof cfg.apiKey === "string" ? cfg.apiKey.trim() : "";
    if (!apiKey) {
      throw hzieeCaptchaError(
        "未配置 DeepSeek apiKey；可填写 apiKey 或手动输入验证码",
        "config",
      );
    }
    const model =
      typeof cfg.model === "string" && cfg.model.trim()
        ? cfg.model.trim()
        : "deepseek-flash";
    const endpoint =
      typeof cfg.endpoint === "string" && cfg.endpoint.trim()
        ? cfg.endpoint.trim()
        : HZIEE_DEEPSEEK_ENDPOINT;

    let enlarged;
    let lastError;
    for (let attempt = 0; attempt < HZIEE_CAPTCHA_ATTEMPTS; attempt++) {
      hzieeThrowIfAborted(signal);
      let attemptImage = image;
      if (attempt > 0) {
        if (enlarged === undefined) {
          enlarged = await hzieeUpscaleCaptchaDataUrl(image);
        }
        attemptImage = enlarged;
      }
      try {
        return await hzieeRequestCaptchaCode(
          { apiKey, model, endpoint },
          attemptImage,
          attempt > 0,
          signal,
        );
      } catch (error) {
        hzieeThrowIfAborted(signal);
        lastError = error;
        if (!error || !error.retryable || attempt === HZIEE_CAPTCHA_ATTEMPTS - 1) {
          throw error;
        }
        const delayMs =
          hzieeTimings.captchaRetryDelaysMs[attempt] ??
          hzieeTimings.captchaRetryDelaysMs[
            hzieeTimings.captchaRetryDelaysMs.length - 1
          ] ??
          500;
        await hzieeSleep(delayMs, signal);
      }
    }
    throw lastError;
  }

  function hzieeCheckList(list) {
    if (!Array.isArray(list)) {
      throw new Error("课程清单必须是 JSON 数组");
    }
    const seen = new Set();
    for (let i = 0; i < list.length; i++) {
      const id = list[i];
      if (typeof id !== "string" || !HZIEE_FULL_ID_REGEX.test(id)) {
        throw new Error("第 " + (i + 1) + " 项需要完整选课课号");
      }
      if (id.split(")")[0] !== list[0].split(")")[0]) {
        throw new Error("清单包含不同学期的课程");
      }
      if (seen.has(id)) {
        throw new Error("课号重复 " + id);
      }
      seen.add(id);
    }
    return list;
  }

  function hzieeReadCourseConfig(config) {
    const legacy = Array.isArray(config);
    if (!legacy && !HZIEE_ALL_CATEGORIES.includes(config && config.category)) {
      throw new Error(
        "选课类别 category 请选择 " + HZIEE_ALL_CATEGORIES.join("、"),
      );
    }
    const courses = hzieeCheckList(legacy ? config : config.courses);
    if (courses.length > 3) {
      throw new Error("同一类别最多填写三个志愿");
    }
    return { category: legacy ? "" : config.category, courses };
  }

  function hzieeReadCourseItems(config) {
    if (!config || typeof config !== "object" || !Object.prototype.hasOwnProperty.call(config, "items")) {
      return null;
    }
    const items = config.items;
    if (
      !Array.isArray(items) ||
      !items.length ||
      "category" in config ||
      "courses" in config
    ) {
      throw new Error("独立课程清单请单独填写非空的 items 数组");
    }
    const groups = items.map((item) => {
      const alternatives =
        item && item.alternatives !== undefined ? item.alternatives : [];
      if (!Array.isArray(alternatives)) {
        throw new Error("备选志愿 alternatives 必须是数组");
      }
      const choices = [item, ...alternatives];
      for (const choice of choices) {
        if (typeof (choice && choice.name) !== "string" || !choice.name.trim()) {
          throw new Error("请填写课程名称");
        }
        if (choice.category !== undefined && choice.category !== item.category) {
          throw new Error("志愿类别不一致");
        }
      }
      const group = hzieeReadCourseConfig({
        category: item.category,
        courses: choices.map((choice) => choice.id),
      });
      return {
        ...group,
        id: item.id,
        name: choices.map((choice) => choice.name).join(" → "),
        choices: choices.map((choice, idx) => ({
          index: idx,
          label: hzieePreferenceLabel(idx),
          name: choice.name.trim(),
          id: choice.id,
          category: item.category,
        })),
      };
    });
    hzieeCheckList(groups.flatMap((group) => group.courses));
    return groups.sort(
      (a, b) =>
        HZIEE_ITEM_CATEGORY_ORDER.indexOf(a.category) -
        HZIEE_ITEM_CATEGORY_ORDER.indexOf(b.category),
    );
  }

  function hzieeBuildPlan(config) {
    if (config === null || config === undefined) return null;
    const items = hzieeReadCourseItems(config);
    if (items) {
      const groups = items.map((item, idx) => ({
        index: idx,
        category: item.category,
        name: item.name,
        courses: item.courses.slice(),
        choices: Array.isArray(item.choices)
          ? item.choices.map((c) => ({ ...c }))
          : item.courses.map((id, cIdx) => ({
              index: cIdx,
              label: hzieePreferenceLabel(cIdx),
              name: "",
              id,
              category: item.category,
            })),
      }));
      const totalChoices = groups.reduce((sum, g) => sum + g.choices.length, 0);
      return {
        kind: "items",
        groups,
        totalGroups: groups.length,
        totalChoices,
        backupCount: Math.max(0, totalChoices - groups.length),
      };
    }
    const single = hzieeReadCourseConfig(config);
    const choices = single.courses.map((id, idx) => ({
      index: idx,
      label: hzieePreferenceLabel(idx),
      name: "",
      id,
      category: single.category,
    }));
    const groups = choices.length
      ? [
          {
            index: 0,
            category: single.category || "当前页",
            name: single.category || "当前页志愿",
            courses: single.courses.slice(),
            choices,
          },
        ]
      : [];
    return {
      kind: "single",
      groups,
      totalGroups: groups.length,
      totalChoices: choices.length,
      backupCount: Math.max(0, choices.length - (groups.length ? 1 : 0)),
    };
  }

  function hzieeIsPluginSettingsConfig(parsed) {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    if ("items" in parsed || "courses" in parsed || "category" in parsed) {
      return false;
    }
    return "apiKey" in parsed || "model" in parsed;
  }

  function hzieeSaveStoredCourseConfig(config) {
    try {
      if (typeof localStorage === "undefined" || !localStorage) return;
      if (config === null || config === undefined) {
        localStorage.removeItem(HZIEE_CONFIG_STORAGE_KEY);
      } else {
        localStorage.setItem(HZIEE_CONFIG_STORAGE_KEY, JSON.stringify(config));
      }
    } catch (e) {
      // 忽略无存储权限/沙盒异常
    }
  }

  function hzieeResetChoiceStatuses(config) {
    hzieeChoiceStatuses.clear();
    if (config === null || config === undefined) return;
    try {
      const plan = hzieeBuildPlan(config);
      if (!plan) return;
      for (const group of plan.groups) {
        for (const choice of group.choices) {
          hzieeChoiceStatuses.set(choice.id, {
            status: "待查找",
            remaining: null,
            name: choice.name || "",
          });
        }
      }
    } catch (e) {
      // 忽略无效清单
    }
  }

  function hzieeMarkChoiceStatus(id, status, row = null) {
    if (!id) return;
    const prev = hzieeChoiceStatuses.get(id) || {
      status: "待查找",
      remaining: null,
      name: "",
    };
    const next = {
      status,
      remaining:
        row && Number.isSafeInteger(row.remaining) && row.remaining >= 0
          ? row.remaining
          : prev.remaining,
      name: (row && row.name) || prev.name || "",
    };
    hzieeChoiceStatuses.set(id, next);
    if (typeof syncHzieePanelState === "function") {
      syncHzieePanelState();
    }
    if (
      TARGET_COURSES.length === 0 &&
      hzieeCourseConfig !== null &&
      typeof updateCourseList === "function"
    ) {
      updateCourseList();
    }
  }

  function hzieeUpdateScannedChoiceStatuses(list, found, start, complete) {
    if (!Array.isArray(list) || !list.length) return;
    let changed = false;
    for (let idx = 0; idx < list.length; idx++) {
      const id = list[idx];
      const matches = found.filter((row) => row.id === id);
      const row = matches[0];
      const prev = hzieeChoiceStatuses.get(id) || {
        status: "待查找",
        remaining: null,
        name: "",
      };
      let status = prev.status;
      let remaining = prev.remaining;
      let name = prev.name;
      if (matches.length > 1) {
        status = "课号重复";
        remaining = null;
      } else if (!row && complete) {
        status = "未找到";
        remaining = null;
      } else if (row) {
        name = row.name || name;
        remaining =
          Number.isSafeInteger(row.remaining) && row.remaining >= 0
            ? row.remaining
            : null;
        if (row.status === "已选") status = "已选";
        else if (prev.status === "已拒选") status = "已拒选";
        else if (!hzieeAvailable(row)) status = row.remaining === 0 ? "已满" : "不可选";
        else status = idx < start ? "已跳过" : "可选";
      }
      if (
        status !== prev.status ||
        remaining !== prev.remaining ||
        name !== prev.name
      ) {
        hzieeChoiceStatuses.set(id, { status, remaining, name });
        changed = true;
      }
    }
    if (changed) {
      if (typeof syncHzieePanelState === "function") {
        syncHzieePanelState();
      }
      if (
        TARGET_COURSES.length === 0 &&
        hzieeCourseConfig !== null &&
        typeof updateCourseList === "function"
      ) {
        updateCourseList();
      }
    }
  }

  function hzieeApplyCourseConfig(config, options = {}) {
    if (config === null || config === undefined || config === "") {
      hzieeCourseConfig = null;
      hzieeSelectedItemIndex = -1;
      hzieeChoiceStatuses.clear();
      hzieeSaveStoredCourseConfig(null);
      if (typeof syncHzieePanelState === "function") syncHzieePanelState();
      if (typeof updateCourseList === "function") updateCourseList();
      return null;
    }
    const parsed = typeof config === "string" ? JSON.parse(config) : config;
    const plan = hzieeBuildPlan(parsed);
    hzieeCourseConfig = parsed;
    hzieeSelectedItemIndex = -1;
    hzieeResetChoiceStatuses(parsed);
    hzieeSaveStoredCourseConfig(parsed);
    if (
      options &&
      options.autoSwitchMode &&
      hzieeModeOverride === "auto" &&
      hzieeDetectAdapterMode() !== "hziee"
    ) {
      hzieeModeOverride = "hziee";
    }
    if (typeof syncHzieePanelState === "function") syncHzieePanelState();
    if (typeof updateCourseList === "function") updateCourseList();
    return plan;
  }

  function hzieeImportPluginJson(rawOrObj, options = {}) {
    let parsed;
    if (typeof rawOrObj === "string") {
      const text = rawOrObj.trim();
      if (!text) {
        throw new Error("JSON 内容为空");
      }
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        throw new Error("不是有效的 JSON 格式");
      }
    } else {
      parsed = rawOrObj;
    }
    if (hzieeIsPluginSettingsConfig(parsed)) {
      if (typeof parsed.apiKey === "string") {
        hzieeConfig.apiKey = parsed.apiKey.trim();
      }
      if (typeof parsed.model === "string" && parsed.model.trim()) {
        hzieeConfig.model = parsed.model.trim();
      }
      if (typeof syncHzieePanelState === "function") syncHzieePanelState();
      return {
        kind: "config",
        hasApiKey: Boolean(hzieeConfig.apiKey),
        model: hzieeConfig.model,
      };
    }
    const plan = hzieeApplyCourseConfig(parsed, options);
    return {
      kind: plan.kind,
      plan,
    };
  }

  function hzieeLoadStoredCourseConfig() {
    try {
      if (typeof localStorage === "undefined" || !localStorage) return;
      const raw = localStorage.getItem(HZIEE_CONFIG_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      hzieeBuildPlan(parsed);
      hzieeCourseConfig = parsed;
      hzieeResetChoiceStatuses(parsed);
    } catch (e) {
      // 忽略损坏的本地缓存
    }
  }
  hzieeLoadStoredCourseConfig();

  function hzieeCategoryRoute(category) {
    return category === "本专业选课"
      ? "major"
      : category === "体育课选课"
        ? "pe"
        : "public";
  }

  function hzieePreferenceLabel(index) {
    return ["第一志愿", "第二志愿", "第三志愿"][index] || `第${index + 1}志愿`;
  }

  function hzieeOne(selector) {
    const elements = document.querySelectorAll(selector);
    if (elements.length !== 1) {
      throw new Error("页面控件缺失或重复 " + selector);
    }
    return elements[0];
  }

  function hzieePublicTabElements() {
    return document.querySelectorAll(
      '[role="tab"], .el-tabs__item, .tab-item, .course-tab, .tab',
    );
  }

  function hzieePublicTabs() {
    const tabs = new Map();
    const active = [];
    for (const tab of hzieePublicTabElements()) {
      const label = (tab.textContent || "").trim();
      if (!HZIEE_PUBLIC_CATEGORIES.includes(label)) continue;
      if (tabs.has(label)) {
        throw new Error("公选课标签重复，请检查页面");
      }
      tabs.set(label, tab);
      if (
        typeof tab.matches === "function" &&
        tab.matches('[aria-selected="true"], .is-active, .active')
      ) {
        active.push(label);
      }
    }
    if (active.length !== 1) {
      throw new Error("无法确认当前公选课标签，请检查页面");
    }
    return { tabs, current: active[0] };
  }

  function hzieeTableLoading() {
    const masks = Array.from(document.querySelectorAll(".el-loading-mask"));
    return masks.some((mask) => {
      if (typeof getComputedStyle === "function") {
        return getComputedStyle(mask).display !== "none";
      }
      return !(mask.style && mask.style.display === "none");
    });
  }

  async function hzieeWaitForTable(before, signal, ready) {
    for (let i = 0; i < hzieeTimings.tableMaxTicks; i++) {
      await hzieeSleep(hzieeTimings.tickMs, signal);
      hzieeThrowIfAborted(signal);
      const first = document.querySelector(
        "table.el-table__body input[type=radio]",
      );
      if (first && first.value !== before && !hzieeTableLoading() && ready()) {
        return;
      }
    }
    throw new Error("等待课程表更新超时，请检查页面");
  }

  async function hzieeFindCourseMenu(url, label, signal) {
    const selector = 'a[href], [role="menuitem"], .el-menu-item, .menu-item, button';
    for (let i = 0; i < hzieeTimings.menuMaxTicks; i++) {
      hzieeThrowIfAborted(signal);
      const targets = new Set();
      for (const node of document.querySelectorAll(selector)) {
        const link =
          (typeof node.closest === "function" && node.closest("a[href]")) ||
          (typeof node.querySelector === "function" &&
            node.querySelector("a[href]"));
        if (
          link
            ? link.href !== url || (link.target && link.target !== "_self")
            : (node.textContent || "").trim() !== label
        ) {
          continue;
        }
        const target = link || node;
        const isDisabled =
          typeof target.closest === "function" &&
          Boolean(
            target.closest(
              ':disabled, [hidden], [aria-disabled="true"], .is-disabled',
            ),
          );
        if (!isDisabled) {
          targets.add(target);
        }
      }
      if (targets.size > 1) {
        throw new Error("菜单「" + label + "」重复，请手动检查");
      }
      if (targets.size === 1) {
        return Array.from(targets)[0];
      }
      await hzieeSleep(hzieeTimings.tickMs, signal);
    }
    throw new Error("找不到可用的菜单「" + label + "」，请手动检查");
  }

  async function hzieeOpenCourseMenu(category, signal) {
    const route = hzieeCategoryRoute(category);
    const url = new URL("/selection/student/course-selection/" + route, location.href).href;
    const label = route === "public" ? "公选课选课" : category;
    const ready = () =>
      location.href === url &&
      Boolean(document.querySelector(".course-action-bar")) &&
      (route !== "public" ||
        Array.from(hzieePublicTabElements()).some((tab) =>
          HZIEE_PUBLIC_CATEGORIES.includes((tab.textContent || "").trim()),
        ));
    const firstId = () => {
      const radio = document.querySelector(
        "table.el-table__body input[type=radio]",
      );
      return radio ? radio.value : undefined;
    };
    if (location.href === url) {
      if (!firstId() || hzieeTableLoading() || !ready()) {
        await hzieeWaitForTable(undefined, signal, ready);
      }
      return;
    }
    const menu = await hzieeFindCourseMenu(url, label, signal);
    hzieeThrowIfAborted(signal);
    const before = firstId();
    log("切换到「" + label + "」", "info");
    hzieeExpectedUrl = url;
    const preventReload = (event) => {
      if (
        event &&
        event.target === menu &&
        typeof menu.matches === "function" &&
        menu.matches("a[href]") &&
        typeof event.preventDefault === "function"
      ) {
        event.preventDefault();
      }
    };
    try {
      if (typeof window.addEventListener === "function") {
        window.addEventListener("click", preventReload, { once: true });
      }
      menu.click();
      await hzieeWaitForTable(before, signal, ready);
    } finally {
      if (typeof window.removeEventListener === "function") {
        window.removeEventListener("click", preventReload);
      }
      hzieeExpectedUrl = null;
    }
  }

  async function hzieeSelectCategory(category, signal) {
    if (!category) return;
    const route = hzieeCategoryRoute(category);
    if (!location.pathname.endsWith("/" + route)) {
      throw new Error(
        "请先打开「" + (route === "public" ? "公选课选课" : category) + "」页面",
      );
    }
    if (route !== "public") return;
    if (hzieeTableLoading()) {
      throw new Error("课程表正在加载，请稍后再试");
    }
    const { tabs, current } = hzieePublicTabs();
    if (current === category) return;
    const tab = tabs.get(category);
    const tabDisabled =
      !tab ||
      (typeof tab.matches === "function" &&
        tab.matches(':disabled, [aria-disabled="true"], .is-disabled'));
    if (tabDisabled) {
      throw new Error("找不到可用的公选课标签「" + category + "」");
    }
    hzieePendingCourse = null;
    const radio = document.querySelector("table.el-table__body input[type=radio]");
    const before = radio ? radio.value : undefined;
    log("切换到「" + category + "」", "info");
    tab.click();
    await hzieeWaitForTable(before, signal, () => hzieePublicTabs().current === category);
  }

  function hzieeCurrentPage() {
    const n = Number(hzieeOne(".el-pager .is-active").textContent);
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new Error("无法确认页码");
    }
    return n;
  }

  function hzieeReadCourses() {
    const page = hzieeCurrentPage();
    const headerRow = hzieeOne("table.el-table__header tr");
    const headers = Array.from(headerRow.cells || headerRow.querySelectorAll("th, td")).map(
      (cell) => (cell.textContent || "").trim(),
    );
    const body = hzieeOne("table.el-table__body");
    const rows = Array.from(body.rows || body.querySelectorAll("tr"));
    if (!rows.length) {
      throw new Error("没有可核对的课程，请检查筛选条件");
    }
    return rows.map((row) => {
      const cells = Array.from(row.cells || row.querySelectorAll("td"));
      const value = (name) => {
        const idx = headers.indexOf(name);
        const cell = idx >= 0 ? cells[idx] : null;
        if (!cell) throw new Error("缺少列 " + name);
        return (cell.textContent || "").trim();
      };
      const id = value("选课课号");
      const radio = row.querySelector("input[type=radio]");
      if (!id || !radio || radio.value !== id) {
        throw new Error("表格与单选按钮的课号不一致");
      }
      const name = value("课程名称");
      const remaining = value("余量");
      const detail = [name, value("授课教师"), value("上课时间"), id].join("\n");
      return {
        id,
        page,
        name,
        detail,
        radio,
        disabled: Boolean(radio.disabled),
        status: value("选课状态"),
        remaining: remaining === "" ? NaN : Number(remaining),
      };
    });
  }

  function hzieeCourseById(id, offerings) {
    const matches = offerings.filter((row) => row.id === id);
    if (!matches.length) throw new Error("表格中缺少课号 " + id);
    if (matches.length !== 1) throw new Error("表格中课号不唯一 " + id);
    return matches[0];
  }

  function hzieeAvailable(row) {
    return (
      row.status === "未选" &&
      row.disabled === false &&
      Number.isSafeInteger(row.remaining) &&
      row.remaining > 0
    );
  }

  function hzieeFirstAvailable(list, offerings, start = 0) {
    const targets = hzieeCheckList(list).map((id) => hzieeCourseById(id, offerings));
    if (targets.some((row) => row.status === "已选")) return;
    return targets.slice(start).find(hzieeAvailable);
  }

  function hzieeVerifyPageContext({ url, term, category }) {
    if (
      location.href !== url ||
      !(hzieeOne(".course-action-bar").textContent || "").includes(term)
    ) {
      throw new Error("页面或学期已改变");
    }
    if (
      HZIEE_PUBLIC_CATEGORIES.includes(category) &&
      hzieePublicTabs().current !== category
    ) {
      throw new Error("公选课类别已变化，请重新核对课程");
    }
  }

  function hzieeVerifyPage(target) {
    hzieeVerifyPageContext(target);
    if (hzieeTableLoading()) {
      throw new Error("课程表正在加载，请稍后再试");
    }
  }

  async function hzieeStepPage(direction, context) {
    const original = hzieeCurrentPage();
    const before = hzieeReadCourses()[0].id;
    const button = hzieeOne(
      direction > 0 ? ".el-pagination .btn-next" : ".el-pagination .btn-prev",
    );
    if (button.disabled) {
      throw new Error("无法切换页码，请检查筛选条件");
    }
    log("正在切换到第 " + (original + direction) + " 页", "info");
    button.click();
    await hzieeWaitForTable(before, context.signal, () => {
      hzieeVerifyPage(context);
      return hzieeCurrentPage() === original + direction;
    });
  }

  async function hzieeFindCourse(list, context, start) {
    while (hzieeCurrentPage() > 1) {
      await hzieeStepPage(-1, context);
    }
    const found = [];
    while (true) {
      found.push(...hzieeReadCourses().filter((row) => list.includes(row.id)));
      const complete =
        list.every((id) => found.some((row) => row.id === id)) ||
        hzieeOne(".el-pagination .btn-next").disabled;
      hzieeUpdateScannedChoiceStatuses(list, found, start, complete);
      if (complete) break;
      await hzieeStepPage(1, context);
    }
    const target = hzieeFirstAvailable(list, found, start);
    if (!target) {
      return { selected: found.find((row) => row.status === "已选") };
    }
    while (hzieeCurrentPage() > target.page) {
      await hzieeStepPage(-1, context);
    }
    return { match: target };
  }

  function hzieeInspectTarget(target, { requireChecked = false } = {}) {
    hzieeVerifyPageContext(target);
    if (hzieeTableLoading()) {
      return {
        transient: true,
        reason: "loading",
        error: "课程表正在加载，请稍后再试",
      };
    }
    const page = hzieeCurrentPage();
    if (page !== target.page) {
      throw new Error(
        "提交前复核时页码已变化（当前第 " +
          page +
          " 页，目标在第 " +
          target.page +
          " 页）",
      );
    }
    const bodies = document.querySelectorAll("table.el-table__body");
    if (bodies.length > 1) {
      throw new Error("页面控件缺失或重复 table.el-table__body");
    }
    const bodyRows = bodies[0]
      ? Array.from(bodies[0].rows || bodies[0].querySelectorAll("tr"))
      : [];
    if (!bodies.length || !bodyRows.length) {
      return {
        transient: true,
        reason: "empty",
        error: "提交前复核时第 " + page + " 页没有可核对的课程，请检查页面",
      };
    }
    const rows = hzieeReadCourses();
    const selected = rows.find(
      (row) => target.list.includes(row.id) && row.status === "已选",
    );
    if (selected) {
      selectedCourses.add(selected.id);
      activeCourses.delete(selected.id);
      throw new Error("清单中有课程已选，请核实结果");
    }
    const matches = rows.filter((row) => row.id === target.id);
    if (!matches.length) {
      return {
        transient: true,
        reason: "missing",
        error: "提交前复核时第 " + page + " 页表格中缺少课号 " + target.id,
      };
    }
    if (matches.length !== 1) {
      throw new Error("表格中课号不唯一 " + target.id);
    }
    const row = matches[0];
    if (row.detail !== target.detail || row.page !== target.page) {
      throw new Error("目标教学班已变化");
    }
    if (!hzieeAvailable(row)) {
      log(target.label + "已不可选", "warning", target.id);
      return { transient: false, row: null };
    }
    if (requireChecked && !row.radio.checked) {
      throw new Error("目标课程勾选状态已变化，请核对后手动选课");
    }
    return { transient: false, row };
  }

  function hzieeVerifyTarget(target, options) {
    const result = hzieeInspectTarget(target, options);
    if (result.transient) {
      throw new Error(result.error);
    }
    return result.row;
  }

  async function hzieeWaitForTarget(
    target,
    signal,
    { requireChecked = false, timeoutMs = hzieeTimings.targetTimeoutMs } = {},
  ) {
    const deadline = Date.now() + timeoutMs;
    let waiting = false;
    while (true) {
      hzieeThrowIfAborted(signal);
      const result = hzieeInspectTarget(target, { requireChecked });
      if (!result.transient) return result.row;
      if (Date.now() >= deadline) {
        if (result.reason === "loading") {
          throw new Error(
            "提交前复核时课程表仍在加载，已停止提交，请核对页面后手动选课",
          );
        }
        if (result.reason === "empty") {
          throw new Error(
            "提交前复核时第 " + target.page + " 页表格持续为空，已停止提交",
          );
        }
        throw new Error(
          "提交前复核时第 " + target.page + " 页表格持续缺少课号 " + target.id,
        );
      }
      if (!waiting) {
        waiting = true;
        const detail =
          result.reason === "loading"
            ? "提交前复核：课程表正在加载，等待恢复"
            : "提交前复核：第 " + target.page + " 页表格暂缺目标课号，等待恢复";
        log(target.label + detail, "info", target.id);
      }
      await hzieeSleep(hzieeTimings.tickMs, signal);
    }
  }

  function hzieeCaptchaInput() {
    return hzieeOne('.course-action-bar input[placeholder="验证码"]');
  }

  function hzieeCaptchaImageSource() {
    const images = document.querySelectorAll(".course-action-bar img.captcha-image");
    if (images.length > 1) {
      throw new Error("页面验证码图片重复");
    }
    if (!images.length) return "";
    return images[0].getAttribute("src") || "";
  }

  async function hzieeWaitForCaptchaImage(signal) {
    for (let i = 0; i < hzieeTimings.captchaMaxTicks; i++) {
      hzieeThrowIfAborted(signal);
      const images = document.querySelectorAll(
        ".course-action-bar img.captcha-image",
      );
      if (images.length > 1) {
        throw new Error("页面验证码图片重复");
      }
      const image = images[0];
      const src = image ? image.getAttribute("src") || "" : "";
      if (hzieeIsSupportedCaptchaDataUrl(src)) {
        return { image, src };
      }
      if (!image && i % 10 === 0) {
        const placeholders = document.querySelectorAll(
          ".course-action-bar .captcha-placeholder",
        );
        if (placeholders.length === 1 && !placeholders[0].disabled) {
          placeholders[0].click();
        }
      }
      await hzieeSleep(hzieeTimings.tickMs, signal);
    }
    throw new Error("等待验证码图片加载超时，请点击验证码位置刷新后重试");
  }

  function hzieeFillCaptchaInput(input, code) {
    const proto =
      typeof HTMLInputElement !== "undefined" ? HTMLInputElement.prototype : null;
    const desc = proto && Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && typeof desc.set === "function") {
      try {
        desc.set.call(input, code);
      } catch (e) {
        input.value = code;
      }
    } else {
      input.value = code;
    }
    if (typeof input.dispatchEvent === "function" && typeof Event === "function") {
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function hzieeSubmitCourse(target) {
    const row = hzieeVerifyTarget(target);
    if (!row) {
      throw new Error("目标教学班已无法选择");
    }
    const button = hzieeOne(".course-action-bar button.select-course-button");
    const captcha = hzieeCaptchaInput();
    if (
      !row.radio.checked ||
      !String(captcha.value || "").trim() ||
      button.disabled ||
      (button.textContent || "").trim() !== "选定课程" ||
      hzieeSubmitted
    ) {
      throw new Error("请核对勾选状态、验证码和选定课程按钮");
    }
    hzieeSubmitted = true;
    button.click();
    hzieeMarkChoiceStatus(target.id, "待核实", row);
    return (
      target.label +
      "已点击一次“选定课程”。请查看系统提示并到“已选课程”核实结果。"
    );
  }

  function hzieeResultMessages() {
    return Array.from(
      document.querySelectorAll('.el-message, .el-notification, [role="alert"]'),
    );
  }

  function hzieeIsCourseRejection(message) {
    if (
      typeof message.closest === "function" &&
      message.closest(
        '[hidden], [aria-hidden="true"], .el-message--success, .el-notification--success',
      )
    ) {
      return false;
    }
    if (typeof getComputedStyle === "function") {
      const style = getComputedStyle(message);
      if (style.display === "none" || style.visibility === "hidden") {
        return false;
      }
    }
    const content =
      (typeof message.querySelector === "function" &&
        message.querySelector(
          ".el-message__content, .el-notification__content",
        )) ||
      message;
    const reason = (content.textContent || "")
      .replace(/\s/g, "")
      .replace(/^(选课失败|未选上)[：:,，！!]?/, "")
      .replace(/^[该本]?(课程|教学班|班级)/, "")
      .replace(/[。！!]$/, "");
    return [
      "名额不足",
      "剩余名额不足",
      "余量不足",
      "名额已满",
      "人数已满",
      "已满员",
      "已满",
      "上课时间冲突",
      "时间冲突",
    ].includes(reason);
  }

  async function hzieeWaitForCourseResult(previous, target, signal) {
    const deadline = Date.now() + hzieeTimings.resultTimeoutMs;
    let rejection = null;
    while (Date.now() < deadline) {
      await hzieeSleep(hzieeTimings.tickMs, signal);
      hzieeThrowIfAborted(signal);
      if (Date.now() > deadline) return;
      const messages = hzieeResultMessages().filter((node) => !previous.has(node));
      if (messages.length > 1) return;
      if (messages.length) {
        if (rejection && rejection !== messages[0]) return;
        if (hzieeIsCourseRejection(messages[0])) {
          rejection = messages[0];
        } else if (
          !target.independent ||
          !(
            typeof messages[0].matches === "function" &&
            messages[0].matches(".el-message--success, .el-notification--success")
          )
        ) {
          return;
        }
      }
      if (hzieeTableLoading()) continue;
      hzieeVerifyPage(target);
      if (target.independent) {
        const rows = hzieeReadCourses().filter((row) => row.id === target.id);
        if (rows.length > 1) return;
        if (rows[0] && rows[0].status === "已选") {
          return rejection ? undefined : "已选";
        }
      }
      if (rejection) return "已拒选";
    }
  }

  async function hzieeTryPreference(target, solveCaptcha, signal) {
    const row = hzieeVerifyTarget(target);
    if (!row) return;
    const state = initCourseState(target.id);
    state.selecting = true;
    try {
      if (!row.radio.checked) {
        row.radio.click();
        await hzieeSleep(hzieeTimings.tickMs, signal);
        const checked = await hzieeWaitForTarget(target, signal);
        if (!checked) return;
        if (!checked.radio.checked) {
          throw new Error("未能勾选目标课程");
        }
      }
      hzieePendingCourse = target;
      const detail = [target.label, target.category, target.detail]
        .filter(Boolean)
        .join("\n");
      const captcha = hzieeCaptchaInput();
      let recognizedSrc = "";
      if (!String(captcha.value || "").trim()) {
        const hasSolver =
          typeof solveCaptcha === "function" ||
          Boolean(String(hzieeConfig.apiKey || "").trim());
        if (!hasSolver) {
          if (typeof captcha.focus === "function") captcha.focus();
          return (
            "已勾选，尚未提交。请手动填写验证码并在页面选课。\n" + detail
          );
        }
        log("正在加载并识别验证码", "info", target.id);
        const { src } = await hzieeWaitForCaptchaImage(signal);
        hzieeVerifyPageContext(target);
        let code = "";
        try {
          const resolver =
            typeof solveCaptcha === "function"
              ? () => solveCaptcha(src, signal)
              : () => hzieeRecognizeCaptcha(src, hzieeConfig, signal);
          const stopped = new Promise((_, reject) => {
            if (signal && typeof signal.addEventListener === "function") {
              signal.addEventListener(
                "abort",
                () => reject(signal.reason || new Error("已停止自动操作")),
                { once: true },
              );
            }
          });
          code = hzieeParseCaptchaCode(
            await Promise.race([Promise.resolve().then(resolver), stopped]),
          );
        } catch (error) {
          hzieeThrowIfAborted(signal);
          if (typeof captcha.focus === "function") captcha.focus();
          const label = hzieeCaptchaFailureLabel(error && error.reason);
          const failure = new Error(
            "识别验证码失败" +
              (label ? "（" + label + "）" : "") +
              "，请手动填写验证码并在页面选课",
          );
          failure.reason = error && error.reason ? error.reason : "";
          throw failure;
        }
        hzieeThrowIfAborted(signal);
        if (!code) {
          if (typeof captcha.focus === "function") captcha.focus();
          throw new Error(
            "识别验证码失败（未返回有效验证码），请手动填写验证码并在页面选课",
          );
        }
        const current = await hzieeWaitForCaptchaImage(signal);
        hzieeVerifyPageContext(target);
        if (current.src !== src) {
          throw new Error("验证码图片已更新，请在当前页面手动选课");
        }
        if (!String(captcha.value || "").trim()) {
          hzieeFillCaptchaInput(captcha, code);
        }
        if (!String(captcha.value || "").trim()) {
          throw new Error("未能填入验证码，请手动填写并在页面选课");
        }
        recognizedSrc = src;
      }
      hzieeThrowIfAborted(signal);
      const currentRow = await hzieeWaitForTarget(target, signal, {
        requireChecked: true,
      });
      if (!currentRow) return;
      const liveCaptcha = hzieeCaptchaInput();
      if (recognizedSrc && hzieeCaptchaImageSource() !== recognizedSrc) {
        if (typeof liveCaptcha.focus === "function") liveCaptcha.focus();
        throw new Error("验证码图片已更新，请在当前页面手动选课");
      }
      if (!String(liveCaptcha.value || "").trim()) {
        if (typeof liveCaptcha.focus === "function") liveCaptcha.focus();
        throw new Error("验证码已清空，请手动填写并在页面选课");
      }
      hzieeThrowIfAborted(signal);
      if (!hzieeVerifyTarget(target, { requireChecked: true })) return;
      const previous = new Set(hzieeResultMessages());
      const title = hzieeSubmitCourse(target);
      const start = target.index + 1;
      if (!target.independent && start === target.list.length) {
        return title;
      }
      log(target.label + "已点击“选定课程”，等待系统提示", "info", target.id);
      const outcome = await hzieeWaitForCourseResult(previous, target, signal);
      if (!outcome) return title;
      if (target.independent) {
        log(target.label + " " + outcome, outcome === "已选" ? "success" : "warning", target.id);
        hzieeMarkChoiceStatus(target.id, outcome);
        hzieeSubmitted = false;
        if (outcome === "已选") {
          state.success = true;
          selectedCourses.add(target.id);
          activeCourses.delete(target.id);
          return outcome;
        }
        return;
      }
      log(target.label + "收到明确拒选提示，继续查找后续志愿", "warning", target.id);
      hzieeMarkChoiceStatus(target.id, "已拒选");
      const rejected =
        hzieeProgress && hzieeProgress.key === target.key
          ? hzieeProgress.rejected
          : [];
      hzieeProgress = {
        key: target.key,
        start,
        rejected: [...rejected, target.id],
      };
      hzieeSubmitted = false;
    } finally {
      state.selecting = false;
    }
  }

  async function hzieeSelectIndependentCourses(items, solveCaptcha, signal) {
    if (hzieeSubmitted) {
      return "当前页面已尝试提交，请核实结果";
    }
    for (let i = 0; i < items.length; i++) {
      const { category, id, name, courses: list } = items[i];
      hzieeThrowIfAborted(signal);
      if (!hzieeIsSelectionAppUrl(location.href) && hzieeDetectAdapterMode() !== "hziee") {
        throw new Error("请先打开选课页面");
      }
      const label = "第 " + (i + 1) + "/" + items.length + " 门";
      log(label + " · " + category + " · " + name, "info");
      hzieePendingCourse = null;
      await hzieeOpenCourseMenu(category, signal);
      hzieeThrowIfAborted(signal);
      const context = {
        url: location.href,
        term: id.slice(1, id.indexOf(")")),
        category,
        list,
        signal,
      };
      await hzieeSelectCategory(category, signal);
      hzieeThrowIfAborted(signal);
      let start = 0;
      while (start < list.length) {
        hzieeVerifyPage(context);
        const { match, selected } = await hzieeFindCourse(list, context, start);
        hzieeThrowIfAborted(signal);
        if (!match) {
          if (selected) {
            hzieeMarkChoiceStatus(selected.id, "已选", selected);
            selectedCourses.add(selected.id);
            activeCourses.delete(selected.id);
          }
          log(
            selected ? selected.name + "已选，跳过" : name + "当前不可选，跳过",
            selected ? "success" : "warning",
          );
          break;
        }
        const index = list.indexOf(match.id);
        const choiceMeta = Array.isArray(items[i].choices) ? items[i].choices[index] : null;
        if (list.length > 1 && index > start) {
          log(
            label +
              " · 跳过 " +
              (index - start) +
              " 个不可选志愿，尝试" +
              hzieePreferenceLabel(index) +
              "（" +
              ((choiceMeta && choiceMeta.name) || match.name) +
              "）",
            "info",
            match.id,
          );
        }
        const target = {
          ...context,
          id: match.id,
          index,
          independent: true,
          page: match.page,
          detail: match.detail,
          label:
            list.length > 1
              ? label + " · " + hzieePreferenceLabel(index)
              : label,
        };
        const result = await hzieeTryPreference(target, solveCaptcha, signal);
        if (result === "已选") break;
        if (result) return result;
        start = index + 1;
        if (start < list.length) {
          const nextMeta = Array.isArray(items[i].choices) ? items[i].choices[start] : null;
          log(
            label +
              " · " +
              hzieePreferenceLabel(index) +
              "已拒选，自动顺延至" +
              hzieePreferenceLabel(start) +
              (nextMeta && nextMeta.name ? "（" + nextMeta.name + "）" : ""),
            "info",
            list[start],
          );
        }
        hzieePendingCourse = null;
      }
    }
    return "已核对 " + items.length + " 门课程，请查看日志和已选课程";
  }

  async function hzieeRunSelection(config, solveCaptcha, signal) {
    const { category, courses: list } = hzieeReadCourseConfig(config);
    const url = location.href;
    const key = JSON.stringify([url, category, list]);
    const progress = hzieeProgress && hzieeProgress.key === key ? hzieeProgress : null;
    if (!list.length) {
      return "清单为空，请添加完整选课课号或导入 HZIEE 清单";
    }
    if (hzieeSubmitted) {
      return "当前页面已尝试提交，请核实结果。若未选上，请先重置待核实状态或在当前页面手动选课。";
    }
    const term = list[0].slice(1, list[0].indexOf(")"));
    if (!(hzieeOne(".course-action-bar").textContent || "").includes(term)) {
      throw new Error("清单学期与页面不符");
    }
    const context = { url, term, category, key, list };
    log((category || "当前类别") + "，查找 " + list.length + " 个志愿", "info");
    await hzieeSelectCategory(category, signal);
    let start = progress ? progress.start : 0;
    while (start < list.length) {
      hzieeThrowIfAborted(signal);
      hzieeVerifyPage(context);
      const { match, selected } = await hzieeFindCourse(
        list,
        { ...context, signal },
        start,
      );
      hzieeThrowIfAborted(signal);
      if (selected) {
        selectedCourses.add(selected.id);
        activeCourses.delete(selected.id);
        return "已选 " + selected.id + "，停止顺延";
      }
      if (!match) {
        return "剩余志愿没有余量充足且可选的教学班";
      }
      const index = list.indexOf(match.id);
      const label = hzieePreferenceLabel(index);
      if (index > start) {
        log("跳过 " + (index - start) + " 个不可选志愿", "info");
      }
      log(label + "，" + match.id, "info", match.id);
      let target = hzieePendingCourse;
      if (
        !target ||
        target.key !== key ||
        target.id !== match.id ||
        target.page !== match.page ||
        target.detail !== match.detail
      ) {
        target = {
          ...context,
          index,
          label,
          id: match.id,
          detail: match.detail,
          page: match.page,
        };
      }
      const result = await hzieeTryPreference(target, solveCaptcha, signal);
      if (result) return result;
      start = index + 1;
      hzieePendingCourse = null;
    }
    return "剩余志愿均无法选择，请手动核实";
  }

  function hzieeStopInternal(reasonMessage) {
    if (hzieeAbortController) {
      try {
        hzieeAbortController.abort(
          new Error(reasonMessage || "已停止自动操作，请在当前页面手动选课"),
        );
      } catch (e) {}
      hzieeAbortController = null;
    }
    hzieeRunning = false;
  }

  function hzieeIsConfigObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    return (
      Object.prototype.hasOwnProperty.call(value, "items") ||
      (Object.prototype.hasOwnProperty.call(value, "courses") &&
        Object.prototype.hasOwnProperty.call(value, "category"))
    );
  }

  function hzieeBuildConfigFromQueue(coursesList) {
    const sourceList = Array.isArray(coursesList) ? coursesList : TARGET_COURSES;
    const sorted = sourceList
      .map((entry, idx) => {
        if (typeof entry === "string") {
          return { code: entry.trim(), priority: 999, idx };
        }
        return {
          code: entry && typeof entry.code === "string" ? entry.code.trim() : "",
          priority:
            entry && typeof entry.priority === "number" && Number.isFinite(entry.priority)
              ? entry.priority
              : 999,
          idx,
        };
      })
      .filter((entry) => entry.code)
      .sort((a, b) => a.priority - b.priority || a.idx - b.idx);
    const ids = sorted.map((entry) => entry.code);
    if (hzieeSelectedCategory) {
      return { category: hzieeSelectedCategory, courses: ids };
    }
    return ids;
  }

  function hzieeCollectCourseIds(config) {
    try {
      const items = hzieeReadCourseItems(config);
      if (items) return items.flatMap((group) => group.courses);
      const parsed = hzieeReadCourseConfig(config);
      return parsed.courses;
    } catch (e) {
      return [];
    }
  }

  async function hzieeRun(customConfig = null, options = {}) {
    if (!isCurrentInstanceActive()) {
      return { ok: false, status: "inactive", message: "旧实例已失效" };
    }
    if (isRunning || hzieeRunning) {
      log("抢课脚本已在运行中！", "warning");
      return { ok: false, status: "running", message: "抢课脚本已在运行中" };
    }

    const isDefaultConfig = customConfig === null || customConfig === undefined;
    const effectiveConfig = !isDefaultConfig
      ? customConfig
      : hzieeCourseConfig !== null
        ? hzieeCourseConfig
        : hzieeBuildConfigFromQueue(TARGET_COURSES);

    const resolveScopedItems = (rawItems) => {
      if (
        isDefaultConfig &&
        rawItems &&
        hzieeSelectedItemIndex >= 0 &&
        hzieeSelectedItemIndex < rawItems.length
      ) {
        return [rawItems[hzieeSelectedItemIndex]];
      }
      return rawItems;
    };

    const solveCaptcha =
      options && typeof options.solveCaptcha === "function"
        ? options.solveCaptcha
        : hzieeConfig.solveCaptcha;

    const controller =
      typeof AbortController === "function"
        ? new AbortController()
        : {
            signal: {
              aborted: false,
              reason: null,
              addEventListener() {},
              removeEventListener() {},
              throwIfAborted() {
                if (this.aborted) throw this.reason || new Error("已停止自动操作");
              },
            },
            abort(reason) {
              this.signal.aborted = true;
              this.signal.reason = reason;
            },
          };

    hzieeAbortController = controller;
    hzieeRunning = true;
    isRunning = true;
    attemptCount += 1;

    let scopedItems = null;
    try {
      scopedItems = resolveScopedItems(hzieeReadCourseItems(effectiveConfig));
    } catch (e) {
      scopedItems = null;
    }
    const ids = scopedItems
      ? scopedItems.flatMap((group) => group.courses)
      : hzieeCollectCourseIds(effectiveConfig);
    courseStates.clear();
    activeCourses.clear();
    for (const id of ids) {
      activeCourses.add(id);
      initCourseState(id);
    }
    if (typeof updateStatusDisplay === "function") {
      updateStatusDisplay();
    }

    const { signal } = controller;
    const stopOnUserTakeover = (event) => {
      const uiRoot = typeof getActivePanelRoot === "function" ? getActivePanelRoot() : null;
      if (event && uiRoot && isNodeInsideUI(uiRoot, event.target)) {
        return;
      }
      controller.abort(new Error("已停止自动操作，请在当前页面手动选课"));
    };
    const onCaptchaInput = (event) => {
      const uiRoot = typeof getActivePanelRoot === "function" ? getActivePanelRoot() : null;
      if (event && uiRoot && isNodeInsideUI(uiRoot, event.target)) return;
      if (
        event &&
        event.isTrusted &&
        event.target &&
        typeof event.target.matches === "function" &&
        event.target.matches('.course-action-bar input[placeholder="验证码"]')
      ) {
        stopOnUserTakeover(event);
      }
    };
    const onSelectButtonClick = (event) => {
      const uiRoot = typeof getActivePanelRoot === "function" ? getActivePanelRoot() : null;
      if (event && uiRoot && isNodeInsideUI(uiRoot, event.target)) return;
      if (
        !hzieeSubmitted &&
        event &&
        event.target &&
        typeof event.target.closest === "function" &&
        event.target.closest(".select-course-button")
      ) {
        stopOnUserTakeover(event);
      }
    };

    const canListen =
      typeof window !== "undefined" &&
      typeof window.addEventListener === "function" &&
      typeof window.removeEventListener === "function";
    if (canListen) {
      window.addEventListener("pointerdown", stopOnUserTakeover, { capture: true });
      window.addEventListener("keydown", stopOnUserTakeover, { capture: true });
      window.addEventListener("input", onCaptchaInput, { capture: true });
      window.addEventListener("click", onSelectButtonClick, { capture: true });
    }

    log("🚀 开始 HZIEE 选课核对", "success");

    try {
      const items = resolveScopedItems(hzieeReadCourseItems(effectiveConfig));
      const message = items
        ? await hzieeSelectIndependentCourses(items, solveCaptcha, signal)
        : await hzieeRunSelection(effectiveConfig, solveCaptcha, signal);
      log(
        message.split("\n")[0],
        hzieeSubmitted ? "warning" : "success",
      );
      return {
        ok: true,
        status: hzieeSubmitted ? "verify" : "done",
        message,
        submitted: hzieeSubmitted,
      };
    } catch (error) {
      const msg =
        (error && error.message ? error.message : String(error)) +
        (hzieeSubmitted ? "。请核实已提交的选课结果。" : "");
      log(msg, "warning");
      return {
        ok: false,
        status: hzieeSubmitted ? "verify" : "stopped",
        message: msg,
        submitted: hzieeSubmitted,
        reason: error && error.reason ? error.reason : "",
      };
    } finally {
      if (canListen) {
        window.removeEventListener("pointerdown", stopOnUserTakeover, { capture: true });
        window.removeEventListener("keydown", stopOnUserTakeover, { capture: true });
        window.removeEventListener("input", onCaptchaInput, { capture: true });
        window.removeEventListener("click", onSelectButtonClick, { capture: true });
      }
      if (hzieeAbortController === controller) {
        hzieeAbortController = null;
      }
      hzieeRunning = false;
      isRunning = false;
      if (typeof syncHzieePanelState === "function") {
        syncHzieePanelState();
      }
      if (typeof updateStatusDisplay === "function") {
        updateStatusDisplay();
      }
    }
  }

  function hzieeStartFromGrab(customCourses = null) {
    let resolvedConfig = null;
    if (hzieeIsConfigObject(customCourses)) {
      resolvedConfig = customCourses;
    } else if (Array.isArray(customCourses) && customCourses.length > 0) {
      resolvedConfig = hzieeBuildConfigFromQueue(customCourses);
    } else if (hzieeCourseConfig !== null) {
      resolvedConfig = hzieeCourseConfig;
    } else if (TARGET_COURSES.length > 0) {
      resolvedConfig = hzieeBuildConfigFromQueue(TARGET_COURSES);
    } else {
      log("❌ 请先添加 HZIEE 完整课号或导入 HZIEE 清单", "error");
      alert("请先添加 HZIEE 完整选课课号，或在「HZIEE 适配」区导入清单！");
      return false;
    }
    hzieeLastRunPromise = hzieeRun(resolvedConfig);
    return hzieeLastRunPromise;
  }

  const hzieeApi = {
    detectMode: hzieeDetectAdapterMode,
    getMode: hzieeGetEffectiveMode,
    getModeOverride: () => hzieeModeOverride,
    setMode: hzieeSetMode,
    setCategory: (category) => {
      const value = String(category || "").trim();
      if (value && !HZIEE_ALL_CATEGORIES.includes(value)) {
        log("⚠️ 无效的 HZIEE 选课类别: " + value, "warning");
        return false;
      }
      hzieeSelectedCategory = value;
      if (typeof syncHzieePanelState === "function") syncHzieePanelState();
      return true;
    },
    getCategory: () => hzieeSelectedCategory,
    setConfig: (patch = {}) => {
      if (!patch || typeof patch !== "object") return false;
      if (typeof patch.apiKey === "string") hzieeConfig.apiKey = patch.apiKey.trim();
      if (typeof patch.model === "string" && patch.model.trim()) {
        hzieeConfig.model = patch.model.trim();
      }
      if (typeof patch.endpoint === "string" && patch.endpoint.trim()) {
        hzieeConfig.endpoint = patch.endpoint.trim();
      }
      if ("solveCaptcha" in patch) {
        hzieeConfig.solveCaptcha =
          typeof patch.solveCaptcha === "function" ? patch.solveCaptcha : null;
      }
      if (typeof syncHzieePanelState === "function") syncHzieePanelState();
      return true;
    },
    getConfig: () => ({
      hasApiKey: Boolean(hzieeConfig.apiKey),
      model: hzieeConfig.model,
      endpoint: hzieeConfig.endpoint,
      hasCustomSolver: typeof hzieeConfig.solveCaptcha === "function",
    }),
    setCourseConfig: (config) => {
      hzieeApplyCourseConfig(config);
      return true;
    },
    importPluginJson: (input, options = {}) => hzieeImportPluginJson(input, options),
    getCourseConfig: () => hzieeCourseConfig,
    getPlan: () => (hzieeCourseConfig !== null ? hzieeBuildPlan(hzieeCourseConfig) : null),
    setRunScope: (index) => {
      const num = Number(index);
      hzieeSelectedItemIndex = Number.isInteger(num) && num >= 0 ? num : -1;
      if (typeof syncHzieePanelState === "function") syncHzieePanelState();
      if (typeof updateCourseList === "function") updateCourseList();
      return hzieeSelectedItemIndex;
    },
    getRunScope: () => hzieeSelectedItemIndex,
    getChoiceStatuses: () => {
      const out = {};
      for (const [id, info] of hzieeChoiceStatuses.entries()) {
        out[id] = { ...info };
      }
      return out;
    },
    run: (config = null, options = {}) => hzieeRun(config, options),
    stop: () => stopGrabbing(),
    resetSubmitted: () => {
      hzieeSubmitted = false;
      hzieePendingCourse = null;
      hzieeProgress = null;
      log("已重置 HZIEE 待核实状态", "info");
      if (typeof syncHzieePanelState === "function") syncHzieePanelState();
      return true;
    },
    getState: () => ({
      mode: hzieeGetEffectiveMode(),
      modeOverride: hzieeModeOverride,
      running: hzieeRunning,
      submitted: hzieeSubmitted,
      category: hzieeSelectedCategory,
      hasCourseConfig: hzieeCourseConfig !== null,
      selectedItemIndex: hzieeSelectedItemIndex,
      expectedUrl: hzieeExpectedUrl,
    }),
    setTimings: (patch = {}) => {
      if (!patch || typeof patch !== "object") return false;
      Object.assign(hzieeTimings, patch);
      return true;
    },
    helpers: {
      parseCaptchaCode: hzieeParseCaptchaCode,
      readDeepSeekContent: hzieeReadDeepSeekContent,
      buildDeepSeekPayload: hzieeBuildDeepSeekPayload,
      isSupportedCaptchaDataUrl: hzieeIsSupportedCaptchaDataUrl,
      captchaFailureLabel: hzieeCaptchaFailureLabel,
      upscaleCaptchaDataUrl: hzieeUpscaleCaptchaDataUrl,
      recognizeCaptcha: hzieeRecognizeCaptcha,
      checkList: hzieeCheckList,
      readCourseConfig: hzieeReadCourseConfig,
      readCourseItems: hzieeReadCourseItems,
      buildPlan: hzieeBuildPlan,
      categoryRoute: hzieeCategoryRoute,
      isCourseRejection: hzieeIsCourseRejection,
      isSupportedUrl: hzieeIsSupportedUrl,
    },
  };

  // 获取状态
  function getStatus() {
    const status = {
      isRunning: isRunning,
      attemptCount: attemptCount,
      activeCourses: Array.from(activeCourses),
      selectedCourses: Array.from(selectedCourses),
      checkInterval: CHECK_INTERVAL,
      maxAttempts: MAX_ATTEMPTS,
      concurrentMode: CONCURRENT_ENABLED,
    };

    console.log(
      "%c========== 抢课状态 ==========",
      "color: #00ffff; font-weight: bold; font-size: 16px;",
    );
    console.table(status);

    // 显示每门课程的详细状态
    log("--- 课程详细状态 ---", "info");
    for (let [courseCode, state] of courseStates) {
      log(`课程: ${courseCode}`, "info");
      log(`  尝试次数: ${state.attempts}`, "info");
      log(`  失败次数: ${state.failed}/${MAX_FAILED_ATTEMPTS}`, "info");
      log(`  已尝试教学班: ${state.tried.size}个`, "info");
      log(`  时间冲突教学班: ${state.conflicted.size}个`, "info");
      log(`  正在选课: ${state.selecting ? "是" : "否"}`, "info");
      log(
        `  选课成功: ${state.success ? "是" : "否"}`,
        state.success ? "success" : "info",
      );
    }

    return {
      status,
      courseStates: Array.from(courseStates.entries()).map(([code, state]) => ({
        courseCode: code,
        attempts: state.attempts,
        failed: state.failed,
        triedCount: state.tried.size,
        conflictedCount: state.conflicted.size,
        selecting: state.selecting,
        success: state.success,
      })),
    };
  }

  // 添加单门课程到监控列表
  function addCourse(courseCode, priority = 999) {
    if (activeCourses.has(courseCode)) {
      log(`课程 ${courseCode} 已在监控列表中`, "warning");
      return false;
    }

    activeCourses.add(courseCode);
    initCourseState(courseCode);
    TARGET_COURSES.push({ code: courseCode, priority: priority });

    log(`✅ 已添加课程 ${courseCode} 到监控列表`, "success");
    return true;
  }

  // 移除课程
  function removeCourse(courseCode) {
    if (!activeCourses.has(courseCode)) {
      log(`课程 ${courseCode} 不在监控列表中`, "warning");
      return false;
    }

    activeCourses.delete(courseCode);
    courseStates.delete(courseCode);

    const index = TARGET_COURSES.findIndex((c) => c.code === courseCode);
    if (index !== -1) {
      TARGET_COURSES.splice(index, 1);
    }

    log(`🗑️ 已从监控列表中移除课程 ${courseCode}`, "warning");
    return true;
  }

  // 暴露全局控制接口
  window.grab = {
    // 开始抢课 - 可以传入自定义课程列表
    // 示例: grab.start([{code: 'CS101', priority: 1}, {code: 'CS102', priority: 2}])
    start: startGrabbing,

    // 停止抢课
    stop: stopGrabbing,

    // 查看状态
    status: getStatus,

    // 添加课程
    // 示例: grab.addCourse('CS103', 1)
    addCourse: addCourse,

    // 移除课程
    // 示例: grab.removeCourse('CS103')
    removeCourse: removeCourse,

    // 调试信息
    debug: (courseCode = null) => {
      log("=== 调试信息 ===", "info");

      // 如果指定了课程，只调试该课程
      const coursesToDebug = courseCode
        ? [courseCode]
        : Array.from(activeCourses);

      if (coursesToDebug.length === 0) {
        log("没有活跃的课程", "warning");
        return null;
      }

      const debugInfo = [];

      for (let code of coursesToDebug) {
        log(`\n--- 课程: ${code} ---`, "info");
        const classes = findAllTeachingClasses(code);
        log(`找到 ${classes.length} 个教学班`, "info");

        const state = getCourseState(code);

        classes.forEach((tc, index) => {
          const rowText = tc.row ? tc.row.textContent : "";

          // 查找所有数字/数字格式
          const allCapacityMatches = rowText.match(/\d+\/\d+/g) || [];

          // 查找选课元素
          let selectElement = null;
          let selectElementInfo = "无选课元素";

          if (tc.row) {
            const allElements = tc.row.querySelectorAll("*");
            for (let element of allElements) {
              const elementText = element.textContent.trim();
              if (elementText === "选课" || elementText.includes("选课")) {
                if (!elementText.includes("退选")) {
                  selectElement = element;
                  selectElementInfo = `${element.tagName}(${elementText})`;
                  break;
                }
              }
            }

            // 如果没找到选课元素，列出所有可点击元素
            if (!selectElement) {
              const clickableElements = tc.row.querySelectorAll(
                'button, a, input[type="button"], [onclick]',
              );
              const clickableInfo = Array.from(clickableElements)
                .map((el) => `${el.tagName}(${el.textContent.trim()})`)
                .join(", ");
              selectElementInfo = `可点击元素: ${clickableInfo || "无"}`;
            }
          }

          // 检查选课/退选状态
          const isSelectAvailable = rowText.includes("选课");
          const isDropAvailable = rowText.includes("退选");

          log(`教学班 ${index + 1}:`, "info", code);
          log(`  名称: ${tc.info.className}`, "info", code);
          log(`  教师: ${tc.info.teacher}`, "info", code);
          log(`  容量: ${tc.info.capacity}`, "info", code);
          log(
            `  所有容量信息: [${allCapacityMatches.join(", ")}]`,
            "info",
            code,
          );
          log(`  时间: ${tc.info.timeInfo}`, "info", code);
          log(`  选课元素: ${selectElementInfo}`, "info", code);
          log(`  行包含选课: ${isSelectAvailable}`, "info", code);
          log(`  行包含退选: ${isDropAvailable}`, "info", code);
          log(`  ID: ${tc.info.id}`, "info", code);
          log(`  有余量: ${checkTeachingClassCapacity(tc)}`, "info", code);
          log(`  已尝试: ${state.tried.has(tc.info.id)}`, "info", code);
          log(`  时间冲突: ${state.conflicted.has(tc.info.id)}`, "info", code);

          // 检查过滤器匹配
          const filterResult = matchesFilters(tc, code);
          log(
            `  过滤器: ${filterResult.match ? "✅通过" : "❌" + filterResult.reason}`,
            "info",
            code,
          );
          log(
            `  可选择: ${isSelectAvailable && !isDropAvailable && checkTeachingClassCapacity(tc) && !state.conflicted.has(tc.info.id) && filterResult.match}`,
            "info",
            code,
          );

          debugInfo.push({
            courseCode: code,
            index: index + 1,
            className: tc.info.className,
            teacher: tc.info.teacher,
            capacity: tc.info.capacity,
            timeInfo: tc.info.timeInfo,
            hasCapacity: checkTeachingClassCapacity(tc),
            tried: state.tried.has(tc.info.id),
            conflicted: state.conflicted.has(tc.info.id),
            filterMatch: filterResult.match,
            filterReason: filterResult.reason,
            canSelect:
              isSelectAvailable &&
              !isDropAvailable &&
              checkTeachingClassCapacity(tc) &&
              !state.conflicted.has(tc.info.id) &&
              filterResult.match,
          });
        });
      }

      return debugInfo;
    },

    // 定时开抢
    schedule: (timeString) => {
      const targetTime = new Date(timeString);
      if (isNaN(targetTime.getTime())) {
        log('❌ 时间格式错误！请使用如: "2025-12-19 14:00:00"', "error");
        return false;
      }
      setScheduledStart(targetTime);
      return true;
    },

    cancelSchedule: () => {
      cancelScheduledStart();
    },

    // HZIEE 选课适配引擎接口
    hziee: hzieeApi,

    // 配置管理
    config: {
      getCourses: () => TARGET_COURSES,
      setCourses: (courses) => {
        TARGET_COURSES.length = 0;
        TARGET_COURSES.push(...courses);
        log("✅ 已更新课程配置", "success");
      },
      getInterval: () => CHECK_INTERVAL,
      getConcurrentMode: () => CONCURRENT_ENABLED,
      getGlobalTimeFilter: () => GLOBAL_TIME_FILTER,
      getGlobalTeacherFilter: () => GLOBAL_TEACHER_FILTER,
      // 显示过滤器信息
      showFilters: () => {
        console.log(
          "%c=== 过滤器配置 ===",
          "color: #00ffff; font-weight: bold; font-size: 16px;",
        );
        console.log("%c全局时间过滤:", "color: #ffaa00; font-weight: bold;");
        if (GLOBAL_TIME_FILTER.length > 0) {
          console.log("  " + GLOBAL_TIME_FILTER.join(", "));
        } else {
          console.log("  未配置（不过滤）");
        }
        console.log("%c全局教师过滤:", "color: #ffaa00; font-weight: bold;");
        if (GLOBAL_TEACHER_FILTER.length > 0) {
          console.log("  " + GLOBAL_TEACHER_FILTER.join(", "));
        } else {
          console.log("  未配置（不过滤）");
        }
        console.log("%c课程特定过滤:", "color: #ffaa00; font-weight: bold;");
        TARGET_COURSES.forEach((course) => {
          console.log(`  ${course.code}:`);
          if (course.timeFilter) {
            console.log(`    时间: ${course.timeFilter.join(", ")}`);
          }
          if (course.teacherFilter) {
            console.log(`    教师: ${course.teacherFilter.join(", ")}`);
          }
          if (!course.timeFilter && !course.teacherFilter) {
            console.log(`    无特定过滤`);
          }
        });
      },
    },
  };

  // 显示脚本信息
  console.log(
    "%c🎓 自动抢课脚本已加载 - 多课程并发版",
    "color: #ff6b35; font-size: 18px; font-weight: bold;",
  );
  console.log(
    "%c✨ 新特性: 支持多门课程同时抢课！",
    "color: #00ff00; font-size: 16px; font-weight: bold;",
  );
  console.log(
    "%c📚 目标课程数: " + TARGET_COURSES.length,
    "color: #4ecdc4; font-size: 14px; font-weight: bold;",
  );
  console.log(
    "%c⚡ 使用方法:",
    "color: #45b7d1; font-size: 14px; font-weight: bold;",
  );
  console.log("  grab.start()  - 🚀 开始抢课（使用配置的课程）");
  console.log(
    '  grab.start([{code:"CS101", priority:1}])  - 🚀 使用自定义课程列表',
  );
  console.log("  grab.stop()   - ⏹️ 停止抢课");
  console.log("  grab.status() - 📊 查看状态");
  console.log("  grab.debug()  - 🔍 调试所有课程");
  console.log('  grab.debug("CS101")  - 🔍 调试指定课程');
  console.log('  grab.addCourse("CS101", 1)  - ➕ 添加课程到监控列表');
  console.log('  grab.removeCourse("CS101")  - ➖ 移除课程');
  console.log(
    "%c⚠️ 提醒: 确保您在正确的选课页面且已登录！",
    "color: #ffa500; font-weight: bold;",
  );
  console.log("%c🛡️ 智能保护:", "color: #ff69b4; font-weight: bold;");
  console.log("  • 多课程并发抢课（可配置）");
  console.log("  • 优先级控制（数字越小优先级越高）");
  console.log("  • 自动识别同一课程的多个教学班");
  console.log("  • 时间冲突时自动尝试其他教学班");
  console.log("  • 独立跟踪每门课程的状态");
  console.log("  • 自动处理选课成功和失败");
  console.log("%c📋 配置示例:", "color: #9370db; font-weight: bold;");
  console.log("  在脚本顶部修改 TARGET_COURSES:");
  console.log("  const TARGET_COURSES = [");
  console.log('    { code: "23286514", priority: 1 },  // 使用课程号');
  console.log('    { code: "机器学习", priority: 1 },  // 使用课程名称');
  console.log(
    '    { code: "CS102", priority: 2, timeFilter: ["星期一", "第1-2节"] },  // 只选星期一或1-2节的课',
  );
  console.log(
    '    { code: "CS103", priority: 3, teacherFilter: ["张三", "讲师"] }  // 只选张三或讲师的课',
  );
  console.log("  ];");
  console.log(
    "%c🆕 新功能: 支持课程号和课程名称两种输入方式！",
    "color: #00ff00; font-weight: bold;",
  );
  console.log("%c🔍 过滤器功能:", "color: #ff1493; font-weight: bold;");
  console.log("  • timeFilter - 时间过滤（支持星期、节次等关键词）");
  console.log("  • teacherFilter - 教师过滤（支持教师姓名、职称等关键词）");
  console.log("  • grab.config.showFilters() - 查看当前过滤器配置");
  console.log(
    "%c💡 提示: 并发模式已" + (CONCURRENT_ENABLED ? "启用" : "禁用"),
    "color: #00ffff; font-weight: bold;",
  );

  // 如果配置了过滤器，显示提示
  if (GLOBAL_TIME_FILTER.length > 0 || GLOBAL_TEACHER_FILTER.length > 0) {
    console.log("%c⚠️ 已启用全局过滤器:", "color: #ffa500; font-weight: bold;");
    if (GLOBAL_TIME_FILTER.length > 0) {
      console.log("  时间: " + GLOBAL_TIME_FILTER.join(", "));
    }
    if (GLOBAL_TEACHER_FILTER.length > 0) {
      console.log("  教师: " + GLOBAL_TEACHER_FILTER.join(", "));
    }
  }

  // ========== UI界面 ==========
const currentInstanceId = __CG_GLOBAL__[__CG_INSTANCE_KEY__];
const __CG_UI_COOLDOWN_KEY__ = "__AUTO_COURSE_GRABBER_UI_COOLDOWN_UNTIL__";
let uiStatusIntervalId = null;
let uiMutationCooldownUntil = Number(
__CG_GLOBAL__[__CG_UI_COOLDOWN_KEY__] || 0,
  );
let uiLogEpoch = 0;
let uiLogEntries = [];
let lastRenderedCoursesSig = "";
let lastRenderedGlobalSig = "";
let editingCourseIndex = null;
let editingTargetRef = null;
let editingBaseSig = "";
let editingListBaseSig = "";
let editingInitialPriorityText = "";
let editingInitialReplaceText = "";
let editingInitialTimeText = "";
let editingInitialTeacherText = "";
let editingDraft = null;
let editingInputEls = null;
let addPriorityBadInput = false;
let customRunRestoreCourses = null;
let corePanelEls = null;
let coreHeaderEl = null;
let currentPanelRoot = null;
let currentStyleEl = null;
let isCreatingUI = false;
const __CG_UI_RESIZE_KEY__ = "__AUTO_COURSE_GRABBER_UI_RESIZE_HANDLER__";
const CORE_PANEL_IDS = [
"cg-close-btn",
"cg-minimize-btn",
"cg-status-text",
"cg-course-code",
"cg-course-priority",
"cg-time-filter",
"cg-teacher-filter",
"cg-replace-code",
"cg-add-course",
"cg-course-list",
"cg-schedule-time",
"cg-schedule-btn",
"cg-timer-display",
"cg-clear-log-btn",
"cg-log-area",
"cg-start-btn",
"cg-stop-btn",
"cg-status-btn",
"cg-debug-btn",
  ];
function getEffectiveCooldownUntil() {
return Math.max(
uiMutationCooldownUntil,
Number(__CG_GLOBAL__[__CG_UI_COOLDOWN_KEY__] || 0),
    );
  }
function extendMutationCooldown(untilMs) {
const next = Math.max(getEffectiveCooldownUntil(), untilMs);
uiMutationCooldownUntil = next;
__CG_GLOBAL__[__CG_UI_COOLDOWN_KEY__] = next;
  }
function isCurrentInstanceActive() {
return __CG_GLOBAL__[__CG_INSTANCE_KEY__] === currentInstanceId;
  }
function escapeHtml(value) {
return String(value == null ? "" : value)
.replace(/&/g, "&amp;")
.replace(/</g, "&lt;")
.replace(/>/g, "&gt;")
.replace(/"/g, "&quot;")
.replace(/'/g, "&#39;");
  }
function sanitizeUITextForHostDOM(text) {
return String(text == null ? "" : text).replace(/冲突/g, "冲\u200B突");
  }
function safeUIHtml(value) {
return escapeHtml(sanitizeUITextForHostDOM(value));
  }
function describeFilterSlot(course, prop) {
const hasProp = Boolean(course && typeof course === "object" && prop in course);
const val = course[prop];
if (Array.isArray(val)) {
return { hasProp: hasProp, kind: "array", items: safeMap(val, (x) => String(x)) };
    }
if (val === undefined) {
return { hasProp: hasProp, kind: "undefined" };
    }
if (val === null) {
return { hasProp: hasProp, kind: "null" };
    }
return { hasProp: hasProp, kind: typeof val, value: String(val) };
  }
function parsePositiveIntegerPriority(rawStr) {
const trimmed = String(rawStr == null ? "" : rawStr).trim();
if (!/^\d+$/.test(trimmed)) {
      return null;
    }
const num = Number(trimmed);
if (!Number.isSafeInteger(num) || num < 1) {
      return null;
    }
return num;
  }
function hasBadNumberInput(el) {
return Boolean(el && el.validity && el.validity.badInput);
  }
function isEffectivePriorityBadInput(el, cachedBadFlag) {
if (hasBadNumberInput(el)) return true;
const raw = String(el && el.value != null ? el.value : "").trim();
return Boolean(cachedBadFlag && raw === "");
  }
function serializeCourse(course) {
if (!course || typeof course !== "object") {
return JSON.stringify(String(course));
    }
const hasPriority = "priority" in course && course.priority !== undefined;
return JSON.stringify({
code: String(course.code == null ? "" : course.code),
hasPriority: hasPriority,
priority: hasPriority ? Number(course.priority) : null,
replaceSlot: describeFilterSlot(course, "replaceCode"),
timeSlot: describeFilterSlot(course, "timeFilter"),
teacherSlot: describeFilterSlot(course, "teacherFilter"),
    });
  }
function serializeGlobalFilters() {
return JSON.stringify({
globalTime: Array.isArray(GLOBAL_TIME_FILTER) ? GLOBAL_TIME_FILTER : [],
globalTeacher: Array.isArray(GLOBAL_TEACHER_FILTER)
? GLOBAL_TEACHER_FILTER
: [],
    });
  }
function renderCourseFilterSummaryHTML(course) {
const rawOwnTime =
course && typeof course === "object" ? course.timeFilter : undefined;
const rawOwnTeacher =
course && typeof course === "object" ? course.teacherFilter : undefined;
const hasOwnTime = Array.isArray(rawOwnTime);
const hasOwnTeacher = Array.isArray(rawOwnTeacher);
const effectiveTime = hasOwnTime
? rawOwnTime
: Array.isArray(GLOBAL_TIME_FILTER)
? GLOBAL_TIME_FILTER
: [];
const effectiveTeacher = hasOwnTeacher
? rawOwnTeacher
: Array.isArray(GLOBAL_TEACHER_FILTER)
? GLOBAL_TEACHER_FILTER
: [];
const replaceVal =
course &&
typeof course === "object" &&
typeof course.replaceCode === "string"
? course.replaceCode.trim()
        : "";
const hasConfig = Boolean(
replaceVal ||
(effectiveTime && effectiveTime.length > 0) ||
(effectiveTeacher && effectiveTeacher.length > 0),
    );
if (!hasConfig) {
return '<div class="cg-course-meta">不限教学班时间与教师</div>';
    }
let filterHTML = '<div class="cg-course-filters">';
if (replaceVal) {
filterHTML += `<div class="cg-course-filter-item"><span class="cg-filter-label">🔄 替换</span><span>${safeUIHtml(replaceVal)}</span></div>`;
    }
if (effectiveTime && effectiveTime.length > 0) {
const timeSuffix = !hasOwnTime ? " (全局)" : "";
filterHTML += `<div class="cg-course-filter-item"><span class="cg-filter-label">⏰ 时间</span><span>${safeUIHtml(effectiveTime.join(", ") + timeSuffix)}</span></div>`;
    }
if (effectiveTeacher && effectiveTeacher.length > 0) {
const teacherSuffix = !hasOwnTeacher ? " (全局)" : "";
filterHTML += `<div class="cg-course-filter-item"><span class="cg-filter-label">👨‍🏫 教师</span><span>${safeUIHtml(effectiveTeacher.join(", ") + teacherSuffix)}</span></div>`;
    }
    filterHTML += "</div>";
return filterHTML;
  }
function serializeCourseList(courses) {
if (!Array.isArray(courses)) return "[]";
return `[${safeMap(courses, serializeCourse).join(",")}]`;
  }
function isCourseMutationLocked() {
return Boolean(
isRunning || isScheduled || Date.now() < getEffectiveCooldownUntil(),
    );
  }
function syncEditingDraftFromInputs(latchBadInput = false) {
if (editingCourseIndex === null || !editingDraft || !editingInputEls) {
      return;
    }
if (editingInputEls.priority) {
editingDraft.priority = String(
editingInputEls.priority.value == null
? ""
: editingInputEls.priority.value,
      );
if (latchBadInput) {
editingDraft.priorityBadInput = isEffectivePriorityBadInput(
editingInputEls.priority,
editingDraft.priorityBadInput,
        );
      }
    }
if (editingInputEls.replace) {
editingDraft.replace = String(
editingInputEls.replace.value == null
? ""
: editingInputEls.replace.value,
      );
    }
if (editingInputEls.time) {
editingDraft.time = String(
editingInputEls.time.value == null ? "" : editingInputEls.time.value,
      );
    }
if (editingInputEls.teacher) {
editingDraft.teacher = String(
editingInputEls.teacher.value == null
? ""
: editingInputEls.teacher.value,
      );
    }
  }
function resetInlineEditor() {
editingCourseIndex = null;
editingTargetRef = null;
editingBaseSig = "";
editingListBaseSig = "";
editingInitialPriorityText = "";
editingInitialReplaceText = "";
editingInitialTimeText = "";
editingInitialTeacherText = "";
editingDraft = null;
editingInputEls = null;
  }
function guardCourseMutation(actionText) {
if (isRunning || isScheduled) {
      addUILog(
        "warning",
`请先停止抢课或撤回定时后再${actionText}`,
true,
      );
      return false;
    }
if (Date.now() < getEffectiveCooldownUntil()) {
      addUILog(
        "warning",
`仍有在途选退课操作正在收尾，请稍候再${actionText}`,
true,
      );
      return false;
    }
    return true;
  }
function getCourseBadgeInfo(course) {
const code =
typeof course === "string"
? course.trim()
: course && typeof course.code === "string"
? course.code
          : "";
const state = code ? courseStates.get(code) : null;
if ((code && selectedCourses.has(code)) || (state && state.success)) {
return { text: "已选上", className: "cg-badge cg-badge-success" };
    }
    if (
state &&
!activeCourses.has(code) &&
state.failed >= MAX_FAILED_ATTEMPTS
    ) {
return { text: "失败停用", className: "cg-badge cg-badge-danger" };
    }
    if (
state &&
!activeCourses.has(code) &&
state.conflicted &&
state.conflicted.size > 0
    ) {
return { text: "排课受阻", className: "cg-badge cg-badge-danger" };
    }
if (isRunning && state && state.selecting) {
return { text: "抢课中", className: "cg-badge cg-badge-warning" };
    }
if (isRunning && code && activeCourses.has(code)) {
return { text: "监控中", className: "cg-badge cg-badge-running" };
    }
return { text: "待启动", className: "cg-badge" };
  }
function isNodeInsideUI(ui, el) {
if (!ui || !el) return false;
if (typeof ui.contains === "function") {
return ui.contains(el);
    }
if ("parentElement" in el || "parentNode" in el) {
let cur = el;
while (cur) {
if (cur === ui) return true;
cur = cur.parentElement || cur.parentNode || null;
      }
      return false;
    }
    return true;
  }
function getActivePanelRoot() {
    if (
currentPanelRoot &&
currentPanelRoot._cgInstanceId === currentInstanceId
    ) {
      if (
!document.body ||
!(
"parentElement" in currentPanelRoot ||
typeof document.body.contains === "function"
) ||
isNodeInsideUI(document.body, currentPanelRoot)
      ) {
return currentPanelRoot;
      }
    }
    return null;
  }
function getPanelEl(id, rootOverride) {
const root = rootOverride || getActivePanelRoot();
if (!root) return null;
if ("parentElement" in root && typeof root.querySelector === "function") {
return root.querySelector(`#${id}`);
    }
return document.getElementById(id);
  }
function captureCorePanelRefs(ui) {
const map = {};
for (let i = 0; i < CORE_PANEL_IDS.length; i++) {
const id = CORE_PANEL_IDS[i];
map[id] = getPanelEl(id, ui);
    }
corePanelEls = map;
coreHeaderEl =
ui && "parentElement" in ui && typeof ui.querySelector === "function"
? ui.querySelector(".cg-header")
: null;
  }
function isCorePanelDOMIntact(ui) {
    if (
!ui ||
ui !== currentPanelRoot ||
ui._cgInstanceId !== currentInstanceId ||
!corePanelEls
    ) {
      return false;
    }
    if (
document.body &&
("parentElement" in ui || typeof document.body.contains === "function") &&
!isNodeInsideUI(document.body, ui)
    ) {
      return false;
    }
const styleIntact = currentStyleEl
? "parentElement" in currentStyleEl ||
(document.head && typeof document.head.contains === "function")
? isNodeInsideUI(document.head, currentStyleEl)
: true
: false;
if (!styleIntact) {
      return false;
    }
    if (
coreHeaderEl &&
typeof ui.querySelector === "function" &&
ui.querySelector(".cg-header") !== coreHeaderEl
    ) {
      return false;
    }
for (let i = 0; i < CORE_PANEL_IDS.length; i++) {
const id = CORE_PANEL_IDS[i];
const el = getPanelEl(id, ui);
if (!el || el !== corePanelEls[id] || !isNodeInsideUI(ui, el)) {
        return false;
      }
    }
    return true;
  }
function formatScheduleLocalInputValue(dateObj) {
    if (
!dateObj ||
typeof dateObj.getTime !== "function" ||
isNaN(dateObj.getTime())
    ) {
return "";
    }
const pad2 = (n) => String(n).padStart(2, "0");
    return (
`${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}` +
`T${pad2(dateObj.getHours())}:${pad2(dateObj.getMinutes())}:${pad2(dateObj.getSeconds())}`
    );
  }
function syncScheduleInputValue(dateObj) {
const scheduleInput = getPanelEl("cg-schedule-time");
if (!scheduleInput) return;
const formatted = formatScheduleLocalInputValue(dateObj);
if (formatted && scheduleInput.value !== formatted) {
scheduleInput.value = formatted;
    }
  }
function isInlineEditorDOMIntact(ui) {
if (editingCourseIndex === null) return true;
if (!ui || ui._cgInstanceId !== currentInstanceId || !editingInputEls) {
      return false;
    }
const idx = editingCourseIndex;
    if (
getPanelEl(`cg-edit-priority-${idx}`, ui) !== editingInputEls.priority ||
getPanelEl(`cg-edit-replace-${idx}`, ui) !== editingInputEls.replace ||
getPanelEl(`cg-edit-time-${idx}`, ui) !== editingInputEls.time ||
getPanelEl(`cg-edit-teacher-${idx}`, ui) !== editingInputEls.teacher
    ) {
      return false;
    }
const editorIds = [
`cg-inline-editor-${idx}`,
`cg-edit-priority-${idx}`,
`cg-edit-replace-${idx}`,
`cg-edit-time-${idx}`,
`cg-edit-teacher-${idx}`,
`cg-save-edit-${idx}`,
`cg-cancel-edit-${idx}`,
    ];
for (let i = 0; i < editorIds.length; i++) {
const el = getPanelEl(editorIds[i], ui);
if (!isNodeInsideUI(ui, el)) {
        return false;
      }
    }
    return true;
  }
function isPanelDOMIntact(ui) {
return isCorePanelDOMIntact(ui) && isInlineEditorDOMIntact(ui);
  }
function detachOwnedElement(el, fallbackStaleId) {
if (!el) return;
if (el.parentElement && typeof el.parentElement.removeChild === "function") {
el.parentElement.removeChild(el);
    } else {
if (fallbackStaleId) el.id = fallbackStaleId;
if (el.style) el.style.display = "none";
    }
  }
function capturePanelTransientDraft() {
if (!corePanelEls) return null;
const prevRoot = currentPanelRoot;
const advEl = prevRoot ? getPanelEl("cg-advanced-filters", prevRoot) : null;
    return {
code: corePanelEls["cg-course-code"]
? String(corePanelEls["cg-course-code"].value ?? "")
: "",
priority: corePanelEls["cg-course-priority"]
? String(corePanelEls["cg-course-priority"].value ?? "1")
: "1",
priorityBadInput: isEffectivePriorityBadInput(
corePanelEls["cg-course-priority"],
addPriorityBadInput,
),
time: corePanelEls["cg-time-filter"]
? String(corePanelEls["cg-time-filter"].value ?? "")
: "",
teacher: corePanelEls["cg-teacher-filter"]
? String(corePanelEls["cg-teacher-filter"].value ?? "")
: "",
replace: corePanelEls["cg-replace-code"]
? String(corePanelEls["cg-replace-code"].value ?? "")
: "",
scheduleTime: corePanelEls["cg-schedule-time"]
? String(corePanelEls["cg-schedule-time"].value ?? "")
: "",
detailsOpen: Boolean(advEl && advEl.open),
top: prevRoot && prevRoot.style ? String(prevRoot.style.top || "") : "",
left: prevRoot && prevRoot.style ? String(prevRoot.style.left || "") : "",
right: prevRoot && prevRoot.style ? String(prevRoot.style.right || "") : "",
minimized: Boolean(
prevRoot &&
prevRoot.classList &&
typeof prevRoot.classList.contains === "function" &&
prevRoot.classList.contains("cg-minimized"),
),
    };
  }
function restorePanelTransientDraft(draft, ui) {
if (!draft) return;
const codeEl = getPanelEl("cg-course-code", ui);
const prioEl = getPanelEl("cg-course-priority", ui);
const timeEl = getPanelEl("cg-time-filter", ui);
const teacherEl = getPanelEl("cg-teacher-filter", ui);
const replaceEl = getPanelEl("cg-replace-code", ui);
const schedEl = getPanelEl("cg-schedule-time", ui);
const advEl = getPanelEl("cg-advanced-filters", ui);
if (codeEl) codeEl.value = draft.code;
if (prioEl) prioEl.value = draft.priority;
addPriorityBadInput = Boolean(draft.priorityBadInput);
if (prioEl && addPriorityBadInput) {
prioEl.placeholder = "上次输入无效，请重输";
    }
if (timeEl) timeEl.value = draft.time;
if (teacherEl) teacherEl.value = draft.teacher;
if (replaceEl) replaceEl.value = draft.replace;
if (!isScheduled && schedEl && draft.scheduleTime) {
schedEl.value = draft.scheduleTime;
    }
if (advEl && draft.detailsOpen) {
advEl.open = true;
    }
if (ui && ui.style) {
if (draft.top) ui.style.top = draft.top;
if (draft.left) ui.style.left = draft.left;
if (draft.right) ui.style.right = draft.right;
    }
    if (
draft.minimized &&
ui &&
ui.classList &&
typeof ui.classList.contains === "function"
    ) {
if (!ui.classList.contains("cg-minimized")) {
        ui.classList.toggle("cg-minimized");
      }
const minBtn = getPanelEl("cg-minimize-btn", ui);
if (minBtn) minBtn.textContent = "□";
    }
updateFilterDraftBadge();
  }
function canApplyCourseMutations(course, mutations) {
if (!course || typeof course !== "object") return false;
for (let i = 0; i < mutations.length; i++) {
const { key, op } = mutations[i];
const ownDesc = Object.getOwnPropertyDescriptor(course, key);
if (op === "delete") {
if (ownDesc && ownDesc.configurable !== true) {
          return false;
        }
const proto = Object.getPrototypeOf(course);
if (proto && key in proto) {
          return false;
        }
} else if (op === "set") {
if (ownDesc) {
if (!("value" in ownDesc) || ownDesc.writable !== true) {
            return false;
          }
        } else {
if (!Object.isExtensible(course)) {
            return false;
          }
let proto = Object.getPrototypeOf(course);
while (proto) {
const pDesc = Object.getOwnPropertyDescriptor(proto, key);
if (pDesc) {
if (!("value" in pDesc) || pDesc.writable !== true) {
                return false;
              }
              break;
            }
proto = Object.getPrototypeOf(proto);
          }
        }
      }
    }
    return true;
  }
  // 创建UI控制面板
  function createUI() {
if (!isCurrentInstanceActive() || isCreatingUI) {
      return;
    }
const activeUi = getActivePanelRoot();
if (activeUi && isPanelDOMIntact(activeUi)) {
      return;
    }
isCreatingUI = true;
    try {
const savedPanelDraft = capturePanelTransientDraft();
if (currentPanelRoot) {
detachOwnedElement(currentPanelRoot, "courseGrabberUI_stale");
currentPanelRoot = null;
      }
const staleCandidates =
typeof document.querySelectorAll === "function"
? Array.from(document.querySelectorAll("#courseGrabberUI"))
: [document.getElementById("courseGrabberUI")];
for (let i = 0; i < staleCandidates.length; i++) {
const cand = staleCandidates[i];
if (cand && cand._cgInstanceId) {
detachOwnedElement(cand, "courseGrabberUI_stale");
        }
      }
if (currentStyleEl) {
detachOwnedElement(currentStyleEl, "");
currentStyleEl = null;
      }
const existingStyle = document.getElementById("courseGrabberUIStyle");
      if (
existingStyle &&
(existingStyle._cgOwnedStyle || existingStyle.tagName === "STYLE")
      ) {
detachOwnedElement(existingStyle, "");
      }
if (editingCourseIndex !== null) {
syncEditingDraftFromInputs(true);
const currentListSig = serializeCourseList(TARGET_COURSES);
const snapshotIntact =
!isCourseMutationLocked() &&
currentListSig === editingListBaseSig &&
TARGET_COURSES[editingCourseIndex] === editingTargetRef &&
serializeCourse(editingTargetRef) === editingBaseSig;
if (!snapshotIntact) {
resetInlineEditor();
        addUILog(
          "warning",
"检测到课程配置已被外部修改，已关闭未保存的行内编辑草稿",
true,
        );
      }
    }
    // 创建样式
    const style = document.createElement("style");
style.id = "courseGrabberUIStyle";
style._cgOwnedStyle = true;
    style.textContent = `
            #courseGrabberUI {
                --cg-ink: #071a2d;
                --cg-surface: #0c243a;
--cg-surface-raised: #102b44;
--cg-surface-quiet: #081c2e;
--cg-border: #274863;
--cg-border-bright: #3c6788;
--cg-text: #f4f3ec;
--cg-muted: #9eb3c4;
                --cg-success: #42d6a4;
                --cg-warning: #f3b64d;
                --cg-danger: #e75d64;
                --cg-focus: #8ad9ff;
color-scheme: dark;
                position: fixed;
top: 16px;
right: 16px;
width: min(428px, calc(100vw - 28px));
max-height: min(92vh, 748px);
background: linear-gradient(180deg, #092138 0%, var(--cg-ink) 100%);
border: 1px solid var(--cg-border-bright);
border-radius: 16px;
box-shadow: 0 26px 72px rgba(3, 12, 22, 0.56), 0 1px 0 rgba(255, 255, 255, 0.08) inset;
                z-index: 999999;
                font-family: "Avenir Next", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
                font-size: 13px;
line-height: 1.45;
                color: var(--cg-text);
                overflow: hidden;
                display: flex;
                flex-direction: column;
            }
            #courseGrabberUI *,
            #courseGrabberUI *::before,
            #courseGrabberUI *::after {
                box-sizing: border-box;
            }
#courseGrabberUI input,
#courseGrabberUI select,
#courseGrabberUI textarea,
#courseGrabberUI button,
#courseGrabberUI summary {
font-family: inherit;
line-height: 1.35;
margin: 0;
            }
            .cg-header {
padding: 11px 14px;
background: linear-gradient(90deg, #071b2e 0%, #0b263e 100%);
                border-bottom: 1px solid var(--cg-border);
                cursor: move;
                display: flex;
                justify-content: space-between;
                align-items: center;
                gap: 10px;
                user-select: none;
flex-shrink: 0;
            }
            .cg-title {
font-size: 15px;
                font-weight: 700;
letter-spacing: 0.03em;
                display: flex;
                align-items: center;
                gap: 8px;
                min-width: 0;
            }
.cg-title-sub {
font-size: 10px;
font-weight: 600;
                letter-spacing: 0.08em;
text-transform: uppercase;
color: #88c7ea;
background: rgba(138, 217, 255, 0.11);
border: 1px solid rgba(138, 217, 255, 0.28);
padding: 2px 6px;
                border-radius: 999px;
            }
.cg-minimized-pill { display: none; align-items: center; gap: 7px; font-size: 12px; font-weight: 700; color: var(--cg-text); white-space: nowrap; font-variant-numeric: tabular-nums; }
            .cg-controls {
                display: flex;
                gap: 6px;
flex-shrink: 0;
            }
            .cg-close,
            .cg-minimize {
background: #14324a;
border: 1px solid #2e536e;
                color: var(--cg-text);
width: 28px;
height: 28px;
border-radius: 7px;
                cursor: pointer;
font-size: 15px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
transition: background-color 150ms ease, border-color 150ms ease, transform 150ms ease;
            }
            .cg-close:hover {
                background: #5a2632;
                border-color: var(--cg-danger);
                transform: rotate(90deg);
            }
            .cg-minimize:hover {
background: #214c6b;
                border-color: var(--cg-focus);
            }
            .cg-body {
padding: 11px 12px;
                overflow-y: auto;
                flex: 1;
scrollbar-color: #45657f transparent;
scrollbar-width: thin;
            }
            .cg-section {
                background: var(--cg-surface-raised);
border: 1px solid #22435d;
border-radius: 11px;
                padding: 10px 11px;
margin-bottom: 9px;
box-shadow: 0 1px 0 rgba(255, 255, 255, 0.04) inset;
            }
            .cg-section:last-child {
                margin-bottom: 0;
            }
.cg-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
            .cg-section-title {
                color: var(--cg-text);
                font-size: 12px;
                font-weight: 700;
letter-spacing: 0.05em;
                margin-bottom: 8px;
                display: flex;
                align-items: center;
                gap: 6px;
            }
.cg-section-head .cg-section-title {
                margin-bottom: 0;
            }
.cg-status-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
padding: 7px 10px;
background: #0a2438;
border: 1px solid #234b65;
                border-radius: 8px;
margin-bottom: 7px;
            }
            .cg-status {
                font-size: 12px;
                display: flex;
                align-items: center;
gap: 7px;
font-weight: 600;
            }
.cg-metrics-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
.cg-metric-card { background: #091f32; border: 1px solid #1e3f57; border-radius: 8px; padding: 6px 8px; display: flex; flex-direction: column; gap: 2px; }
.cg-metric-label { font-size: 10px; color: var(--cg-muted); letter-spacing: 0.04em; }
.cg-metric-value { font-size: 15px; font-weight: 700; color: var(--cg-text); font-variant-numeric: tabular-nums; font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace; }
.cg-metric-value-accent { color: var(--cg-success); }
.cg-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) 86px; gap: 8px; margin-bottom: 7px; }
.cg-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.cg-field-label { font-size: 11px; color: var(--cg-muted); font-weight: 600; }
#courseGrabberUI .cg-input {
                width: 100%;
padding: 8px 10px;
border: 1px solid #335570;
                background: var(--cg-surface-quiet);
                border-radius: 8px;
                color: var(--cg-text);
font-size: 12.5px;
transition: border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease;
            }
#courseGrabberUI .cg-input:hover {
border-color: #567f9e;
            }
#courseGrabberUI .cg-input:focus {
                outline: none;
                border-color: var(--cg-focus);
background: #0c273e;
                box-shadow: 0 0 0 3px rgba(138, 217, 255, 0.16);
            }
#courseGrabberUI .cg-input::placeholder {
color: #7991a4;
            }
.cg-advanced-details { background: #0b2236; border: 1px solid #21425b; border-radius: 8px; margin-top: 6px; overflow: hidden; }
.cg-advanced-summary { padding: 7px 10px; font-size: 11.5px; font-weight: 600; color: #c8d8e4; cursor: pointer; display: flex; align-items: center; justify-content: space-between; list-style: none; user-select: none; }
.cg-advanced-summary::-webkit-details-marker {
display: none;
            }
.cg-advanced-summary:hover {
background: rgba(138, 217, 255, 0.06);
            }
.cg-advanced-body { padding: 8px 10px 10px; border-top: 1px solid #1d3c54; display: flex; flex-direction: column; gap: 7px; }
#courseGrabberUI .cg-btn {
min-height: 34px;
padding: 7px 12px;
                border: 1px solid transparent;
                border-radius: 8px;
                cursor: pointer;
font-size: 12.5px;
                font-weight: 700;
                letter-spacing: 0.01em;
transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 150ms ease, box-shadow 150ms ease;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                justify-content: center;
white-space: nowrap;
            }
#courseGrabberUI .cg-btn:hover:not(:disabled) {
                transform: translateY(-1px);
            }
#courseGrabberUI .cg-btn:disabled {
                cursor: not-allowed;
opacity: 0.44;
transform: none;
            }
#courseGrabberUI .cg-btn-primary {
                background: var(--cg-success);
border-color: #6ce6bd;
color: #05251d;
box-shadow: 0 6px 16px rgba(66, 214, 164, 0.2);
            }
#courseGrabberUI .cg-btn-primary:hover:not(:disabled) {
background: #63e2b7;
box-shadow: 0 8px 20px rgba(66, 214, 164, 0.3);
            }
#courseGrabberUI .cg-btn-danger {
background: #9a3845;
border-color: #d45862;
color: #fff6f5;
            }
#courseGrabberUI .cg-btn-danger:hover:not(:disabled) {
                background: var(--cg-danger);
            }
#courseGrabberUI .cg-btn-secondary {
                background: #173a55;
border-color: #325a77;
color: #e4eff5;
            }
#courseGrabberUI .cg-btn-secondary:hover:not(:disabled) {
background: #224f70;
border-color: #5b87a7;
            }
#courseGrabberUI .cg-btn-ghost { background: transparent; border-color: #2a4c66; color: var(--cg-muted); min-height: 24px; padding: 2px 8px; font-size: 11px; font-weight: 600; }
#courseGrabberUI .cg-btn-ghost:hover:not(:disabled) {
background: #15344c;
                color: var(--cg-text);
border-color: #4b7594;
            }
#courseGrabberUI .cg-btn-small {
min-height: 30px;
padding: 5px 10px;
                font-size: 12px;
            }
#courseGrabberUI .cg-icon-btn { width: 30px; height: 30px; min-height: 30px; padding: 0; }
.cg-icon-svg { width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex-shrink: 0; }
            .cg-btn-group {
                display: flex;
gap: 7px;
            }
            .cg-course-list {
max-height: 196px;
                overflow-y: auto;
scrollbar-color: #45657f transparent;
scrollbar-width: thin;
            }
.cg-course-list-editing {
max-height: none;
overflow-y: visible;
            }
.cg-empty-state { text-align: center; color: var(--cg-muted); background: #091f32; border: 1px dashed #274a64; border-radius: 8px; padding: 14px 10px; font-size: 12px; }
            .cg-course-item {
background: #0b243a;
border: 1px solid #264964;
padding: 9px 10px;
                border-radius: 9px;
margin-bottom: 7px;
transition: background-color 150ms ease, border-color 150ms ease;
            }
            .cg-course-item:last-child {
                margin-bottom: 0;
            }
            .cg-course-item:hover {
background: #0f2e48;
border-color: #477191;
            }
.cg-course-main { display: flex; justify-content: space-between; align-items: flex-start; gap: 9px; }
.cg-course-info { flex: 1; min-width: 0; font-size: 12.5px; }
            .cg-course-code {
                color: var(--cg-text);
                font-weight: 700;
                display: flex;
flex-wrap: wrap;
                align-items: center;
gap: 5px;
                margin-bottom: 4px;
                overflow-wrap: anywhere;
            }
.cg-course-meta { color: var(--cg-muted); font-size: 11px; }
.cg-hziee-plan-list { display: flex; flex-direction: column; gap: 6px; margin-top: 6px; max-height: 220px; overflow-y: auto; scrollbar-color: #45657f transparent; scrollbar-width: thin; }
.cg-hziee-plan-group { background: #0a2033; border: 1px solid #244762; border-radius: 8px; padding: 7px 9px; }
.cg-hziee-plan-group-dim { opacity: 0.55; }
.cg-hziee-plan-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px; flex-wrap: wrap; }
.cg-hziee-plan-title { font-size: 12px; font-weight: 700; color: var(--cg-text); overflow-wrap: anywhere; }
.cg-hziee-choice-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; padding: 4px 0; border-top: 1px dashed rgba(69, 101, 127, 0.35); font-size: 11px; }
.cg-hziee-choice-row:first-of-type { border-top: none; padding-top: 2px; }
.cg-hziee-choice-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.cg-hziee-choice-line { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.cg-hziee-choice-id { font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace; font-size: 10.5px; color: var(--cg-muted); overflow-wrap: anywhere; }
.cg-pref-badge { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 700; flex-shrink: 0; }
.cg-pref-badge-1 { background: rgba(66, 214, 164, 0.16); border: 1px solid rgba(66, 214, 164, 0.45); color: #9ef2d2; }
.cg-pref-badge-2 { background: rgba(134, 213, 255, 0.14); border: 1px solid rgba(134, 213, 255, 0.42); color: #9adfff; }
.cg-pref-badge-3 { background: rgba(243, 182, 77, 0.14); border: 1px solid rgba(243, 182, 77, 0.42); color: #ffe0a3; }
.cg-section-head-actions { display: inline-flex; align-items: center; gap: 6px; }
.cg-btn-xs { padding: 2px 7px; font-size: 10.5px; line-height: 1.4; }
.cg-inline-editor { margin-top: 9px; padding-top: 9px; border-top: 1px solid #234660; display: flex; flex-direction: column; gap: 6px; }
.cg-inline-editor-grid { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 6px; }
            .cg-status-dot {
                width: 8px;
                height: 8px;
                border-radius: 50%;
                background: var(--cg-success);
box-shadow: 0 0 0 4px rgba(66, 214, 164, 0.15);
                animation: cg-pulse 2s infinite;
                display: inline-block;
flex-shrink: 0;
            }
.cg-status-dot-idle { background: #6f889c; box-shadow: none; animation: none; }
.cg-status-dot-scheduled { background: var(--cg-warning); box-shadow: 0 0 0 4px rgba(243, 182, 77, 0.16); }
            @keyframes cg-pulse {
                0%, 100% { opacity: 1; }
50% { opacity: 0.45; }
            }
            .cg-log-area {
background: #061624;
border: 1px solid #1d3c53;
                border-radius: 8px;
padding: 8px 10px;
max-height: 124px;
min-height: 54px;
                overflow-y: auto;
                color: #d5e1e8;
                font-size: 11px;
                font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
font-variant-numeric: tabular-nums;
line-height: 1.55;
scrollbar-color: #45657f transparent;
scrollbar-width: thin;
            }
            .cg-log-item {
margin-bottom: 3px;
                overflow-wrap: anywhere;
            }
.cg-log-item:last-child {
                margin-bottom: 0;
            }
            .cg-log-success { color: var(--cg-success); }
            .cg-log-error { color: #ff8c91; }
            .cg-log-warning { color: var(--cg-warning); }
            .cg-log-info { color: #86d5ff; }
            .cg-badge {
                display: inline-flex;
                align-items: center;
                gap: 4px;
padding: 2px 7px;
background: #183850;
border: 1px solid #355c78;
                border-radius: 999px;
color: #d6e6ef;
font-size: 10.5px;
font-weight: 600;
font-variant-numeric: tabular-nums;
            }
.cg-badge-success,
            .cg-badge-running {
                background: rgba(66, 214, 164, 0.16);
border: 1px solid rgba(66, 214, 164, 0.46);
                border-radius: 999px;
color: #9ef2d2;
padding: 2px 8px;
                display: inline-flex;
                align-items: center;
gap: 5px;
                font-size: 11px;
                font-weight: 700;
            }
.cg-badge-warning {
background: rgba(243, 182, 77, 0.16);
border: 1px solid rgba(243, 182, 77, 0.46);
                border-radius: 999px;
color: #ffe0a3;
padding: 2px 8px;
                display: inline-flex;
                align-items: center;
gap: 5px;
                font-size: 11px;
                font-weight: 700;
            }
.cg-badge-danger {
background: rgba(231, 93, 100, 0.18);
border: 1px solid rgba(231, 93, 100, 0.5);
                border-radius: 999px;
color: #ffb4b8;
padding: 2px 8px;
                display: inline-flex;
                align-items: center;
gap: 5px;
                font-size: 11px;
                font-weight: 700;
            }
.cg-footer {
padding: 10px 12px 11px;
background: #071b2d;
border-top: 1px solid var(--cg-border);
                display: flex;
                flex-direction: column;
                gap: 6px;
flex-shrink: 0;
            }
            .cg-minimized {
                height: auto !important;
width: auto !important;
max-width: min(320px, calc(100vw - 24px)) !important;
border-radius: 999px !important;
            }
.cg-minimized .cg-header {
border-bottom: none;
padding: 8px 10px 8px 13px;
            }
            .cg-minimized .cg-body,
.cg-minimized .cg-footer,
            .cg-minimized .cg-title {
                display: none !important;
            }
.cg-minimized .cg-minimized-pill { display: inline-flex !important; }
            .cg-filter-input {
                font-size: 12px;
            }
            .cg-help-text {
                color: var(--cg-muted);
font-size: 10.5px;
line-height: 1.4;
            }
            .cg-timer-display {
background: #382912;
                border: 1px solid #9e7132;
                color: #ffe0a4;
padding: 9px 12px;
                border-radius: 8px;
                text-align: center;
font-size: 20px;
                font-weight: 700;
letter-spacing: 0.06em;
margin-top: 8px;
                font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
font-variant-numeric: tabular-nums;
            }
            .cg-timer-active {
background: #463214;
                animation: cg-timer-pulse 2s infinite;
            }
            @keyframes cg-timer-pulse {
0%, 100% { box-shadow: 0 0 0 0 rgba(243, 182, 77, 0.2); }
                50% { box-shadow: 0 0 0 8px rgba(243, 182, 77, 0); }
            }
            .cg-time-input-group {
                display: flex;
gap: 7px;
                align-items: center;
            }
            .cg-time-input-group input {
                flex: 1;
                min-width: 0;
            }
            .cg-course-filters {
background: #081c2e;
                border-left: 2px solid #3f6e8d;
padding: 6px 8px;
                border-radius: 0 6px 6px 0;
margin-top: 5px;
                font-size: 11px;
            }
            .cg-course-filter-item {
color: #c7d6e0;
margin-bottom: 3px;
                display: flex;
align-items: baseline;
gap: 5px;
                overflow-wrap: anywhere;
            }
            .cg-course-filter-item:last-child {
                margin-bottom: 0;
            }
            .cg-filter-label {
color: #8fa9bd;
min-width: 42px;
flex-shrink: 0;
            }
            .cg-course-actions {
                display: flex;
gap: 5px;
flex-shrink: 0;
            }
            #courseGrabberUI button:focus-visible,
#courseGrabberUI input:focus-visible,
#courseGrabberUI select:focus-visible,
#courseGrabberUI textarea:focus-visible,
#courseGrabberUI summary:focus-visible {
                outline: 2px solid var(--cg-focus);
                outline-offset: 2px;
            }
            @media (max-width: 520px) {
                #courseGrabberUI {
top: 10px;
right: 10px;
width: calc(100vw - 20px);
max-height: calc(100vh - 20px);
                    border-radius: 14px;
                }
                .cg-header {
padding: 10px 12px;
                }
                .cg-body {
padding: 9px 10px;
                }
                .cg-section {
padding: 9px 10px;
                    margin-bottom: 8px;
                }
.cg-form-grid { grid-template-columns: minmax(0, 1fr) 76px; }
            }
            @media (prefers-reduced-motion: reduce) {
                #courseGrabberUI *,
                #courseGrabberUI *::before,
                #courseGrabberUI *::after {
                    animation-duration: 0.01ms !important;
                    animation-iteration-count: 1 !important;
                    scroll-behavior: auto !important;
                    transition-duration: 0.01ms !important;
                }
            }
        `;
    document.head.appendChild(style);
    // 创建UI容器
    const ui = document.createElement("div");
    ui.id = "courseGrabberUI";
ui._cgInstanceId = currentInstanceId;
    ui.innerHTML = `
            <div class="cg-header">
                <div class="cg-title">
                    <span>🎓</span>
<span>自动抢课控制台</span>
<span class="cg-title-sub">v2.4</span>
                </div>
<div class="cg-minimized-pill" id="cg-minimized-pill">
<span class="cg-status-dot cg-status-dot-idle" id="cg-minimized-dot"></span>
<span id="cg-minimized-text">自动抢课 · 待命</span>
                </div>
                <div class="cg-controls">
<button class="cg-minimize" id="cg-minimize-btn" title="最小化面板" aria-label="最小化面板">−</button>
<button class="cg-close" id="cg-close-btn" title="隐藏面板" aria-label="隐藏面板">×</button>
                </div>
            </div>
            <div class="cg-body">
<!-- 状态仪表盘 -->
                <div class="cg-section">
                    <div id="cg-status-display">
<div class="cg-status-row">
                            <div class="cg-status">
<span>当前状态</span>
                                <span id="cg-status-text">未运行</span>
                            </div>
                        </div>
<div class="cg-metrics-grid">
<div class="cg-metric-card">
<span class="cg-metric-label">轮询次数</span>
<span class="cg-metric-value" id="cg-metric-attempts">0</span>
                            </div>
<div class="cg-metric-card">
<span class="cg-metric-label">监控中</span>
<span class="cg-metric-value" id="cg-metric-active">0</span>
                            </div>
<div class="cg-metric-card">
<span class="cg-metric-label">已选成功</span>
<span class="cg-metric-value cg-metric-value-accent" id="cg-metric-selected">0</span>
                            </div>
                        </div>
                    </div>
                </div>
                <!-- 课程管理 -->
                <div class="cg-section">
                    <div class="cg-section-title">📚 添加目标课程</div>
<div class="cg-form-grid">
<div class="cg-field">
<span class="cg-field-label">课程号或课程名</span>
<input type="text" class="cg-input" id="cg-course-code" placeholder="例: 23286514 或 机器学习">
                        </div>
<div class="cg-field">
<span class="cg-field-label">优先级(1最高)</span>
<input type="number" class="cg-input" id="cg-course-priority" value="1" min="1">
                        </div>
                    </div>
<details class="cg-advanced-details" id="cg-advanced-filters">
<summary class="cg-advanced-summary">
<span>⚙️ 筛选与换课条件（可选）</span>
<span class="cg-badge" id="cg-filter-draft-badge">未配置</span>
</summary>
<div class="cg-advanced-body">
<div class="cg-field">
<span class="cg-field-label">上课时间过滤（逗号分隔，满足任一）</span>
<input type="text" class="cg-input cg-filter-input" id="cg-time-filter" placeholder="例: 星期一,第1-2节">
                            </div>
<div class="cg-field">
<span class="cg-field-label">教师或职称过滤（逗号分隔，满足任一）</span>
<input type="text" class="cg-input cg-filter-input" id="cg-teacher-filter" placeholder="例: 张三,讲师">
                            </div>
<div class="cg-field">
<span class="cg-field-label">换课前置替换课号（有空位时先退此课）</span>
<input type="text" class="cg-input cg-filter-input" id="cg-replace-code" placeholder="例: 23306047">
                            </div>
                        </div>
</details>
<button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-add-course" style="width: 100%; margin-top: 8px;">+ 添加课程</button>
                </div>
                <!-- 目标课程列表 -->
                <div class="cg-section">
<div class="cg-section-head">
<div class="cg-section-title">📋 目标课程队列</div>
<div class="cg-section-head-actions">
<button class="cg-btn cg-btn-ghost cg-btn-xs" id="cg-quick-import-json" title="导入插件 courses.json 或 config.json">📂 导入JSON</button>
<span class="cg-badge" id="cg-course-count-badge">0 门</span>
</div>
                    </div>
                    <div class="cg-course-list" id="cg-course-list"></div>
                </div>
                <!-- HZIEE 适配配置（可选折叠，不影响正方首屏） -->
                <div class="cg-section">
<details class="cg-advanced-details" id="cg-hziee-section">
<summary class="cg-advanced-summary">
<span>🏫 HZIEE 选课与验证码配置</span>
<span class="cg-badge" id="cg-hziee-mode-badge">正方模式</span>
</summary>
<div class="cg-advanced-body">
<div class="cg-form-grid">
<div class="cg-field">
<span class="cg-field-label">适配模式</span>
<select class="cg-input cg-filter-input" id="cg-hziee-mode">
<option value="auto">自动检测</option>
<option value="zhengfang">正方教务</option>
<option value="hziee">HZIEE (Element UI)</option>
</select>
</div>
<div class="cg-field">
<span class="cg-field-label">选课类别</span>
<select class="cg-input cg-filter-input" id="cg-hziee-category">
<option value="">当前页</option>
<option value="本专业选课">本专业选课</option>
<option value="体育课选课">体育课选课</option>
<option value="校公选课">校公选课</option>
<option value="英语选修课">英语选修课</option>
<option value="创新创业教育实践课程">创新创业教育实践课程</option>
</select>
</div>
</div>
<div class="cg-field">
<span class="cg-field-label">DeepSeek API Key（仅存当前页内存，留空则手填验证码）</span>
<input type="password" class="cg-input cg-filter-input" id="cg-hziee-apikey" placeholder="sk-...（不会写入日志或本地存储）" autocomplete="off">
</div>
<div class="cg-field">
<span class="cg-field-label">识别模型（默认 deepseek-flash）</span>
<input type="text" class="cg-input cg-filter-input" id="cg-hziee-model" value="deepseek-flash" placeholder="deepseek-flash">
</div>
<div class="cg-field">
<span class="cg-field-label">导入插件 JSON（支持 courses.json 的 items+第一/第二/第三志愿、category+courses 及 config.json）</span>
<input type="file" id="cg-hziee-file" accept=".json,application/json" multiple style="display: none;">
<textarea class="cg-input cg-filter-input" id="cg-hziee-json" rows="3" placeholder='例: {"items":[{"name":"体育-木球","category":"体育课选课","id":"(2026-2027-2)-G0900073-40528-2","alternatives":[{"name":"体育-匹克球","id":"(2026-2027-2)-G0900218-20189102-3"}]}]}'></textarea>
</div>
<div class="cg-btn-group">
<button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-hziee-import-file" style="flex: 1;">📂 导入文件</button>
<button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-hziee-apply-json" style="flex: 1;">📥 应用文本</button>
<button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-hziee-clear-json" style="flex: 1;">🧹 清空清单</button>
</div>
<div class="cg-btn-group">
<select class="cg-input cg-filter-input" id="cg-hziee-scope" style="flex: 1.4; display: none;" title="选择执行全部课程或仅执行单门课程">
<option value="-1">按顺序处理全部课程</option>
</select>
<button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-hziee-reset-submit" style="flex: 1;">🔓 重置待核实</button>
</div>
<div class="cg-help-text" id="cg-hziee-summary">未导入 JSON 清单（支持直接导入插件 courses.json / config.json）</div>
<div class="cg-hziee-plan-list" id="cg-hziee-plan-list" style="display: none;"></div>
</div>
</details>
                </div>
                <!-- 定时开抢 -->
                <div class="cg-section">
                    <div class="cg-section-title">⏰ 定时开抢</div>
                    <div class="cg-time-input-group">
<input type="datetime-local" step="1" class="cg-input" id="cg-schedule-time" placeholder="选择开抢时间">
<button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-schedule-btn">⏰ 设定</button>
                    </div>
<div class="cg-help-text" style="margin-top: 5px;">到点自动启动监控（需保持页面登录且目标课程已加载）</div>
                    <div id="cg-timer-display" style="display: none;"></div>
                </div>
                <!-- 日志显示 -->
                <div class="cg-section">
<div class="cg-section-head">
                        <div class="cg-section-title">📝 运行日志</div>
<button class="cg-btn cg-btn-ghost" id="cg-clear-log-btn" title="清空面板日志">🧹 清空</button>
                    </div>
                    <div class="cg-log-area" id="cg-log-area"></div>
                </div>
            </div>
<div class="cg-footer">
                <div class="cg-btn-group">
<button class="cg-btn cg-btn-primary" id="cg-start-btn" style="flex: 1.25;">🚀 开始抢课</button>
<button class="cg-btn cg-btn-danger" id="cg-stop-btn" style="flex: 0.75;" disabled>⏹️ 停止</button>
                </div>
                <div class="cg-btn-group">
                    <button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-status-btn" style="flex: 1;">📊 查看状态</button>
                    <button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-debug-btn" style="flex: 1;">🔍 调试</button>
                </div>
            </div>
        `;
    document.body.appendChild(ui);
currentPanelRoot = ui;
currentStyleEl = style;
captureCorePanelRefs(ui);
      // 添加拖拽功能
      makeDraggable(ui);
      // 劫持日志函数以显示在UI中
      interceptLogs();
      // 绑定事件
      bindUIEvents();
restorePanelTransientDraft(savedPanelDraft, ui);
hydrateUILogs();
if (isScheduled && scheduledTime) {
syncScheduleInputValue(scheduledTime);
      }
      updateCourseList();
      updateStatusDisplay();
      console.log(
        "%c✨ UI界面已加载！可拖动面板到任意位置",
        "color: #43e97b; font-weight: bold; font-size: 14px;",
      );
} finally {
isCreatingUI = false;
    }
  }
  function makeDraggable(element) {
    const header = element.querySelector(".cg-header");
if (!header) return;
    let pos1 = 0,
      pos2 = 0,
      pos3 = 0,
      pos4 = 0;
let usingAddEventListener = false;
let savedOnMouseUp = null;
let savedOnMouseMove = null;
    header.onmousedown = dragMouseDown;
function clampToViewport(topVal, leftVal) {
const vw =
typeof window !== "undefined" && window.innerWidth
? window.innerWidth
: 1280;
const vh =
typeof window !== "undefined" && window.innerHeight
? window.innerHeight
: 800;
const width = element.offsetWidth || 320;
const height = element.offsetHeight || 64;
const minLeft = Math.min(8, vw - 80);
const maxLeft = Math.max(minLeft, vw - Math.min(width, vw - 16) - 8);
const maxTop = Math.max(8, vh - Math.min(height, vh - 16) - 8);
      return {
top: Math.min(Math.max(8, topVal), maxTop),
left: Math.min(Math.max(minLeft, leftVal), maxLeft),
      };
    }
element._cgReclamp = function () {
if (!element.style.left && !element.style.top) return;
const rawTop = parseInt(element.style.top, 10);
const rawLeft = parseInt(element.style.left, 10);
const curTop = !isNaN(rawTop) ? rawTop : element.offsetTop || 16;
const curLeft = !isNaN(rawLeft) ? rawLeft : element.offsetLeft || 16;
const clamped = clampToViewport(curTop, curLeft);
element.style.top = clamped.top + "px";
element.style.left = clamped.left + "px";
      element.style.right = "auto";
    };
const prevResize = __CG_GLOBAL__[__CG_UI_RESIZE_KEY__];
    if (
typeof prevResize === "function" &&
typeof window !== "undefined" &&
typeof window.removeEventListener === "function"
    ) {
window.removeEventListener("resize", prevResize);
    }
    if (
typeof window !== "undefined" &&
typeof window.addEventListener === "function"
    ) {
const onResize = () => {
if (!isCurrentInstanceActive()) {
if (typeof window.removeEventListener === "function") {
window.removeEventListener("resize", onResize);
          }
          return;
        }
const activeUi = getActivePanelRoot();
if (activeUi && typeof activeUi._cgReclamp === "function") {
activeUi._cgReclamp();
        }
      };
__CG_GLOBAL__[__CG_UI_RESIZE_KEY__] = onResize;
window.addEventListener("resize", onResize);
    }
    function dragMouseDown(e) {
      if (
e &&
e.target &&
typeof e.target.closest === "function" &&
e.target.closest(".cg-controls")
      ) {
        return;
      }
if (e && typeof e.preventDefault === "function") {
        e.preventDefault();
      }
      pos3 = e.clientX;
      pos4 = e.clientY;
      if (
typeof document.addEventListener === "function" &&
typeof document.removeEventListener === "function"
      ) {
usingAddEventListener = true;
document.addEventListener("mouseup", closeDragElement);
document.addEventListener("mousemove", elementDrag);
      } else {
usingAddEventListener = false;
savedOnMouseUp = document.onmouseup;
savedOnMouseMove = document.onmousemove;
        document.onmouseup = closeDragElement;
        document.onmousemove = elementDrag;
      }
    }
    function elementDrag(e) {
if (e && typeof e.preventDefault === "function") {
        e.preventDefault();
      }
      pos1 = pos3 - e.clientX;
      pos2 = pos4 - e.clientY;
      pos3 = e.clientX;
      pos4 = e.clientY;
const clamped = clampToViewport(
element.offsetTop - pos2,
element.offsetLeft - pos1,
      );
element.style.top = clamped.top + "px";
element.style.left = clamped.left + "px";
      element.style.right = "auto";
    }
    function closeDragElement() {
if (usingAddEventListener) {
document.removeEventListener("mouseup", closeDragElement);
document.removeEventListener("mousemove", elementDrag);
      } else {
document.onmouseup = savedOnMouseUp;
document.onmousemove = savedOnMouseMove;
savedOnMouseUp = null;
savedOnMouseMove = null;
      }
    }
  }
function updateFilterDraftBadge() {
const badge = getPanelEl("cg-filter-draft-badge");
if (!badge) return;
const tEl = getPanelEl("cg-time-filter");
const rEl = getPanelEl("cg-teacher-filter");
const pEl = getPanelEl("cg-replace-code");
    let count = 0;
if (tEl && String(tEl.value || "").trim()) count++;
if (rEl && String(rEl.value || "").trim()) count++;
if (pEl && String(pEl.value || "").trim()) count++;
badge.textContent = count > 0 ? `已填 ${count} 项` : "未配置";
badge.className = count > 0 ? "cg-badge cg-badge-running" : "cg-badge";
  }
function handleScheduleSubmit() {
if (editingCourseIndex !== null) {
      addUILog(
        "warning",
"请先保存或返回当前正在编辑的课程，再设定定时开抢",
true,
      );
alert("当前有正在编辑但尚未保存的课程，请先点击「保存」或「返回」！");
      return;
    }
const activeUi = getActivePanelRoot();
if (!isCorePanelDOMIntact(activeUi)) {
if (activeUi) {
        createUI();
        log(
"⚠️ 检测到定时表单节点曾被外部移除或篡改，已修复面板并恢复输入，请确认后再次点击设定",
          "warning",
        );
      } else {
        log(
"⚠️ 控制面板当前未挂载，请先调用 showGrabberUI() 恢复面板后再设定定时",
          "warning",
        );
      }
      return;
    }
const timeInput = getPanelEl("cg-schedule-time");
const timeValue = timeInput ? timeInput.value : "";
    if (!timeValue) {
      alert("请先选择开抢时间！");
      return;
    }
    const scheduleTime = new Date(timeValue);
    const now = new Date();
if (isNaN(scheduleTime.getTime()) || scheduleTime <= now) {
      alert("开抢时间必须大于当前时间！");
      return;
    }
    if (
      TARGET_COURSES.length === 0 &&
      !(hzieeGetEffectiveMode() === "hziee" && hzieeCourseConfig !== null)
    ) {
      alert("请先添加至少一门课程！");
      return;
    }
    setScheduledStart(scheduleTime);
  }
  function getHzieeChoiceBadgeClass(status) {
    if (status === "已选" || status === "可选") return "cg-badge cg-badge-success";
    if (status === "待核实" || status === "已跳过") return "cg-badge cg-badge-warning";
    if (status === "已满" || status === "不可选" || status === "已拒选" || status === "未找到" || status === "课号重复") {
      return "cg-badge cg-badge-danger";
    }
    return "cg-badge";
  }
  function renderHzieePlanHTML(plan) {
    if (!plan || !plan.groups || plan.groups.length === 0) {
      return '<div class="cg-empty-state">清单为空（courses 为空数组，启动时不会选课）</div>';
    }
    return plan.groups
      .map((group, gIdx) => {
        const isDimmed =
          plan.kind === "items" &&
          hzieeSelectedItemIndex >= 0 &&
          hzieeSelectedItemIndex !== gIdx;
        const groupClass = isDimmed
          ? "cg-hziee-plan-group cg-hziee-plan-group-dim"
          : "cg-hziee-plan-group";
        const choicesHtml = group.choices
          .map((choice) => {
            const prefClass =
              choice.index === 0
                ? "cg-pref-badge cg-pref-badge-1"
                : choice.index === 1
                  ? "cg-pref-badge cg-pref-badge-2"
                  : "cg-pref-badge cg-pref-badge-3";
            const live = hzieeChoiceStatuses.get(choice.id);
            const liveStatus = (live && live.status) || "待查找";
            const liveName = choice.name || (live && live.name) || "";
            const seatsText =
              live && Number.isSafeInteger(live.remaining) && live.remaining >= 0
                ? ` · 余${live.remaining}`
                : "";
            return `<div class="cg-hziee-choice-row">
<div class="cg-hziee-choice-main">
<div class="cg-hziee-choice-line">
<span class="${prefClass}">${safeUIHtml(choice.label)}</span>
${liveName ? `<span>${safeUIHtml(liveName)}</span>` : ""}
</div>
<div class="cg-hziee-choice-id">${safeUIHtml(choice.id)}</div>
</div>
<span class="${getHzieeChoiceBadgeClass(liveStatus)}">${safeUIHtml(liveStatus + seatsText)}</span>
</div>`;
          })
          .join("");
        const groupTitle =
          plan.kind === "items"
            ? `#${gIdx + 1} ${safeUIHtml(group.name)}`
            : safeUIHtml(group.name);
        return `<div class="${groupClass}">
<div class="cg-hziee-plan-head">
<span class="cg-hziee-plan-title">${groupTitle}</span>
<span class="cg-badge">${safeUIHtml(group.category)}</span>
</div>
${choicesHtml}
</div>`;
      })
      .join("");
  }
  function syncHzieePanelState() {
    const mode = hzieeGetEffectiveMode();
    const badge = getPanelEl("cg-hziee-mode-badge");
    if (badge) {
      badge.textContent =
        mode === "hziee"
          ? hzieeSubmitted
            ? "HZIEE · 待核实"
            : "HZIEE 模式"
          : "正方模式";
      badge.className =
        mode === "hziee"
          ? hzieeSubmitted
            ? "cg-badge cg-badge-warning"
            : "cg-badge cg-badge-running"
          : "cg-badge";
    }
    const modeSel = getPanelEl("cg-hziee-mode");
    if (modeSel && modeSel.value !== hzieeModeOverride) {
      modeSel.value = hzieeModeOverride;
    }
    const catSel = getPanelEl("cg-hziee-category");
    if (catSel && catSel.value !== hzieeSelectedCategory) {
      catSel.value = hzieeSelectedCategory;
    }
    const keyInput = getPanelEl("cg-hziee-apikey");
    if (keyInput && hzieeConfig.apiKey && keyInput.value !== hzieeConfig.apiKey) {
      keyInput.value = hzieeConfig.apiKey;
    }
    const modelInput = getPanelEl("cg-hziee-model");
    if (modelInput && modelInput.value !== hzieeConfig.model) {
      modelInput.value = hzieeConfig.model;
    }
    const plan =
      hzieeCourseConfig !== null ? hzieeBuildPlan(hzieeCourseConfig) : null;
    const scopeSel = getPanelEl("cg-hziee-scope");
    if (scopeSel) {
      if (plan && plan.kind === "items" && plan.groups.length > 1) {
        scopeSel.style.display = "";
        const optionsHtml =
          '<option value="-1">按顺序处理全部 ' +
          plan.groups.length +
          " 门</option>" +
          plan.groups
            .map(
              (g, idx) =>
                `<option value="${idx}">仅选 #${idx + 1} ${safeUIHtml(g.name)}（${safeUIHtml(g.category)}）</option>`,
            )
            .join("");
        if (scopeSel.innerHTML !== optionsHtml) {
          scopeSel.innerHTML = optionsHtml;
        }
        scopeSel.value = String(hzieeSelectedItemIndex);
      } else {
        scopeSel.style.display = "none";
      }
    }
    const summaryEl = getPanelEl("cg-hziee-summary");
    if (summaryEl) {
      if (plan) {
        const keyTip = hzieeConfig.apiKey ? " · 已配置识别密钥" : " · 手填验证码";
        if (plan.kind === "items") {
          const backupTip =
            plan.backupCount > 0 ? `，含 ${plan.backupCount} 个备选志愿` : "";
          const scopeTip =
            hzieeSelectedItemIndex >= 0 && plan.groups[hzieeSelectedItemIndex]
              ? ` · 仅选 #${hzieeSelectedItemIndex + 1}`
              : "";
          summaryEl.textContent = `已导入插件清单：共 ${plan.totalGroups} 门${backupTip}${scopeTip}${keyTip}`;
        } else {
          summaryEl.textContent = `已导入志愿清单：${(plan.groups[0] && plan.groups[0].category) || "当前页"}（${plan.totalChoices} 个志愿）${keyTip}`;
        }
      } else {
        summaryEl.textContent = `未导入 JSON 清单（支持直接导入插件 courses.json / config.json${hzieeConfig.apiKey ? " · 已配置识别密钥" : " · 手填验证码"}）`;
      }
    }
    const planListEl = getPanelEl("cg-hziee-plan-list");
    if (planListEl) {
      if (plan) {
        planListEl.style.display = "flex";
        planListEl.innerHTML = renderHzieePlanHTML(plan);
      } else {
        planListEl.style.display = "none";
        planListEl.innerHTML = "";
      }
    }
  }
  // 绑定UI事件
  function bindUIEvents() {
const closeBtn = getPanelEl("cg-close-btn");
if (closeBtn) {
closeBtn.onclick = () => {
const ui = getActivePanelRoot();
if (ui) ui.style.display = "none";
      };
    }
const minimizeBtn = getPanelEl("cg-minimize-btn");
if (minimizeBtn) {
minimizeBtn.onclick = () => {
const ui = getActivePanelRoot();
if (!ui) return;
const nowMin = ui.classList.toggle("cg-minimized");
minimizeBtn.textContent = ui.classList.contains("cg-minimized")
? "□"
: "−";
if (!nowMin && typeof ui._cgReclamp === "function") {
ui._cgReclamp();
        }
      };
    }
const clearLogBtn = getPanelEl("cg-clear-log-btn");
if (clearLogBtn) {
clearLogBtn.onclick = () => {
clearUILogs();
      };
    }
    // 添加课程
const addCourseBtn = getPanelEl("cg-add-course");
const submitAddCourse = () => {
if (editingCourseIndex !== null) {
        log(
"⚠️ 当前有正在编辑但尚未保存的课程，请先保存或返回后再添加新课程",
          "warning",
        );
        return;
      }
if (!guardCourseMutation("添加课程")) {
        return;
      }
const activeUi = getActivePanelRoot();
if (!isCorePanelDOMIntact(activeUi)) {
if (activeUi) {
          createUI();
          log(
"⚠️ 检测到添加课程表单节点曾被外部移除或篡改，已修复面板并恢复输入草稿，请确认后再次点击添加",
            "warning",
          );
        } else {
          log(
"⚠️ 控制面板当前未挂载，请先调用 showGrabberUI() 恢复面板后再添加课程",
            "warning",
          );
        }
        return;
      }
const codeEl = getPanelEl("cg-course-code");
const prioEl = getPanelEl("cg-course-priority");
const code = (codeEl ? codeEl.value : "").trim();
const rawPrioInput = String(prioEl ? prioEl.value : "").trim();
const priority = isEffectivePriorityBadInput(prioEl, addPriorityBadInput)
? null
: rawPrioInput === ""
? 1
: parsePositiveIntegerPriority(rawPrioInput);
      if (!code) {
        alert("请输入课程号！");
        return;
      }
if (priority === null) {
addUILog("warning", "优先级必须为大于等于 1 的正整数", true);
alert("优先级必须为大于等于 1 的正整数！");
        return;
      }
      if (
TARGET_COURSES.some((c) => {
const cCode =
typeof c === "string" ? c : c && typeof c === "object" ? c.code : "";
return typeof cCode === "string" && cCode.trim() === code;
})
      ) {
        alert("该课程已存在！");
        return;
      }
if (!Object.isExtensible(TARGET_COURSES)) {
addUILog("warning", "当前课程列表为只读或不可扩展状态，无法添加课程", true);
alert("当前课程列表为只读或不可扩展状态，无法添加新课程！");
        return;
      }
const replaceCodeEl = getPanelEl("cg-replace-code");
const timeFilterEl = getPanelEl("cg-time-filter");
const teacherFilterEl = getPanelEl("cg-teacher-filter");
      const replaceCode = (replaceCodeEl ? replaceCodeEl.value : "").trim();
      const timeFilterInput = (timeFilterEl ? timeFilterEl.value : "").trim();
      const teacherFilterInput = (
        teacherFilterEl ? teacherFilterEl.value : ""
      ).trim();
      const finalCourse = { code: code, priority: priority };
      if (replaceCode) finalCourse.replaceCode = replaceCode;
      const finalTimeFilter = safeParseFilterInput(timeFilterInput);
      if (finalTimeFilter.length > 0) {
        finalCourse.timeFilter = finalTimeFilter;
      }
      const finalTeacherFilter = safeParseFilterInput(teacherFilterInput);
      if (finalTeacherFilter.length > 0) {
        finalCourse.teacherFilter = finalTeacherFilter;
      }
resetInlineEditor();
      TARGET_COURSES.push(finalCourse);
if (codeEl) codeEl.value = "";
if (prioEl) prioEl.value = "1";
addPriorityBadInput = false;
if (replaceCodeEl) replaceCodeEl.value = "";
if (timeFilterEl) timeFilterEl.value = "";
if (teacherFilterEl) teacherFilterEl.value = "";
updateFilterDraftBadge();
      updateCourseList();
      let logMsg = `已添加课程: ${code} (优先级: ${priority})`;
      if (finalCourse.replaceCode)
        logMsg += ` [替换: ${finalCourse.replaceCode}]`;
      if (finalCourse.timeFilter && finalCourse.timeFilter.length > 0) {
        logMsg += ` [时间过滤: ${finalCourse.timeFilter.join(", ")}]`;
      }
      if (finalCourse.teacherFilter && finalCourse.teacherFilter.length > 0) {
        logMsg += ` [教师过滤: ${finalCourse.teacherFilter.join(", ")}]`;
      }
addUILog("success", logMsg, true);
    };
if (addCourseBtn) {
addCourseBtn.onclick = submitAddCourse;
    }
for (const inputId of [
"cg-course-code",
"cg-course-priority",
"cg-time-filter",
"cg-teacher-filter",
"cg-replace-code",
]) {
const el = getPanelEl(inputId);
if (el) {
el.onkeydown = (e) => {
          if (
inputId === "cg-course-priority" &&
e &&
(e.key === "Backspace" || e.key === "Delete") &&
!hasBadNumberInput(el) &&
String(el.value || "") === ""
          ) {
addPriorityBadInput = false;
el.placeholder = "";
            return;
          }
          if (
e &&
e.key === "Enter" &&
!e.isComposing &&
e.keyCode !== 229
          ) {
if (typeof e.preventDefault === "function") e.preventDefault();
submitAddCourse();
          }
        };
if (inputId === "cg-course-priority") {
el.oninput = () => {
addPriorityBadInput = hasBadNumberInput(el);
if (!addPriorityBadInput) el.placeholder = "";
          };
} else if (inputId !== "cg-course-code") {
el.oninput = updateFilterDraftBadge;
        }
      }
    }
    // 开始抢课
const startBtn = getPanelEl("cg-start-btn");
if (startBtn) {
startBtn.onclick = () => {
if (editingCourseIndex !== null) {
          addUILog(
            "warning",
"请先保存或返回当前正在编辑的课程，再启动抢课",
true,
          );
alert("当前有正在编辑但尚未保存的课程，请先点击「保存」或「返回」！");
          return;
        }
const cooldownRemainMs = getEffectiveCooldownUntil() - Date.now();
if (cooldownRemainMs > 0) {
const remainSec = Math.max(1, Math.ceil(cooldownRemainMs / 1000));
          log(
`⏳ 仍有在途选退课操作正在收尾冷却（约剩 ${remainSec}s），请稍候再启动抢课`,
            "warning",
          );
          updateStatusDisplay();
          return;
        }
        if (
          TARGET_COURSES.length === 0 &&
          !(hzieeGetEffectiveMode() === "hziee" && hzieeCourseConfig !== null)
        ) {
          alert("请先添加至少一门课程！");
          return;
        }
        window.grab.start();
        updateStatusDisplay();
      };
    }
    // HZIEE 适配控件绑定
    const hzieeModeEl = getPanelEl("cg-hziee-mode");
    if (hzieeModeEl) {
      hzieeModeEl.onchange = () => {
        hzieeSetMode(hzieeModeEl.value);
        updateStatusDisplay();
      };
    }
    const hzieeCatEl = getPanelEl("cg-hziee-category");
    if (hzieeCatEl) {
      hzieeCatEl.onchange = () => {
        hzieeApi.setCategory(hzieeCatEl.value);
      };
    }
    const hzieeKeyEl = getPanelEl("cg-hziee-apikey");
    if (hzieeKeyEl) {
      hzieeKeyEl.oninput = () => {
        hzieeConfig.apiKey = String(hzieeKeyEl.value || "").trim();
        syncHzieePanelState();
      };
    }
    const hzieeModelEl = getPanelEl("cg-hziee-model");
    if (hzieeModelEl) {
      hzieeModelEl.oninput = () => {
        const val = String(hzieeModelEl.value || "").trim();
        hzieeConfig.model = val || "deepseek-flash";
      };
    }
    const applyPluginJsonRaw = (raw, sourceLabel = "") => {
      const result = hzieeImportPluginJson(raw, { autoSwitchMode: true });
      const jsonEl = getPanelEl("cg-hziee-json");
      const hzieeSectionEl = getPanelEl("cg-hziee-section");
      if (hzieeSectionEl) hzieeSectionEl.open = true;
      if (result.kind === "config") {
        if (jsonEl) jsonEl.value = "";
        addUILog(
          "success",
          `已导入插件识别配置${sourceLabel ? "（" + sourceLabel + "）" : ""}：模型 ${result.model}${result.hasApiKey ? " · 已加载密钥" : " · 未填写密钥"}`,
          true,
        );
      } else {
        if (jsonEl && typeof raw === "string") {
          jsonEl.value = raw.trim();
        }
        const plan = result.plan;
        const msg =
          plan.kind === "items"
            ? `已导入插件清单${sourceLabel ? "（" + sourceLabel + "）" : ""}：共 ${plan.totalGroups} 门${plan.backupCount > 0 ? "（含 " + plan.backupCount + " 个备选志愿）" : ""}`
            : `已导入志愿清单${sourceLabel ? "（" + sourceLabel + "）" : ""}：${plan.totalChoices} 个志愿`;
        addUILog("success", msg, true);
      }
      updateCourseList();
      updateStatusDisplay();
    };
    const hzieeFileEl = getPanelEl("cg-hziee-file");
    const openJsonFilePicker = () => {
      if (hzieeFileEl && typeof hzieeFileEl.click === "function") {
        hzieeFileEl.value = "";
        hzieeFileEl.click();
      }
    };
    const quickImportBtn = getPanelEl("cg-quick-import-json");
    if (quickImportBtn) {
      quickImportBtn.onclick = openJsonFilePicker;
    }
    const hzieeImportFileBtn = getPanelEl("cg-hziee-import-file");
    if (hzieeImportFileBtn) {
      hzieeImportFileBtn.onclick = openJsonFilePicker;
    }
    if (hzieeFileEl) {
      hzieeFileEl.onchange = async () => {
        const files = Array.from(hzieeFileEl.files || []);
        if (!files.length) return;
        for (const file of files) {
          try {
            const text =
              typeof file.text === "function"
                ? await file.text()
                : await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result || ""));
                    reader.onerror = () => reject(new Error("读取文件失败"));
                    reader.readAsText(file);
                  });
            applyPluginJsonRaw(text, file.name || "JSON");
          } catch (error) {
            addUILog(
              "error",
              `导入 ${file.name || "JSON"} 失败：` +
                (error && error.message ? error.message : error),
              true,
            );
          }
        }
      };
    }
    const hzieeApplyJsonBtn = getPanelEl("cg-hziee-apply-json");
    if (hzieeApplyJsonBtn) {
      hzieeApplyJsonBtn.onclick = () => {
        const jsonEl = getPanelEl("cg-hziee-json");
        const raw = jsonEl ? String(jsonEl.value || "").trim() : "";
        if (!raw) {
          addUILog("warning", "请先粘贴插件 JSON 或点击「导入文件」", true);
          return;
        }
        try {
          applyPluginJsonRaw(raw);
        } catch (error) {
          addUILog(
            "error",
            "插件 JSON 校验失败：" + (error && error.message ? error.message : error),
            true,
          );
        }
      };
    }
    const hzieeScopeEl = getPanelEl("cg-hziee-scope");
    if (hzieeScopeEl) {
      hzieeScopeEl.onchange = () => {
        hzieeApi.setRunScope(hzieeScopeEl.value);
      };
    }
    const hzieeClearJsonBtn = getPanelEl("cg-hziee-clear-json");
    if (hzieeClearJsonBtn) {
      hzieeClearJsonBtn.onclick = () => {
        hzieeApi.setCourseConfig(null);
        const jsonEl = getPanelEl("cg-hziee-json");
        if (jsonEl) jsonEl.value = "";
        addUILog("info", "已清空导入的 HZIEE 清单", true);
        updateCourseList();
        updateStatusDisplay();
      };
    }
    const hzieeResetSubmitBtn = getPanelEl("cg-hziee-reset-submit");
    if (hzieeResetSubmitBtn) {
      hzieeResetSubmitBtn.onclick = () => {
        hzieeApi.resetSubmitted();
        updateStatusDisplay();
      };
    }
    const hzieeSectionEl = getPanelEl("cg-hziee-section");
    if (hzieeSectionEl && (hzieeGetEffectiveMode() === "hziee" || hzieeCourseConfig !== null)) {
      hzieeSectionEl.open = true;
    }
    const hzieeJsonInitEl = getPanelEl("cg-hziee-json");
    if (hzieeJsonInitEl && !hzieeJsonInitEl.value && hzieeCourseConfig !== null) {
      try {
        hzieeJsonInitEl.value = JSON.stringify(hzieeCourseConfig, null, 2);
      } catch (e) {}
    }
    syncHzieePanelState();
    // 停止抢课
const stopBtn = getPanelEl("cg-stop-btn");
if (stopBtn) {
stopBtn.onclick = () => {
        window.grab.stop();
        updateStatusDisplay();
      };
    }
    // 查看状态
const statusBtn = getPanelEl("cg-status-btn");
if (statusBtn) {
statusBtn.onclick = () => {
        window.grab.status();
      };
    }
    // 调试
const debugBtn = getPanelEl("cg-debug-btn");
if (debugBtn) {
debugBtn.onclick = () => {
        window.grab.debug();
      };
    }
    // 定时开抢
const scheduleBtn = getPanelEl("cg-schedule-btn");
if (scheduleBtn) {
scheduleBtn.onclick = handleScheduleSubmit;
    }
if (uiStatusIntervalId) {
clearInterval(uiStatusIntervalId);
    }
uiStatusIntervalId = setInterval(updateStatusDisplay, 1000);
  }
function normalizeStringEntriesInPlace(courses) {
if (!Array.isArray(courses) || Object.isFrozen(courses)) return;
for (let i = 0; i < courses.length; i++) {
if (typeof courses[i] === "string" && courses[i].trim()) {
const desc = Object.getOwnPropertyDescriptor(courses, i);
if (!desc || ("value" in desc && desc.writable === true)) {
courses[i] = { code: courses[i].trim(), priority: 999 };
        }
      }
    }
  }
function applyNormalizedEntriesInPlace(courses, normalized) {
if (!Array.isArray(courses) || Object.isFrozen(courses)) return;
for (let i = 0; i < normalized.length && i < courses.length; i++) {
if (courses[i] !== normalized[i]) {
const desc = Object.getOwnPropertyDescriptor(courses, i);
if (!desc || ("value" in desc && desc.writable === true)) {
courses[i] = normalized[i];
        }
      }
    }
  }
function restoreCustomRunCoursesIfNeeded() {
if (!customRunRestoreCourses || isRunning) return;
const snapshot = customRunRestoreCourses;
customRunRestoreCourses = null;
    if (
Array.isArray(TARGET_COURSES) &&
Object.isExtensible(TARGET_COURSES) &&
!Object.isFrozen(TARGET_COURSES)
    ) {
      TARGET_COURSES.length = 0;
TARGET_COURSES.push(...snapshot);
    }
  }
  function updateCourseList() {
const list = getPanelEl("cg-course-list");
if (!list) return;
normalizeStringEntriesInPlace(TARGET_COURSES);
syncEditingDraftFromInputs(true);
lastRenderedCoursesSig = serializeCourseList(TARGET_COURSES);
lastRenderedGlobalSig = serializeGlobalFilters();
const countBadge = getPanelEl("cg-course-count-badge");
if (TARGET_COURSES.length === 0 && hzieeCourseConfig !== null) {
const plan = hzieeBuildPlan(hzieeCourseConfig);
if (countBadge) {
countBadge.textContent =
plan && plan.kind === "items"
? `${plan.totalGroups} 门 · JSON`
: `${plan ? plan.totalChoices : 0} 志愿 · JSON`;
      }
list.className = "cg-course-list";
list.innerHTML = renderHzieePlanHTML(plan);
      return;
    }
if (countBadge) {
countBadge.textContent = `${TARGET_COURSES.length} 门`;
    }
    if (TARGET_COURSES.length === 0) {
list.className = "cg-course-list";
      list.innerHTML =
'<div class="cg-empty-state">暂无监控课程，请在上方输入课号或课程名添加</div>';
      return;
    }
const locked = isCourseMutationLocked();
const hasOpenEditor = editingCourseIndex !== null;
list.className = hasOpenEditor
? "cg-course-list cg-course-list-editing"
: "cg-course-list";
list.innerHTML = safeMap(TARGET_COURSES, (course, index) => {
const badge = getCourseBadgeInfo(course);
const isEditingThis = editingCourseIndex === index;
const editDisabledAttr = locked || hasOpenEditor ? " disabled" : "";
const removeDisabledAttr =
locked || (hasOpenEditor && !isEditingThis) ? " disabled" : "";
const hasOwnPriority =
course &&
typeof course === "object" &&
"priority" in course &&
course.priority !== undefined;
const priorityLabel = hasOwnPriority
? `P${escapeHtml(course.priority)}`
: "P-";
const filterHTML = `<div id="cg-course-filter-box-${index}">${renderCourseFilterSummaryHTML(course)}</div>`;
let editorHTML = "";
if (isEditingThis) {
const rawPriority = editingDraft
? editingDraft.priority
: hasOwnPriority
? String(course.priority)
            : "";
const rawReplace = editingDraft
? editingDraft.replace
: String(course.replaceCode || "");
const rawTime = editingDraft
? editingDraft.time
: Array.isArray(course.timeFilter)
? course.timeFilter.join(", ")
            : "";
const rawTeacher = editingDraft
? editingDraft.teacher
: Array.isArray(course.teacherFilter)
? course.teacherFilter.join(", ")
            : "";
editorHTML = `
<div class="cg-inline-editor" id="cg-inline-editor-${index}">
<div class="cg-inline-editor-grid">
<div class="cg-field">
<span class="cg-field-label">优先级</span>
<input type="number" class="cg-input cg-filter-input" id="cg-edit-priority-${index}" min="1" placeholder="正整数(≥1)" value="${escapeHtml(rawPriority)}">
                            </div>
<div class="cg-field">
<span class="cg-field-label">替换课号（可选）</span>
<input type="text" class="cg-input cg-filter-input" id="cg-edit-replace-${index}" placeholder="留空不替换" value="${escapeHtml(rawReplace)}">
                            </div>
                        </div>
<div class="cg-field">
<span class="cg-field-label">时间过滤（逗号分隔）</span>
<input type="text" class="cg-input cg-filter-input" id="cg-edit-time-${index}" placeholder="例: 星期一,第1-2节" value="${escapeHtml(rawTime)}">
                        </div>
<div class="cg-field">
<span class="cg-field-label">教师过滤（逗号分隔）</span>
<input type="text" class="cg-input cg-filter-input" id="cg-edit-teacher-${index}" placeholder="例: 张三,讲师" value="${escapeHtml(rawTeacher)}">
                        </div>
<div class="cg-btn-group" style="margin-top: 2px;">
<button class="cg-btn cg-btn-primary cg-btn-small" id="cg-save-edit-${index}" onclick="window.saveCourseEditUI(${index})" style="flex: 1;">💾 保存</button>
<button class="cg-btn cg-btn-secondary cg-btn-small" id="cg-cancel-edit-${index}" onclick="window.cancelCourseEditUI()" style="flex: 1;">↩ 返回</button>
                        </div>
                    </div>
                `;
      }
const editSvg =
'<svg class="cg-icon-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
const trashSvg =
'<svg class="cg-icon-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path></svg>';
const displayCode =
typeof course === "string"
? course.trim()
: course && course.code != null
? course.code
            : "";
      return `
                <div class="cg-course-item">
<div class="cg-course-main">
                        <div class="cg-course-info">
<div class="cg-course-code">
<span>${safeUIHtml(displayCode)}</span>
<span class="cg-badge">${priorityLabel}</span>
<span class="${badge.className}" id="cg-course-state-${index}">${safeUIHtml(badge.text)}</span>
                            </div>
                            ${filterHTML}
                        </div>
                        <div class="cg-course-actions">
<button class="cg-btn cg-btn-secondary cg-btn-small cg-icon-btn" id="cg-edit-btn-${index}" onclick="window.editCourseUI(${index})" title="编辑课程参数" aria-label="编辑课程参数"${editDisabledAttr}>${editSvg}</button>
<button class="cg-btn cg-btn-danger cg-btn-small cg-icon-btn" id="cg-remove-btn-${index}" onclick="window.removeCourseUI(${index})" title="移除课程" aria-label="移除课程"${removeDisabledAttr}>${trashSvg}</button>
                        </div>
                    </div>
${editorHTML}
                </div>
            `;
    }).join("");
if (editingCourseIndex !== null && TARGET_COURSES[editingCourseIndex]) {
const idx = editingCourseIndex;
const targetCourse = TARGET_COURSES[idx];
const hasOwnPrio =
"priority" in targetCourse && targetCourse.priority !== undefined;
if (!editingDraft) {
editingDraft = {
priority: hasOwnPrio ? String(targetCourse.priority) : "",
priorityBadInput: false,
replace: String(targetCourse.replaceCode || ""),
time: Array.isArray(targetCourse.timeFilter)
? targetCourse.timeFilter.join(", ")
: "",
teacher: Array.isArray(targetCourse.teacherFilter)
? targetCourse.teacherFilter.join(", ")
: "",
        };
      }
const pInput = getPanelEl(`cg-edit-priority-${idx}`);
const rInput = getPanelEl(`cg-edit-replace-${idx}`);
const tInput = getPanelEl(`cg-edit-time-${idx}`);
const mInput = getPanelEl(`cg-edit-teacher-${idx}`);
if (pInput) {
pInput.value = editingDraft.priority;
if (editingDraft.priorityBadInput) {
pInput.placeholder = "上次输入无效，请重输";
        }
pInput.onkeydown = (e) => {
          if (
e &&
(e.key === "Backspace" || e.key === "Delete") &&
!hasBadNumberInput(pInput) &&
String(pInput.value || "") === "" &&
editingDraft
          ) {
editingDraft.priorityBadInput = false;
pInput.placeholder = "正整数(≥1)";
          }
        };
pInput.oninput = () => {
if (editingDraft) {
editingDraft.priority = String(pInput.value || "");
editingDraft.priorityBadInput = hasBadNumberInput(pInput);
if (!editingDraft.priorityBadInput) {
pInput.placeholder = "正整数(≥1)";
            }
          }
        };
      }
if (rInput) {
rInput.value = editingDraft.replace;
rInput.oninput = () => {
if (editingDraft) editingDraft.replace = String(rInput.value || "");
        };
      }
if (tInput) {
tInput.value = editingDraft.time;
tInput.oninput = () => {
if (editingDraft) editingDraft.time = String(tInput.value || "");
        };
      }
if (mInput) {
mInput.value = editingDraft.teacher;
mInput.oninput = () => {
if (editingDraft) editingDraft.teacher = String(mInput.value || "");
        };
      }
editingInputEls = {
priority: pInput,
replace: rInput,
time: tInput,
teacher: mInput,
      };
const saveBtn = getPanelEl(`cg-save-edit-${idx}`);
if (saveBtn) saveBtn.onclick = () => window.saveCourseEditUI(idx);
const cancelBtn = getPanelEl(`cg-cancel-edit-${idx}`);
if (cancelBtn) cancelBtn.onclick = () => window.cancelCourseEditUI();
const editorEl = getPanelEl(`cg-inline-editor-${idx}`);
if (editorEl && typeof editorEl.scrollIntoView === "function") {
editorEl.scrollIntoView({ block: "nearest" });
      }
    } else {
editingInputEls = null;
    }
for (let i = 0; i < TARGET_COURSES.length; i++) {
const editBtn = getPanelEl(`cg-edit-btn-${i}`);
if (editBtn) editBtn.onclick = () => window.editCourseUI(i);
const removeBtn = getPanelEl(`cg-remove-btn-${i}`);
if (removeBtn) removeBtn.onclick = () => window.removeCourseUI(i);
    }
  }
function verifyListConsistencyBeforeAction() {
const currentListSig = serializeCourseList(TARGET_COURSES);
if (editingCourseIndex !== null) {
      if (
currentListSig !== editingListBaseSig ||
TARGET_COURSES[editingCourseIndex] !== editingTargetRef ||
serializeCourse(editingTargetRef) !== editingBaseSig
      ) {
resetInlineEditor();
        updateCourseList();
        addUILog(
          "warning",
"检测到课程列表已被外部修改，已关闭过期编辑并刷新列表",
true,
        );
        return false;
      }
} else if (
lastRenderedCoursesSig &&
currentListSig !== lastRenderedCoursesSig
    ) {
      updateCourseList();
      addUILog(
        "warning",
"检测到课程列表已被外部修改，已自动刷新，请重新操作",
true,
      );
      return false;
    }
    return true;
  }
  // 删除课程（UI调用）
  window.removeCourseUI = (index) => {
if (!isCurrentInstanceActive()) {
      return false;
    }
if (!guardCourseMutation("删除课程")) {
      return false;
    }
if (!verifyListConsistencyBeforeAction()) {
      return false;
    }
if (editingCourseIndex !== null && editingCourseIndex !== index) {
addUILog("warning", "请先保存或返回当前正在编辑的课程", true);
      return false;
    }
if (!Number.isInteger(index) || index < 0) {
      return false;
    }
    const course = TARGET_COURSES[index];
if (!course) return false;
if (Object.isFrozen(TARGET_COURSES) || Object.isSealed(TARGET_COURSES)) {
addUILog("warning", "当前课程列表为只读或密封状态，无法删除课程", true);
alert("当前课程列表为只读或密封状态，无法删除课程！");
      return false;
    }
const ok =
typeof confirm === "function"
? confirm(`确定要移除课程 ${course.code} 吗？`)
: true;
if (ok) {
resetInlineEditor();
      TARGET_COURSES.splice(index, 1);
      updateCourseList();
      updateStatusDisplay();
addUILog("warning", `已删除课程: ${course.code}`, true);
      return true;
    }
    return false;
  };
window.saveCourseEditUI = (index) => {
if (!isCurrentInstanceActive()) {
      return false;
    }
if (!guardCourseMutation("保存课程修改")) {
      return false;
    }
if (editingCourseIndex === null) {
addUILog("warning", "当前没有正在编辑的课程", true);
      return false;
    }
const currentListSig = serializeCourseList(TARGET_COURSES);
const snapshotChanged =
currentListSig !== editingListBaseSig ||
TARGET_COURSES[editingCourseIndex] !== editingTargetRef ||
serializeCourse(editingTargetRef) !== editingBaseSig;
if (snapshotChanged) {
resetInlineEditor();
      updateCourseList();
      updateStatusDisplay();
      addUILog(
        "warning",
"课程列表已被外部修改，已拒绝过期保存以防止覆盖其他课程",
true,
      );
      return false;
    }
if (!Number.isInteger(index) || editingCourseIndex !== index) {
syncEditingDraftFromInputs();
      addUILog(
        "warning",
"保存目标与当前正在编辑的课程不一致，已保留当前未保存草稿",
true,
      );
      return false;
    }
    const course = TARGET_COURSES[index];
const uiRoot = getActivePanelRoot();
const pInput = getPanelEl(`cg-edit-priority-${index}`, uiRoot);
const rInput = getPanelEl(`cg-edit-replace-${index}`, uiRoot);
const tInput = getPanelEl(`cg-edit-time-${index}`, uiRoot);
const mInput = getPanelEl(`cg-edit-teacher-${index}`, uiRoot);
    if (
!isCorePanelDOMIntact(uiRoot) ||
!isInlineEditorDOMIntact(uiRoot) ||
!pInput ||
!rInput ||
!tInput ||
!mInput
    ) {
syncEditingDraftFromInputs(true);
if (isCorePanelDOMIntact(uiRoot)) {
        updateCourseList();
        updateStatusDisplay();
        log(
"⚠️ 检测到编辑表单节点曾被外部重建或移除，已恢复未保存草稿，请确认后再次点击保存",
          "warning",
        );
      } else {
        log(
"⚠️ 编辑面板当前未挂载，请先调用 showGrabberUI() 恢复面板后再保存",
          "warning",
        );
      }
      return false;
    }
const rawPriorityVal = String(pInput.value == null ? "" : pInput.value);
const badEditPrio = isEffectivePriorityBadInput(
pInput,
editingDraft && editingDraft.priorityBadInput,
    );
const mutations = [];
if (badEditPrio || rawPriorityVal !== editingInitialPriorityText) {
const parsedPriority = badEditPrio
? null
: parsePositiveIntegerPriority(rawPriorityVal);
if (parsedPriority === null) {
syncEditingDraftFromInputs();
addUILog("warning", "优先级必须为大于等于 1 的正整数", true);
alert("优先级必须为大于等于 1 的正整数！");
        return false;
      }
mutations.push({ key: "priority", op: "set", value: parsedPriority });
    }
const rawReplaceVal = rInput ? rInput.value : "";
if (rawReplaceVal !== editingInitialReplaceText) {
const nextReplace = rawReplaceVal.trim();
if (nextReplace) {
mutations.push({ key: "replaceCode", op: "set", value: nextReplace });
      } else {
mutations.push({ key: "replaceCode", op: "delete" });
      }
    }
const rawTimeVal = tInput ? tInput.value : "";
if (rawTimeVal !== editingInitialTimeText) {
const parsedTime = safeParseFilterInput(rawTimeVal);
if (parsedTime.length > 0) {
mutations.push({ key: "timeFilter", op: "set", value: parsedTime });
      } else {
mutations.push({ key: "timeFilter", op: "delete" });
      }
    }
const rawTeacherVal = mInput ? mInput.value : "";
if (rawTeacherVal !== editingInitialTeacherText) {
const parsedTeacher = safeParseFilterInput(rawTeacherVal);
if (parsedTeacher.length > 0) {
mutations.push({
key: "teacherFilter",
op: "set",
value: parsedTeacher,
        });
      } else {
mutations.push({ key: "teacherFilter", op: "delete" });
      }
    }
if (!canApplyCourseMutations(course, mutations)) {
syncEditingDraftFromInputs();
      addUILog(
        "warning",
"当前课程对象存在只读、不可删或不可扩展限制（如 Object.seal / Object.freeze），已拒绝部分写入并保留草稿",
true,
      );
alert("当前课程对象为只读或密封状态，无法保存该修改！");
      return false;
    }
for (let i = 0; i < mutations.length; i++) {
const m = mutations[i];
if (m.op === "delete") {
delete course[m.key];
      } else {
course[m.key] = m.value;
      }
    }
resetInlineEditor();
    updateCourseList();
    updateStatusDisplay();
addUILog("info", `已更新课程 ${course.code} 的配置`, true);
    return true;
  };
window.cancelCourseEditUI = () => {
if (!isCurrentInstanceActive()) {
      return false;
    }
resetInlineEditor();
    updateCourseList();
    updateStatusDisplay();
    return true;
  };
  window.editCourseUI = (index) => {
if (!isCurrentInstanceActive()) {
      return false;
    }
if (!guardCourseMutation("编辑课程")) {
      return false;
    }
if (!verifyListConsistencyBeforeAction()) {
      return false;
    }
if (editingCourseIndex !== null) {
syncEditingDraftFromInputs();
if (editingCourseIndex === index) {
        log(
"⚠️ 当前课程已在编辑中，请点击「保存」或「返回」结束编辑",
          "warning",
        );
      } else {
log("⚠️ 请先保存或返回当前正在编辑的课程", "warning");
      }
      return false;
    }
if (!Number.isInteger(index) || index < 0) return false;
normalizeStringEntriesInPlace(TARGET_COURSES);
    const course = TARGET_COURSES[index];
if (!course || typeof course !== "object") {
addUILog("warning", "当前课程项为只读字符串或无效对象，无法行内编辑", true);
      return false;
    }
const listEl = getPanelEl("cg-course-list");
if (listEl) {
const hasOwnPriority =
"priority" in course && course.priority !== undefined;
editingCourseIndex = index;
editingTargetRef = course;
editingBaseSig = serializeCourse(course);
editingListBaseSig = serializeCourseList(TARGET_COURSES);
editingInitialPriorityText = hasOwnPriority
? String(course.priority)
        : "";
editingInitialReplaceText = String(course.replaceCode || "");
editingInitialTimeText = Array.isArray(course.timeFilter)
? course.timeFilter.join(", ")
        : "";
editingInitialTeacherText = Array.isArray(course.teacherFilter)
? course.teacherFilter.join(", ")
        : "";
editingDraft = {
priority: editingInitialPriorityText,
priorityBadInput: false,
replace: editingInitialReplaceText,
time: editingInitialTimeText,
teacher: editingInitialTeacherText,
      };
editingInputEls = null;
      updateCourseList();
      updateStatusDisplay();
      return true;
    }
    log(
"⚠️ 控制面板当前未挂载，请先调用 showGrabberUI() 恢复面板后再编辑课程",
      "warning",
    );
    return false;
  };
  function updateStatusDisplay() {
if (!isCurrentInstanceActive()) {
if (uiStatusIntervalId) {
clearInterval(uiStatusIntervalId);
uiStatusIntervalId = null;
      }
      return;
    }
if (!isRunning && customRunRestoreCourses) {
restoreCustomRunCoursesIfNeeded();
    }
const mountedUi = getActivePanelRoot();
    if (
mountedUi &&
mountedUi.style.display !== "none" &&
!isCreatingUI &&
!isCorePanelDOMIntact(mountedUi)
    ) {
      createUI();
      return;
    }
const statusText = getPanelEl("cg-status-text");
const minText = getPanelEl("cg-minimized-text");
const minDot = getPanelEl("cg-minimized-dot");
const attemptsEl = getPanelEl("cg-metric-attempts");
const activeEl = getPanelEl("cg-metric-active");
const selectedEl = getPanelEl("cg-metric-selected");
const displayedActive = isRunning ? activeCourses.size : 0;
const hzieePlanForMetrics =
hzieeCourseConfig !== null ? hzieeBuildPlan(hzieeCourseConfig) : null;
const totalConfigured =
TARGET_COURSES.length > 0
? TARGET_COURSES.length
: hzieePlanForMetrics
? hzieePlanForMetrics.totalGroups
: 0;
const progressTotal = Math.max(
totalConfigured,
selectedCourses.size + displayedActive,
    );
const locked = isCourseMutationLocked();
if (attemptsEl) attemptsEl.textContent = String(attemptCount);
if (activeEl) activeEl.textContent = String(displayedActive);
if (selectedEl) selectedEl.textContent = String(selectedCourses.size);
    if (statusText) {
      if (isRunning) {
        statusText.innerHTML = '<span class="cg-status-dot"></span>运行中';
        statusText.className = "cg-badge-running";
} else if (isScheduled) {
statusText.textContent = "定时待命";
statusText.className = "cg-badge-warning";
} else if (Date.now() < getEffectiveCooldownUntil()) {
statusText.textContent = "收尾冷却中";
statusText.className = "cg-badge-warning";
      } else {
        statusText.textContent = "未运行";
        statusText.className = "";
      }
    }
if (minText) {
      if (isRunning) {
minText.textContent = `抢课中 · 已选 ${selectedCourses.size}/${progressTotal}`;
} else if (isScheduled) {
minText.textContent = "自动抢课 · 定时待命";
      } else {
minText.textContent = `自动抢课 · 待命 (${totalConfigured})`;
      }
    }
if (minDot) {
minDot.className = isRunning
? "cg-status-dot"
: isScheduled
? "cg-status-dot cg-status-dot-scheduled"
: "cg-status-dot cg-status-dot-idle";
    }
const hasUnsavedEdit = editingCourseIndex !== null;
syncHzieePanelState();
const startBtn = getPanelEl("cg-start-btn");
if (startBtn)
startBtn.disabled = Boolean(locked || hasUnsavedEdit);
const stopBtn = getPanelEl("cg-stop-btn");
if (stopBtn) stopBtn.disabled = !isRunning;
const addBtn = getPanelEl("cg-add-course");
if (addBtn) addBtn.disabled = Boolean(locked || hasUnsavedEdit);
const scheduleBtn = getPanelEl("cg-schedule-btn");
if (scheduleBtn) {
const wantScheduleText = isScheduled ? "⏰ 撤回" : "⏰ 设定";
const wantScheduleHandler = isScheduled
? cancelScheduledStart
: handleScheduleSubmit;
if (scheduleBtn.textContent !== wantScheduleText) {
scheduleBtn.textContent = wantScheduleText;
      }
if (scheduleBtn.onclick !== wantScheduleHandler) {
scheduleBtn.onclick = wantScheduleHandler;
      }
scheduleBtn.disabled = isScheduled
? false
: Boolean(isRunning || hasUnsavedEdit);
    }
const timerEl = getPanelEl("cg-timer-display");
if (timerEl) {
if (isScheduled && scheduledTime) {
if (timerEl.style.display !== "block") {
timerEl.style.display = "block";
timerEl.className = "cg-timer-display cg-timer-active";
        }
const remain = scheduledTime - new Date();
if (remain > 0) {
updateCountdown(remain);
        }
} else if (timerEl.style.display === "block") {
timerEl.style.display = "none";
timerEl.style.animation = "";
      }
    }
const currentListSig = serializeCourseList(TARGET_COURSES);
const currentGlobalSig = serializeGlobalFilters();
if (editingCourseIndex !== null) {
const listChanged =
currentListSig !== editingListBaseSig ||
TARGET_COURSES[editingCourseIndex] !== editingTargetRef ||
serializeCourse(editingTargetRef) !== editingBaseSig;
if (locked || listChanged) {
resetInlineEditor();
        updateCourseList();
if (listChanged) {
          addUILog(
            "warning",
"检测到课程列表已被外部修改，已关闭未保存的行内编辑并刷新列表",
true,
          );
        } else {
          addUILog(
            "warning",
"检测到抢课运行或在途收尾冷却已启动，已关闭未保存的行内编辑草稿",
true,
          );
        }
const refreshedLocked = isCourseMutationLocked();
if (startBtn) startBtn.disabled = Boolean(refreshedLocked);
if (addBtn) addBtn.disabled = refreshedLocked;
if (scheduleBtn) {
scheduleBtn.disabled = isScheduled ? false : Boolean(isRunning);
        }
        return;
      }
const liveUi = getActivePanelRoot();
if (isCorePanelDOMIntact(liveUi) && !isInlineEditorDOMIntact(liveUi)) {
syncEditingDraftFromInputs(true);
        updateCourseList();
        return;
      }
if (currentGlobalSig !== lastRenderedGlobalSig) {
lastRenderedGlobalSig = currentGlobalSig;
for (let i = 0; i < TARGET_COURSES.length; i++) {
const filterBox = getPanelEl(`cg-course-filter-box-${i}`);
if (filterBox) {
filterBox.innerHTML = renderCourseFilterSummaryHTML(
TARGET_COURSES[i],
            );
          }
        }
      }
} else if (
currentListSig !== lastRenderedCoursesSig ||
currentGlobalSig !== lastRenderedGlobalSig
    ) {
      updateCourseList();
      return;
    }
const hasOpenEditor = editingCourseIndex !== null;
for (let i = 0; i < TARGET_COURSES.length; i++) {
const badgeEl = getPanelEl(`cg-course-state-${i}`);
if (badgeEl) {
const info = getCourseBadgeInfo(TARGET_COURSES[i]);
const safeText = sanitizeUITextForHostDOM(info.text);
if (badgeEl.textContent !== safeText) badgeEl.textContent = safeText;
if (badgeEl.className !== info.className)
badgeEl.className = info.className;
      }
const editBtn = getPanelEl(`cg-edit-btn-${i}`);
const removeBtn = getPanelEl(`cg-remove-btn-${i}`);
if (editBtn) editBtn.disabled = Boolean(locked || hasOpenEditor);
if (removeBtn) {
removeBtn.disabled = Boolean(
locked || (hasOpenEditor && editingCourseIndex !== i),
        );
      }
    }
  }
function clearUILogs() {
const logArea = getPanelEl("cg-log-area");
if (logArea) {
if (typeof logArea.removeChild === "function") {
while (logArea.firstChild) {
          logArea.removeChild(logArea.firstChild);
        }
      }
logArea.innerHTML = "";
if (Array.isArray(logArea.children)) {
logArea.children.length = 0;
      }
    }
uiLogEntries = [];
uiLogEpoch += 1;
  }
function formatUILogEntryText(entry) {
return entry.count > 1
? `[${entry.time}] ${entry.safeMessage} ×${entry.count}`
: `[${entry.time}] ${entry.safeMessage}`;
  }
function hydrateUILogs() {
const logArea = getPanelEl("cg-log-area");
    if (!logArea) return;
logArea.innerHTML = "";
if (Array.isArray(logArea.children)) {
logArea.children.length = 0;
    }
for (let i = 0; i < uiLogEntries.length; i++) {
const entry = uiLogEntries[i];
      const logItem = document.createElement("div");
logItem.className = `cg-log-item cg-log-${entry.type}`;
logItem.textContent = formatUILogEntryText(entry);
      logArea.appendChild(logItem);
entry.el = logItem;
    }
    logArea.scrollTop = logArea.scrollHeight;
  }
function addUILog(type, message, forceNewEpoch = false) {
const logArea = getPanelEl("cg-log-area");
const safeMessage = sanitizeUITextForHostDOM(message);
    const time = new Date().toLocaleTimeString();
const isMilestone =
Boolean(forceNewEpoch) || type === "success" || type === "error";
if (isMilestone) {
uiLogEpoch += 1;
    } else {
const sigKey = `${type}::${safeMessage}`;
const minIdx = Math.max(0, uiLogEntries.length - 30);
for (let i = uiLogEntries.length - 1; i >= minIdx; i--) {
const entry = uiLogEntries[i];
if (entry.epoch !== uiLogEpoch) {
          break;
        }
if (entry.key === sigKey) {
entry.count += 1;
entry.time = time;
if (entry.el) {
entry.el.textContent = formatUILogEntryText(entry);
          }
if (logArea) {
            logArea.scrollTop = logArea.scrollHeight;
          }
          return;
        }
      }
    }
let logItem = null;
if (logArea) {
logItem = document.createElement("div");
      logItem.className = `cg-log-item cg-log-${type}`;
logItem.textContent = `[${time}] ${safeMessage}`;
      logArea.appendChild(logItem);
      logArea.scrollTop = logArea.scrollHeight;
    }
const entryEpoch = isMilestone ? ++uiLogEpoch : uiLogEpoch;
uiLogEntries.push({
el: logItem,
type: type,
time: time,
safeMessage: safeMessage,
epoch: entryEpoch,
key: `${type}::${safeMessage}`,
count: 1,
    });
while (uiLogEntries.length > 100) {
uiLogEntries.shift();
    }
if (logArea) {
while (logArea.children && logArea.children.length > 100) {
if (typeof logArea.removeChild === "function" && logArea.firstChild) {
          logArea.removeChild(logArea.firstChild);
} else if (Array.isArray(logArea.children)) {
logArea.children.shift();
        } else {
          break;
        }
      }
    }
  }
function consumeExpiredScheduleSilently() {
if (!isScheduled || !scheduledTime) return false;
if (scheduledTime - new Date() > 0) return false;
    if (schedulerIntervalId) {
      clearInterval(schedulerIntervalId);
schedulerIntervalId = null;
    }
    isScheduled = false;
    scheduledTime = null;
const runningTimerEl = getPanelEl("cg-timer-display");
if (runningTimerEl) {
runningTimerEl.style.display = "none";
runningTimerEl.style.animation = "";
    }
const runningBtn = getPanelEl("cg-schedule-btn");
if (runningBtn) {
runningBtn.textContent = "⏰ 设定";
runningBtn.onclick = handleScheduleSubmit;
    }
    return true;
  }
function bindRuntimeLogHook() {
uiLogHook = function (type, message, courseCode) {
const msgStr = String(message == null ? "" : message);
      if (
msgStr.startsWith("🔄 检测到需要替换课程 ") ||
msgStr === "找到退选按钮，正在点击..."
      ) {
extendMutationCooldown(Date.now() + 4200);
} else if (
msgStr === "正在点击确定按钮..." ||
msgStr.startsWith("✅ 退选成功，立即选择新课程")
      ) {
extendMutationCooldown(Date.now() + 4000);
} else if (
msgStr === "找到选课元素，正在点击..." ||
msgStr === "已点击确认按钮"
      ) {
extendMutationCooldown(Date.now() + 5000);
      }
if (!isCurrentInstanceActive()) {
        return;
      }
if (msgStr === "⏹️ 抢课脚本已停止") {
consumeExpiredScheduleSilently();
restoreCustomRunCoursesIfNeeded();
      }
const isSyncMilestone =
msgStr.startsWith("🚀 开始监控") ||
msgStr === "⏹️ 抢课脚本已停止" ||
msgStr.startsWith("已达到最大尝试次数") ||
msgStr === "所有课程已完成" ||
msgStr.startsWith("⏰ 定时") ||
msgStr.startsWith("✅ 已添加课程 ") ||
msgStr.startsWith("🗑️ 已从监控列表中移除课程 ") ||
msgStr === "✅ 已更新课程配置" ||
msgStr.startsWith("🎊 确认选课成功:");
const needsDeferredSync =
msgStr.includes("所有教学班都存在时间冲突") ||
(msgStr.startsWith("❌ 课程 ") && msgStr.includes("停止该课程抢课")) ||
msgStr.startsWith("🎊 确认选课成功:");
const skipInPanel =
/^第 \d+ 次尝试抢课(?:\s|$)/.test(msgStr) ||
msgStr.startsWith("🔍 过滤器检查 -") ||
msgStr.startsWith("   ");
if (!skipInPanel) {
        const prefix = courseCode ? `[${courseCode}] ` : "";
addUILog(type, prefix + msgStr, isSyncMilestone);
      }
if (isSyncMilestone) {
        updateStatusDisplay();
      }
if (needsDeferredSync && typeof Promise !== "undefined") {
Promise.resolve().then(() => {
          updateStatusDisplay();
        });
      }
    };
  }
function wrapInstanceMethod(obj, key, fallbackReturn, guardFn) {
if (!obj || typeof obj[key] !== "function") return;
const rawFn = obj[key]._cgRawFn || obj[key]._cgRawStart || obj[key];
if (obj[key]._cgGuardInstanceId === currentInstanceId) return;
const wrapped = function (...args) {
if (!isCurrentInstanceActive()) {
        console.warn(
`[抢课脚本] 该 grab.${key} 引用属于已被替换的旧脚本实例，操作已忽略`,
        );
return fallbackReturn;
      }
if (typeof guardFn === "function" && guardFn(...args) === false) {
return fallbackReturn;
      }
return rawFn.apply(this, args);
    };
wrapped._cgRawFn = rawFn;
wrapped._cgGuardInstanceId = currentInstanceId;
obj[key] = wrapped;
  }
function validateAndNormalizeCourses(courses) {
if (!Array.isArray(courses)) {
log("⚠️ 课程列表参数必须为数组", "warning");
      return null;
    }
const normalized = [];
const seenCodes = new Set();
const pendingMutations = [];
for (let i = 0; i < courses.length; i++) {
if (!(i in courses)) {
log("⚠️ 课程配置列表中包含数组空洞，已拒绝写入", "warning");
    return null;
  }
const item = courses[i];
if (typeof item === "string") {
const trimmed = item.trim();
if (!trimmed) {
log("⚠️ 课程配置中包含空白课程号，已拒绝写入", "warning");
          return null;
        }
if (seenCodes.has(trimmed)) {
log(`⚠️ 课程配置中包含重复课程号: ${trimmed}，已拒绝写入`, "warning");
          return null;
        }
seenCodes.add(trimmed);
normalized.push({ code: trimmed, priority: 999 });
        continue;
      }
if (!item || typeof item !== "object" || Array.isArray(item)) {
log("⚠️ 课程配置项必须为包含非空 code 的对象或课程号字符串", "warning");
        return null;
      }
const rawCode = item.code;
if (typeof rawCode !== "string" || !rawCode.trim()) {
log("⚠️ 课程配置中包含空或非字符串的 code，已拒绝写入", "warning");
        return null;
      }
const trimmed = rawCode.trim();
if (seenCodes.has(trimmed)) {
log(`⚠️ 课程配置中包含重复课程号: ${trimmed}，已拒绝写入`, "warning");
        return null;
      }
if (rawCode !== trimmed) {
if (!canApplyCourseMutations(item, [{ key: "code", op: "set" }])) {
log(`⚠️ 只读课程对象包含首尾空白课号 (${rawCode})，已拒绝写入`, "warning");
          return null;
        }
pendingMutations.push({ obj: item, key: "code", op: "set", val: trimmed });
      }
      if (
item.priority !== undefined &&
(typeof item.priority !== "number" || !Number.isFinite(item.priority))
      ) {
log("⚠️ 课程 priority 必须为有效有限数字，已拒绝写入", "warning");
        return null;
      }
      if (
item.replaceCode !== undefined &&
item.replaceCode !== null &&
item.replaceCode !== ""
      ) {
if (typeof item.replaceCode !== "string" || !item.replaceCode.trim()) {
log("⚠️ 课程配置中包含空白或非字符串的 replaceCode，已拒绝写入", "warning");
          return null;
        }
const trimmedReplace = item.replaceCode.trim();
if (item.replaceCode !== trimmedReplace) {
if (!canApplyCourseMutations(item, [{ key: "replaceCode", op: "set" }])) {
log("⚠️ 只读课程对象包含首尾空白 replaceCode，已拒绝写入", "warning");
            return null;
          }
pendingMutations.push({
obj: item,
key: "replaceCode",
op: "set",
val: trimmedReplace,
          });
        }
} else if (item.replaceCode === "" || item.replaceCode === null) {
if (canApplyCourseMutations(item, [{ key: "replaceCode", op: "delete" }])) {
pendingMutations.push({ obj: item, key: "replaceCode", op: "delete" });
        }
      }
for (const filterKey of ["timeFilter", "teacherFilter"]) {
const fVal = item[filterKey];
if (fVal !== undefined && fVal !== null) {
if (!Array.isArray(fVal)) {
log(`⚠️ 课程 ${filterKey} 必须为字符串数组，已拒绝写入`, "warning");
            return null;
          }
for (let j = 0; j < fVal.length; j++) {
if (typeof fVal[j] !== "string" || !fVal[j].trim()) {
log(`⚠️ 课程 ${filterKey} 不能包含空白或非字符串关键词，已拒绝写入`, "warning");
              return null;
            }
          }
        }
      }
seenCodes.add(trimmed);
normalized.push(item);
    }
for (let i = 0; i < pendingMutations.length; i++) {
const m = pendingMutations[i];
if (m.op === "delete") {
delete m.obj[m.key];
      } else {
m.obj[m.key] = m.val;
      }
    }
return normalized;
  }
function extractCourseContractObject(src) {
if (typeof src === "string") {
return { code: src.trim(), priority: 999 };
    }
if (!src || typeof src !== "object" || Array.isArray(src)) {
return src;
    }
const out = {
code: src.code,
priority: "priority" in src && src.priority !== undefined ? src.priority : 999,
  };
if ("replaceCode" in src && src.replaceCode !== undefined) {
out.replaceCode = src.replaceCode;
    }
if ("timeFilter" in src && src.timeFilter !== undefined) {
out.timeFilter = src.timeFilter;
    }
if ("teacherFilter" in src && src.teacherFilter !== undefined) {
out.teacherFilter = src.teacherFilter;
    }
return out;
  }
function isPersistentQueueStructurallySafe(courses) {
if (!Array.isArray(courses)) return false;
  const seen = new Set();
for (let i = 0; i < courses.length; i++) {
if (!(i in courses)) {
log("⚠️ 当前课程队列中包含数组空洞，请先修复队列后再操作", "warning");
      return false;
    }
const entry = courses[i];
    if (
typeof entry !== "string" &&
(!entry || typeof entry !== "object" || Array.isArray(entry))
    ) {
log("⚠️ 当前课程队列中包含空值或非法元素，请先修复队列后再操作", "warning");
      return false;
    }
const entryCode = typeof entry === "string" ? entry : entry.code;
if (typeof entryCode !== "string" || !entryCode.trim()) {
log("⚠️ 当前课程队列中包含空白或非字符串课号，请先修复队列后再操作", "warning");
      return false;
    }
const tr = entryCode.trim();
if (seen.has(tr)) {
log(`⚠️ 当前课程队列中存在重复课程号: ${tr}，请先修复队列后再操作`, "warning");
      return false;
    }
seen.add(tr);
  }
  return true;
  }
  function interceptLogs() {
if (!isCurrentInstanceActive()) {
      return;
    }
normalizeStringEntriesInPlace(TARGET_COURSES);
bindRuntimeLogHook();
window.log = log;
if (window.grab) {
if (typeof window.grab.start === "function") {
const rawStart =
window.grab.start._cgRawFn ||
window.grab.start._cgRawStart ||
window.grab.start;
if (window.grab.start._cgGuardInstanceId !== currentInstanceId) {
const wrappedStart = function (customCourses = null) {
if (!isCurrentInstanceActive()) {
              console.warn(
"[抢课脚本] 该 grab.start 引用属于已被替换的旧脚本实例，操作已忽略",
              );
              return false;
            }
if (editingCourseIndex !== null) {
              log(
"⚠️ 当前有正在编辑但尚未保存的课程，请先保存或返回后再启动抢课",
                "warning",
              );
              return false;
            }
const cooldownRemainMs = getEffectiveCooldownUntil() - Date.now();
if (cooldownRemainMs > 0) {
const remainSec = Math.max(1, Math.ceil(cooldownRemainMs / 1000));
              log(
`⏳ 仍有在途选退课操作正在收尾冷却（约剩 ${remainSec}s），请稍候再启动抢课`,
                "warning",
              );
              return false;
            }
            if (!isRunning) {
if (
hzieeGetEffectiveMode() === "hziee" &&
(hzieeIsConfigObject(customCourses) ||
(customCourses == null &&
TARGET_COURSES.length === 0 &&
hzieeCourseConfig !== null))
) {
return rawStart.call(this, customCourses);
}
if (customCourses !== null && customCourses !== undefined) {
if (!Array.isArray(customCourses)) {
log("⚠️ 课程列表参数必须为数组", "warning");
                  return false;
                }
if (customCourses.length === 0) {
log("⚠️ 传入的课程列表不能为空！", "warning");
                  return false;
                }
if (!isPersistentQueueStructurallySafe(TARGET_COURSES)) {
                  return false;
                }
normalizeStringEntriesInPlace(TARGET_COURSES);
const rawMergedList = [];
const matchedExistingList = [];
for (let i = 0; i < customCourses.length; i++) {
const origInput = customCourses[i];
                  if (
typeof origInput !== "string" &&
(!origInput ||
typeof origInput !== "object" ||
Array.isArray(origInput))
                  ) {
                    log(
"⚠️ 课程配置项必须为包含非空 code 的对象或课程号字符串",
                      "warning",
                    );
                    return false;
                  }
const rawCode =
typeof origInput === "string" ? origInput : origInput.code;
if (typeof rawCode !== "string" || !rawCode.trim()) {
log("⚠️ 课程配置中包含空白或非字符串的课程号，已拒绝启动", "warning");
                    return false;
                  }
const lookupCode = rawCode.trim();
const matches = Array.isArray(TARGET_COURSES)
? safeFilter(TARGET_COURSES, (c) => {
const cCode =
typeof c === "string"
? c
: c && typeof c === "object"
? c.code
                              : "";
                        return (
typeof cCode === "string" &&
cCode.trim() === lookupCode
                        );
})
: [];
if (matches.length > 1) {
                    log(
`⚠️ 当前课程队列中存在重复课程号: ${lookupCode}，已拒绝启动`,
                      "warning",
                    );
                    return false;
                  }
const existing = matches.length === 1 ? matches[0] : null;
matchedExistingList.push(existing);
if (!existing) {
rawMergedList.push(extractCourseContractObject(origInput));
                    continue;
                  }
const merged = extractCourseContractObject(existing);
merged.code = lookupCode;
if (typeof origInput === "object") {
if ("priority" in origInput && origInput.priority !== undefined) {
merged.priority = origInput.priority;
                    }
if ("replaceCode" in origInput) {
                      if (
origInput.replaceCode === "" ||
origInput.replaceCode === null ||
origInput.replaceCode === undefined
                      ) {
delete merged.replaceCode;
                      } else {
merged.replaceCode = origInput.replaceCode;
                      }
                    }
for (const fKey of ["timeFilter", "teacherFilter"]) {
if (fKey in origInput) {
                        if (
origInput[fKey] === null ||
origInput[fKey] === undefined
                        ) {
delete merged[fKey];
                        } else {
merged[fKey] = origInput[fKey];
                        }
                      }
                    }
                  }
rawMergedList.push(merged);
                }
const effectiveCustom =
validateAndNormalizeCourses(rawMergedList);
if (!effectiveCustom || effectiveCustom.length === 0) {
                  return false;
                }
let needsTempOverlay = false;
for (let i = 0; i < effectiveCustom.length; i++) {
const existing = matchedExistingList[i];
                  if (
!existing ||
Boolean(existing.replaceCode) !== Boolean(effectiveCustom[i].replaceCode) ||
serializeCourse(effectiveCustom[i]) !==
serializeCourse(existing)
                  ) {
needsTempOverlay = true;
                    break;
                  }
                }
if (!needsTempOverlay) {
return rawStart.call(this, effectiveCustom);
                }
                if (
!Object.isExtensible(TARGET_COURSES) ||
Object.isFrozen(TARGET_COURSES)
                ) {
log("⚠️ 当前课程列表不可修改，无法挂载临时自定义课程配置", "warning");
                  return false;
                }
customRunRestoreCourses = Array.from(TARGET_COURSES);
const customMap = new Map(
effectiveCustom.map((c) => [c.code, c]),
                );
const overlaid = [];
for (let i = 0; i < customRunRestoreCourses.length; i++) {
const orig = customRunRestoreCourses[i];
const origCode =
orig &&
typeof orig === "object" &&
typeof orig.code === "string"
? orig.code.trim()
                      : "";
if (customMap.has(origCode)) {
overlaid.push(customMap.get(origCode));
customMap.delete(origCode);
                  } else {
overlaid.push(orig);
                  }
                }
for (const extra of customMap.values()) {
overlaid.push(extra);
                }
                TARGET_COURSES.length = 0;
TARGET_COURSES.push(...overlaid);
                try {
return rawStart.call(this, effectiveCustom);
} finally {
                  if (!isRunning) {
restoreCustomRunCoursesIfNeeded();
                  }
                }
              }
if (Array.isArray(TARGET_COURSES) && TARGET_COURSES.length > 0) {
const normalizedDefault =
validateAndNormalizeCourses(TARGET_COURSES);
if (!normalizedDefault) {
                  return false;
                }
applyNormalizedEntriesInPlace(TARGET_COURSES, normalizedDefault);
const hasMissingPrio = TARGET_COURSES.some(
(c) => c && typeof c === "object" && c.priority === undefined,
  );
  if (
hasMissingPrio &&
Object.isExtensible(TARGET_COURSES) &&
!Object.isFrozen(TARGET_COURSES)
  ) {
customRunRestoreCourses = Array.from(TARGET_COURSES);
for (let i = 0; i < TARGET_COURSES.length; i++) {
const cur = TARGET_COURSES[i];
if (cur && typeof cur === "object" && cur.priority === undefined) {
TARGET_COURSES[i] = extractCourseContractObject(cur);
      }
    }
    try {
return rawStart.call(this, customCourses);
} finally {
      if (!isRunning) {
restoreCustomRunCoursesIfNeeded();
      }
    }
  }
              }
            }
return rawStart.call(this, customCourses);
          };
wrappedStart._cgRawFn = rawStart;
wrappedStart._cgGuardInstanceId = currentInstanceId;
window.grab.start = wrappedStart;
        }
      }
wrapInstanceMethod(window.grab, "debug", []);
if (typeof window.grab.addCourse === "function") {
const rawAddCourse =
window.grab.addCourse._cgRawFn || window.grab.addCourse;
if (window.grab.addCourse._cgGuardInstanceId !== currentInstanceId) {
const wrappedAddCourse = function (courseCode, priority = 999) {
if (!isCurrentInstanceActive()) {
              console.warn(
"[抢课脚本] 该 grab.addCourse 引用属于已被替换的旧脚本实例，操作已忽略",
              );
              return false;
            }
if (typeof courseCode !== "string" || !courseCode.trim()) {
log("⚠️ 课程号必须为非空字符串！", "warning");
              return false;
            }
if (typeof priority !== "number" || !Number.isFinite(priority)) {
log("⚠️ 课程优先级必须为有效有限数字！", "warning");
              return false;
            }
const trimmedCode = courseCode.trim();
if (isRunning && activeCourses.has(trimmedCode)) {
log(`课程 ${trimmedCode} 已在监控列表中`, "warning");
              return false;
            }
 if (isRunning) {
const existingState = courseStates.get(trimmedCode);
  if (
selectedCourses.has(trimmedCode) ||
(existingState &&
(existingState.success ||
existingState.selecting ||
existingState.failed >= MAX_FAILED_ATTEMPTS ||
(existingState.conflicted && existingState.conflicted.size > 0)))
  ) {
   log(
`⚠️ 课程 ${trimmedCode} 在当前轮次已完成、正在选课在途或已停用，请先停止抢课后再重新启动`,
    "warning",
   );
   return false;
  }
 }
if (isRunning && !isPersistentQueueStructurallySafe(TARGET_COURSES)) {
              return false;
            }
let matchedIdx = -1;
let matchCount = 0;
if (Array.isArray(TARGET_COURSES)) {
for (let i = 0; i < TARGET_COURSES.length; i++) {
const c = TARGET_COURSES[i];
const cCode =
typeof c === "string" ? c : c && typeof c === "object" ? c.code : "";
if (typeof cCode === "string" && cCode.trim() === trimmedCode) {
matchCount += 1;
if (matchedIdx === -1) matchedIdx = i;
      }
    }
  }
const existsInList = matchCount > 0;
if (isRunning && existsInList) {
if (matchCount > 1) {
log(`⚠️ 当前课程队列中存在重复课程号: ${trimmedCode}，无法激活`, "warning");
      return false;
    }
const matchedEntry = TARGET_COURSES[matchedIdx];
const validatedSingle = validateAndNormalizeCourses([matchedEntry]);
if (!validatedSingle || validatedSingle.length !== 1) {
      return false;
    }
let readyEntry = validatedSingle[0];
const needRuntimeCopy =
readyEntry !== matchedEntry ||
readyEntry.code !== trimmedCode ||
readyEntry.priority === undefined ||
(arguments.length >= 2 && readyEntry.priority !== priority);
if (needRuntimeCopy) {
if (!Object.isExtensible(TARGET_COURSES) || Object.isFrozen(TARGET_COURSES)) {
log("⚠️ 当前课程列表不可修改，无法规范化激活该课程", "warning");
        return false;
      }
if (!customRunRestoreCourses) {
customRunRestoreCourses = Array.from(TARGET_COURSES);
      }
readyEntry = extractCourseContractObject(readyEntry);
readyEntry.code = trimmedCode;
if (arguments.length >= 2) {
readyEntry.priority = priority;
      }
TARGET_COURSES[matchedIdx] = readyEntry;
    }
if (!TARGET_COURSES[matchedIdx] || TARGET_COURSES[matchedIdx].code !== trimmedCode) {
      return false;
    }
 if (
CLICK2EXPEND_ENABLED &&
!click2expend_enabled &&
((Array.isArray(GLOBAL_TIME_FILTER) && GLOBAL_TIME_FILTER.length > 0) ||
(Array.isArray(GLOBAL_TEACHER_FILTER) && GLOBAL_TEACHER_FILTER.length > 0) ||
(Array.isArray(readyEntry.timeFilter) && readyEntry.timeFilter.length > 0) ||
(Array.isArray(readyEntry.teacherFilter) && readyEntry.teacherFilter.length > 0))
 ) {
  click2expend_enabled = true;
 }
activeCourses.add(trimmedCode);
initCourseState(trimmedCode);
log(`✅ 已添加课程 ${trimmedCode} 到监控列表`, "success");
    return true;
  }
if (!Object.isExtensible(TARGET_COURSES)) {
log("⚠️ 当前课程列表为只读或不可扩展状态，无法添加课程", "warning");
              return false;
            }
if (existsInList) {
log(`课程 ${trimmedCode} 已在监控列表中`, "warning");
              return false;
            }
if (!isRunning && activeCourses.has(trimmedCode)) {
activeCourses.delete(trimmedCode);
            }
const added = rawAddCourse.call(this, trimmedCode, priority);
 if (
added &&
isRunning &&
CLICK2EXPEND_ENABLED &&
!click2expend_enabled &&
((Array.isArray(GLOBAL_TIME_FILTER) && GLOBAL_TIME_FILTER.length > 0) ||
(Array.isArray(GLOBAL_TEACHER_FILTER) && GLOBAL_TEACHER_FILTER.length > 0))
 ) {
  click2expend_enabled = true;
 }
if (added && customRunRestoreCourses) {
customRunRestoreCourses.push({ code: trimmedCode, priority: priority });
            }
return added;
          };
wrappedAddCourse._cgRawFn = rawAddCourse;
wrappedAddCourse._cgGuardInstanceId = currentInstanceId;
window.grab.addCourse = wrappedAddCourse;
        }
      }
if (typeof window.grab.removeCourse === "function") {
const rawRemoveCourse =
window.grab.removeCourse._cgRawFn || window.grab.removeCourse;
if (window.grab.removeCourse._cgGuardInstanceId !== currentInstanceId) {
const wrappedRemoveCourse = function (courseCode) {
if (!isCurrentInstanceActive()) {
              console.warn(
"[抢课脚本] 该 grab.removeCourse 引用属于已被替换的旧脚本实例，操作已忽略",
              );
              return false;
            }
const normCode =
typeof courseCode === "string" ? courseCode.trim() : courseCode;
const st = typeof normCode === "string" ? courseStates.get(normCode) : null;
if ((st && st.selecting) || Date.now() < getEffectiveCooldownUntil()) {
  log(
`⏳ 课程 ${normCode} 仍有在途选退课操作正在收尾，请稍候再移除`,
   "warning",
  );
  return false;
 }
const removed = rawRemoveCourse.call(this, normCode);
if (removed && customRunRestoreCourses) {
customRunRestoreCourses = customRunRestoreCourses.filter((c) => {
const cCode =
typeof c === "string" ? c : c && typeof c === "object" ? c.code : "";
return (typeof cCode === "string" ? cCode.trim() : cCode) !== normCode;
              });
            }
return removed;
          };
wrappedRemoveCourse._cgRawFn = rawRemoveCourse;
wrappedRemoveCourse._cgGuardInstanceId = currentInstanceId;
window.grab.removeCourse = wrappedRemoveCourse;
        }
      }
      if (
window.grab.config &&
typeof window.grab.config.setCourses === "function"
      ) {
const rawSetCourses =
window.grab.config.setCourses._cgRawFn ||
window.grab.config.setCourses;
        if (
window.grab.config.setCourses._cgGuardInstanceId !== currentInstanceId
        ) {
const wrappedSetCourses = function (courses) {
if (!isCurrentInstanceActive()) {
              console.warn(
"[抢课脚本] 该 grab.config.setCourses 引用属于已被替换的旧脚本实例，操作已忽略",
              );
              return false;
            }
            if (
isRunning ||
isScheduled ||
Date.now() < getEffectiveCooldownUntil()
            ) {
              log(
"⚠️ 抢课运行、定时待命或在途选退课收尾期间禁止通过 setCourses 批量替换课程，请先停止或撤回后再修改",
                "warning",
              );
              return false;
            }
if (!Object.isExtensible(TARGET_COURSES)) {
              log(
"⚠️ 当前课程列表为只读、密封或不可扩展状态，无法批量替换课程",
                "warning",
              );
              return false;
            }
const normalized = validateAndNormalizeCourses(courses);
if (!normalized) {
              return false;
            }
rawSetCourses.call(this, normalized);
            return true;
          };
wrappedSetCourses._cgRawFn = rawSetCourses;
wrappedSetCourses._cgGuardInstanceId = currentInstanceId;
window.grab.config.setCourses = wrappedSetCourses;
        }
      }
window.grab.schedule = function (timeString) {
if (!isCurrentInstanceActive()) {
          console.warn(
"[抢课脚本] 该 grab.schedule 引用属于已被替换的旧脚本实例，操作已忽略",
          );
          return false;
        }
        if (
timeString == null ||
(typeof timeString === "string" && !timeString.trim()) ||
(typeof timeString !== "string" &&
typeof timeString !== "number" &&
!(timeString instanceof Date))
        ) {
          log('❌ 时间格式错误！请使用如: "2025-12-19 14:00:00"', "error");
          return false;
        }
        const targetTime = new Date(timeString);
        if (isNaN(targetTime.getTime())) {
          log('❌ 时间格式错误！请使用如: "2025-12-19 14:00:00"', "error");
          return false;
        }
return setScheduledStart(targetTime) !== false;
      };
window.grab.cancelSchedule = function () {
if (!isCurrentInstanceActive()) {
          if (schedulerIntervalId) {
            clearInterval(schedulerIntervalId);
schedulerIntervalId = null;
          }
          scheduledTime = null;
          isScheduled = false;
          return false;
        }
        cancelScheduledStart();
        return true;
      };
    }
  }
  // 设置定时开抢
  function setScheduledStart(targetTime) {
if (!isCurrentInstanceActive()) {
      return false;
    }
if (editingCourseIndex !== null) {
      log(
"⚠️ 当前有正在编辑但尚未保存的课程，请先保存或返回后再设定定时开抢",
        "warning",
      );
      return false;
    }
    if (isRunning) {
log("⚠️ 当前已在抢课运行中，请先停止抢课后再设定定时开抢", "warning");
      return false;
    }
    if (
!targetTime ||
typeof targetTime.getTime !== "function" ||
isNaN(targetTime.getTime()) ||
targetTime <= new Date()
    ) {
log("⚠️ 开抢时间必须大于当前时间！", "warning");
      return false;
    }
if (
(!Array.isArray(TARGET_COURSES) || TARGET_COURSES.length === 0) &&
!(hzieeGetEffectiveMode() === "hziee" && hzieeCourseConfig !== null)
) {
log("⚠️ 请先添加至少一门目标课程后再设定定时开抢！", "warning");
      return false;
    }
if (Array.isArray(TARGET_COURSES) && TARGET_COURSES.length > 0) {
const normalizedTarget = validateAndNormalizeCourses(TARGET_COURSES);
if (!normalizedTarget) {
      return false;
    }
applyNormalizedEntriesInPlace(TARGET_COURSES, normalizedTarget);
}
    if (schedulerIntervalId) {
      clearInterval(schedulerIntervalId);
schedulerIntervalId = null;
    }
    scheduledTime = targetTime;
    isScheduled = true;
syncScheduleInputValue(targetTime);
const timerDisplay = getPanelEl("cg-timer-display");
if (timerDisplay) {
      timerDisplay.style.display = "block";
timerDisplay.style.animation = "";
      timerDisplay.className = "cg-timer-display cg-timer-active";
    }
const scheduleBtn = getPanelEl("cg-schedule-btn");
if (scheduleBtn) {
scheduleBtn.textContent = "⏰ 撤回";
scheduleBtn.onclick = cancelScheduledStart;
    }
    log(
      `⏰ 定时开抢已设置，将在 ${targetTime.toLocaleString()} 自动开始`,
      "success",
    );
    updateStatusDisplay();
    // 启动倒计时
    schedulerIntervalId = setInterval(() => {
if (!isCurrentInstanceActive()) {
        clearInterval(schedulerIntervalId);
schedulerIntervalId = null;
        isScheduled = false;
        return;
      }
      const now = new Date();
      const diff = scheduledTime - now;
      if (diff <= 0) {
        if (isRunning) {
          clearInterval(schedulerIntervalId);
schedulerIntervalId = null;
          isScheduled = false;
          scheduledTime = null;
const runningTimerEl = getPanelEl("cg-timer-display");
if (runningTimerEl) {
runningTimerEl.style.display = "none";
runningTimerEl.style.animation = "";
          }
const runningBtn = getPanelEl("cg-schedule-btn");
if (runningBtn) {
runningBtn.textContent = "⏰ 设定";
runningBtn.onclick = handleScheduleSubmit;
          }
log("⏰ 定时时间已到（当前已在抢课运行中，无需重复启动）", "info");
          updateStatusDisplay();
          return;
        }
const cooldownRemain = getEffectiveCooldownUntil() - Date.now();
if (cooldownRemain > 0) {
updateCountdown(cooldownRemain);
          return;
        }
        clearInterval(schedulerIntervalId);
schedulerIntervalId = null;
        isScheduled = false;
        scheduledTime = null;
const liveTimerEl = getPanelEl("cg-timer-display");
if (liveTimerEl) {
liveTimerEl.style.display = "none";
liveTimerEl.style.animation = "";
        }
const btn = getPanelEl("cg-schedule-btn");
if (btn) {
btn.textContent = "⏰ 设定";
btn.onclick = handleScheduleSubmit;
        }
        log("⏰ 定时时间已到，自动开始抢课！", "success");
        window.grab.start();
        updateStatusDisplay();
      } else {
        updateCountdown(diff);
      }
    }, 100);
    return true;
  }
  // 取消定时开抢
  function cancelScheduledStart() {
    if (schedulerIntervalId) {
      clearInterval(schedulerIntervalId);
schedulerIntervalId = null;
    }
    scheduledTime = null;
    isScheduled = false;
const timerDisplay = getPanelEl("cg-timer-display");
if (timerDisplay) {
      timerDisplay.style.display = "none";
timerDisplay.style.animation = "";
    }
const scheduleBtn = getPanelEl("cg-schedule-btn");
if (scheduleBtn) {
scheduleBtn.textContent = "⏰ 设定";
scheduleBtn.onclick = handleScheduleSubmit;
    }
    log("⏰ 定时开抢已取消", "warning");
    updateStatusDisplay();
  }
  // 更新倒计时显示
  function updateCountdown(milliseconds) {
const timerDisplay = getPanelEl("cg-timer-display");
    if (!timerDisplay) return;
    const totalSeconds = Math.floor(milliseconds / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const ms = Math.floor((milliseconds % 1000) / 10);
    let timeString = "";
    if (hours > 0) {
      timeString = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    } else {
      timeString = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(ms).padStart(2, "0")}`;
    }
    timerDisplay.textContent = `⏰ ${timeString}`;
    if (totalSeconds <= 10 && totalSeconds > 0) {
timerDisplay.style.animation = "cg-timer-pulse 0.6s infinite";
    } else {
timerDisplay.style.animation = "";
    }
  }
  interceptLogs();
  // 自动创建UI
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", createUI);
  } else {
    createUI();
  }
  window.showGrabberUI = () => {
if (!isCurrentInstanceActive()) return false;
const ui = getActivePanelRoot();
if (isCorePanelDOMIntact(ui)) {
      ui.style.display = "flex";
if (!isInlineEditorDOMIntact(ui)) {
syncEditingDraftFromInputs(true);
const currentListSig = serializeCourseList(TARGET_COURSES);
const snapshotIntact =
!isCourseMutationLocked() &&
currentListSig === editingListBaseSig &&
TARGET_COURSES[editingCourseIndex] === editingTargetRef &&
serializeCourse(editingTargetRef) === editingBaseSig;
if (!snapshotIntact) {
resetInlineEditor();
          addUILog(
            "warning",
"检测到课程配置已被外部修改，已关闭未保存的行内编辑草稿",
true,
          );
        }
        updateCourseList();
        updateStatusDisplay();
      }
    } else {
      createUI();
    }
    return true;
  };
  // 在油猴（@grant 沙箱）环境下同步镜像全局接口到页面 unsafeWindow，便于控制台调试与内联交互
  if (typeof unsafeWindow !== "undefined" && unsafeWindow && unsafeWindow !== window) {
    try {
      unsafeWindow.grab = window.grab;
      unsafeWindow.showGrabberUI = window.showGrabberUI;
      unsafeWindow.editCourseUI = window.editCourseUI;
      unsafeWindow.removeCourseUI = window.removeCourseUI;
      unsafeWindow.saveCourseEditUI = window.saveCourseEditUI;
      unsafeWindow.cancelCourseEditUI = window.cancelCourseEditUI;
    } catch (e) {}
  }
})();
