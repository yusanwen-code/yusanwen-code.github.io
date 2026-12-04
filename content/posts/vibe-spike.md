---
title: "先做一个能扔掉的原型"
slug: "vibe-spike"
date: 2026-10-18T10:00:00+08:00
draft: false
image: /images/vibe-spike-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

如果还拿不准导入预览该用整表还是只列错误，写几十行本地页面比在规格里描述布局更直接。用一份固定的五行样例就行，其中两行有错。观察用户要翻几次页面才能把原表里的两行找出来。

这一阶段我会把原型放在临时分支，先不接数据库，也不把上传文件发给外部服务。它要回答的是界面问题：按行显示错误有没有帮助，用户能否一眼看到为何不能确认。

看完原型，把决定写回规格。例如“错误列表显示原始行号，可下载带错误原因的结果”。正式实现按这条行为写验收测试。原型保留截图或样例即可。

> 封面图：[Nick Ames / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Tin_Electronics_Lab_%28open%29.jpg) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)（缩放并压缩）
