---
title: "Go 测试该断言什么"
slug: "tdd-behavior"
date: 2026-09-27T10:00:00+08:00
draft: false
image: /images/tdd-behavior-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

要测导入失败后没有落库，可以给导入服务一个临时数据库，执行一份包含坏行的文件，再查询联系人表。预期是返回具体行错误，库里仍只有测试开始前插进去的那条记录。

另一种写法是 mock 仓储并断言 `Begin`、`Insert`、`Rollback` 的调用顺序。它能说明这条实现走了哪条路径。假如下一版在开事务前就把错误校验完，业务结果还是一样，顺序断言却要重写。

我会把“库里留下什么”放在服务测试，把“文件哪一行出错”放在解析器测试。只有当调用约束本身影响对外行为，比如同一请求不能多发一次通知，才单独断言调用次数。

> 封面图：[Zeroping / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Multimeter_probes_on_breadboard.jpg) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（缩放并压缩）
