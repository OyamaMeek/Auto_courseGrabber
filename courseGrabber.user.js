// ==UserScript==
// @name         Auto_courseGrabber (正方 + HZIEE 选课助手)
// @namespace    https://github.com/OyamaMeek/Auto_courseGrabber
// @version      2.4.1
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
// @require      https://raw.githubusercontent.com/OyamaMeek/Auto_courseGrabber/master/courseGrabber.js
// @downloadURL  https://raw.githubusercontent.com/OyamaMeek/Auto_courseGrabber/master/courseGrabber.user.js
// @updateURL    https://raw.githubusercontent.com/OyamaMeek/Auto_courseGrabber/master/courseGrabber.user.js
// ==/UserScript==

// 核心脚本通过 @require 自动加载，并在油猴环境下自动使用 GM_xmlhttpRequest 调用 DeepSeek 验证码接口（免受浏览器 CORS 限制）。
