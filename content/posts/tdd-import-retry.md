---
title: "用户点了两次确认，测试怎么写"
slug: "tdd-import-retry"
date: 2026-11-08T10:00:00+08:00
draft: false
image: /images/tdd-import-retry-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

确认导入时，浏览器可能没收到响应，用户又按了一次。先写个顺序重试的用例：用同一个请求标识确认两次，联系人数量只增加一批；第二次拿到第一次的结果。

然后用两条请求同时确认。测试可以安排两者都发出后，再释放一个同步点进入写入。最后查询数据库，确保没有重复行。应用进程里的“先查有没有、再写入”有一个时间差，数据库唯一约束或合适的事务边界更适合守住这个条件。

错误也要测：同一请求标识换了另一份文件，应返回冲突。否则调用者拿到旧结果，可能会以为新文件已经导入成功。

> 封面图：[Innab / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:RubberStamp_blank.jpg) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)（缩放并压缩）
