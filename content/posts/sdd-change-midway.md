---
title: "需求中途变了，先改哪一份文件"
slug: "sdd-change-midway"
date: 2026-11-15T10:00:00+08:00
draft: false
image: /images/sdd-change-midway-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

原先的规则是“任意行无效，整批拒绝”。现在有人希望导入所有合法行。先写下新的验收例子：三行里两行有效、一行无效，确认后只新增两条，结果明确指出剩下那行没有导入。

再顺着旧规则找影响。界面上的确认按钮原来只在零错误时出现；接口可能只返回成功或失败；之前的事务测试假定坏行会让整批归零。这三处需要一起更新。如果产品还要保留旧行为，可以先给两种模式各加一个用例，避免把默认行为改掉。

最后回查规格里有没有残留的“整批拒绝”。改动范围很小时，在原段落直接写新规则就够了；涉及历史兼容时，把生效条件和旧客户端的行为也写上。

> 封面图：[無聊龍 / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Sticky_notes_at_Hong_Kong_Strategy_Salon.jpg) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)（缩放并压缩）
