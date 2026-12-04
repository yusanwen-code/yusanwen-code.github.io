---
title: "前后端各写各的，先约好错误长什么样"
slug: "sdd-api-contract"
date: 2026-10-11T10:00:00+08:00
draft: false
image: /images/sdd-api-contract-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

导入预览需要一份能单独读懂的错误响应。例如 `{"errors":[{"row":3,"field":"email","code":"required"}]}`。页面用 `code` 选文案，用 `row` 对应表格；接口可以改日志和异常文本，页面仍然能定位问题。

可以把这段响应放进共用样例。Go 侧让真实处理器跑一份坏 CSV，确认关键字段和类型；前端拿同一个样例渲染，检查第 3 行的错误提示有没有出现。纯 mock 联调很难发现两边恰好各写了一套同名、不同类型的字段。

字段缺失也要有规定。比如文件无法解码时，错误可以没有 `row`，页面显示一条文件级错误。两类错误各跑一遍，比在首次集成时临时讨论更省时间。

> 封面图：[Kbh3rd / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Ethernet_Patch_Panel_20171121_130458.jpg) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（缩放并压缩）
