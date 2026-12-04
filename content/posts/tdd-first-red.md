---
title: "先写一个会失败的测试"
slug: "tdd-first-red"
date: 2026-09-20T10:00:00+08:00
draft: false
image: /images/tdd-first-red-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

拿“缺少邮箱应报错”练 TDD，可以从解析函数开始。测试里直接传一段最短的 CSV，表头为 `email,name`，下一行只有姓名。断言返回一个错误，字段为 `email`，行号为 2。测试应该能运行，并且失败在缺少这条校验。

如果测试输出来的是编译失败，先让它跑到断言。否则后面绿了，也很难说清验证的是新行为，还是刚刚把函数补齐。第一次实现只需要把缺邮箱的行识别出来，再让已经存在的合法文件用例一起跑过。

等重复邮箱和无效列名也各有测试，再看是否值得把校验做成独立函数。每轮都能说清这次失败因何而起，看到绿灯才有信息量。

先等一下，那条红的才是我们刚加的测试。

> 封面图：[Toluaj / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Breadboard.jpg) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)（缩放并压缩）
