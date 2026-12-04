---
title: "一页规格怎么写：从 CSV 导入联系人说起"
slug: "sdd-csv-spec"
date: 2026-09-06T10:00:00+08:00
draft: false
image: /images/sdd-csv-spec-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

需求只有一句：支持批量导入联系人。真让人照着写，两个人可能会做出不同的东西。重复邮箱是覆盖还是报错？一行写错，其余行要不要入库？这些问题一旦留给实现者，最后很容易变成某个循环里碰巧写出来的行为。

这个系列用的是一个虚构的导入功能。先定一个容易验收的版本：文件有 `email,name` 两列，任意数据行无效则整批拒绝，重复邮箱也算无效。预览只返回错误行和原因，确认才写库。界面布局、数据库选型和异步任务暂时留给实现阶段。

我会把验收例子跟规则放在一起：第 3 行邮箱为空时，错误指向第 3 行，原有联系人数量不变；两行都合法时，预览的待导入数为 2。这样审规格的人不用先读代码。关于规格、计划和任务之间的关系，可以参照 [GitHub Spec Kit](https://github.github.com/spec-kit/quickstart)。

我只说了「导入 CSV」，它顺手做了个商城。

> 封面图：[Michael Holley / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Copyright_Card_Catalog_Drawer.jpg) · [作者释入公有领域](https://commons.wikimedia.org/wiki/Template:PD-self)（缩放并压缩）
