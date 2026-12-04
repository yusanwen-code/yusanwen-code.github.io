---
title: "小改动和大改动，用多少流程合适"
slug: "vibe-sdd-tdd-retro"
date: 2026-11-29T10:00:00+08:00
draft: false
image: /images/vibe-sdd-tdd-retro-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

修一个空邮箱行号的问题，一条复现测试和一处修复可能就够了。换掉整个导入接口时，才值得先写规格、把契约发给前后端、再抽几条跨层验收用例。流程的多少可以按改错以后要返工的范围来定。

回看这个虚构的 CSV 例子，规格提前解决的是整批还是部分导入，TDD 锁住的是行号和判重，契约验证的是页面与接口说的是同一件事。三者各自留下一份可以复查的证据，之后放进哪个工具里影响不大。

下一次我会从一个问题开始：这次最容易在哪个地方理解错？如果答案是业务规则，先写例子；如果答案是旧行为可能回归，先让测试跑出那个失败；如果答案是界面还说不清，先做能扔掉的原型。

> 封面图：[Shixart1985（Nenad Stojković） / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Person_writes_notes_in_a_notebook_while_sitting_at_a_table.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)（缩放并压缩）
