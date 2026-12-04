---
title: "评审 AI 写的代码，先看它怎么验证"
slug: "agent-review-evidence"
date: 2026-11-22T10:00:00+08:00
draft: false
image: /images/agent-review-evidence-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

收到一份导入功能的改动，我会先看它验证了什么。跑过解析函数的测试、用真实接口发过文件、点过页面上的确认按钮，是三种不同的证据。“测试通过”只写四个字，看不出覆盖的是哪一层。

看变更时可以挑一个业务规则往回追：用户上传坏文件后，页面是否仍能点确认？找到页面判断，再确认后端就算收到请求也会按规则拒绝。两个入口都看过，才知道刷新页面或绕开 UI 时会发生什么。

最后记下暂时没验证的场景。比如没有用生产规模的 CSV 跑过，就把规模和耗时留成一条明确的待测项。后续接手的人可以直接补这个实验。

Agent 写了「测试通过」。评审的人打开了 diff。

> 封面图：[Vajrapani666 / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Pair_Programming_3.jpg) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)（缩放并压缩）
