---
title: "给编码助手的仓库说明写到哪儿"
slug: "agent-repo-context"
date: 2026-10-25T10:00:00+08:00
draft: false
image: /images/agent-repo-context-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

准备让助手改导入功能时，可以先写三条仓库说明：后端测试从哪个目录跑，接口类型从哪里生成，页面里的示例数据放在哪。写实际存在的路径，命令也亲手跑一遍。仓库变动后，这些是最容易过时的地方。

功能规则留在规格：邮箱怎么判重，预览为什么不写库，以及哪个接口负责确认。通用仓库说明只记录每次都要用的东西。这样后来修导出功能，助手也不用把导入规则读一遍。

发任务时可以指向两三个已有实现，让它先找到最接近的调用链，再说明准备复用哪一段。看完这一小段判断，就知道需求和代码是否对上了。

> 封面图：[JESHOOTS.COM / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:White_work_table_with_notes%2C_smartphone_and_laptop_%28Unsplash%29.jpg) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)（缩放并压缩）
