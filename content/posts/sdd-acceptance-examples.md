---
title: "把需求写成能验收的例子"
slug: "sdd-acceptance-examples"
date: 2026-09-13T10:00:00+08:00
draft: false
image: /images/sdd-acceptance-examples-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

规格写了“重复邮箱报错”，还有两个地方容易漏掉：同一文件里出现两遍，以及文件里只有一遍、数据库里已经有了。两者都应该拒绝整批，报错原因可以区分开，方便用户知道该改文件还是去查已有联系人。

可以拿一张很小的表试读规格：

| 输入 | 预览结果 | 数据库变化 |
|---|---|---|
| 两条新邮箱 | 待导入 2 条 | 无 |
| 文件第 3 行与第 2 行重复 | 标出第 3 行 | 无 |
| 第 2 行的邮箱已存在 | 标出第 2 行 | 无 |

还有个决定得写在例子旁边：这里的行号包含表头。用户打开表格看到第 3 行，页面上也要显示第 3 行。如果让前端根据数组下标自己加一，解析器跳过空行时就可能对不上。

> 封面图：[Shixart1985（Nenad Stojković） / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Desk_with_notebook_pens_and_glasses.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)（缩放并压缩）
