---
title: "并行开发前先画出文件边界"
slug: "agent-parallel-review"
date: 2026-11-01T10:00:00+08:00
draft: false
image: /images/agent-parallel-review-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

CSV 预览的接口定下来以后，可以让一个任务负责后端、一个负责页面。两个任务都读同一份响应样例。生成接口客户端和改公用类型交给其中一方，避免两个分支分别重写同一份生成文件。

如果接口还没定，先让两路做只读调查：一边看看已有上传接口怎么返回错误，另一边找页面里能复用的错误列表。拿到两个结果再写契约，各自的调查不会互相覆盖。

合并之后要跑一次真实请求。各分支测试通过，只能说明他们各自的输入成立。把一份文件从页面送进真实后端，才能确认行号、字符编码和错误展示连得起来。

两个 Agent 都很快，也都选中了同一个文件。

> 封面图：[Lisamarie Babik / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Pair_programming_1.jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)（缩放并压缩）
