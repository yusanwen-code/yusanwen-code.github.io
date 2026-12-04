---
title: "把计划切成一次能验收的改动"
slug: "sdd-slice"
date: 2026-10-04T10:00:00+08:00
draft: false
image: /images/sdd-slice-photo.jpg
tags: ["Vibe Coding", "SDD", "TDD"]
categories: ["AI"]
---

批量导入可以拆成三步。第一步让用户上传文件，页面能看到预览错误。第二步接上确认写入，用一份全是新联系人的文件跑通。第三步处理同时点击确认、网络重试和中途失败。

第一步就可以验收：丢一份有错的 CSV 给页面，确认错误行与上传文件一致。这一小步会同时碰到解析器、接口和页面，早一点发现字段名或行号对不上。等所有后端功能都写完再联调，类似问题就要在更多逻辑里找。

每张任务卡留一句“改完怎么证明”。例如“上传第 3 行缺邮箱的样例，页面显示第 3 行且无确认按钮”。同一条验证还能交给代码评审的人复跑。

> 封面图：[Dr ian mitchell / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Kanban_board_example.jpg) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)（缩放并压缩）
