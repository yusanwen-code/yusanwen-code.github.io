---
title: "给大模型设 Token 预算，从 usage 看起"
slug: "llm-token-budget"
date: 2026-12-07T00:00:00+08:00
draft: false
image: /images/llm-token-budget-photo.jpg
tags: ["LLM", "AI", "Agent", "Token"]
categories: ["AI"]
description: "从一次知识库问答拆开看 input、output 和 reasoning token，再给多轮 Agent 加上任务级预算。"
---

一个知识库助手只回了两行字，为什么这次调用用了 3,000 多个 Token？先别改提示词。我会先看 API 返回的 `usage`，找出是检索带进来的资料太长，还是模型生成时花了更多 Token。两种情况的处理方式差很多。

## 先把 usage 读对

以 OpenAI Responses API 为例，假设一次调用回了下面这些数字。

```json
{
  "usage": {
    "input_tokens": 2600,
    "input_tokens_details": { "cached_tokens": 1800 },
    "output_tokens": 600,
    "output_tokens_details": { "reasoning_tokens": 420 },
    "total_tokens": 3200
  }
}
```

这次输入 2,600，输出 600，总计 3,200。缓存命中的 1,800 已经包含在输入里，推理用掉的 420 也已经包含在输出里。剩下的 180 还可能包含工具调用和格式标记，页面上看到的字数没法直接换算成这个值。算费用时，要按模型的计费规则分别算缓存输入、其余输入和输出。这里只算 Token 的账，工具费用可以另外记。[OpenAI Token 计数指南](https://developers.openai.com/api/docs/guides/token-counting/) · [Responses API 参考](https://developers.openai.com/api/reference/resources/responses/methods/create)

## 发请求前，给输入和输出各留一块

还是拿知识库问答举例。假设希望一次调用最多用 4,000 Token，可以先给输入 3,000，再用 `max_output_tokens: 1000` 限制生成。这个数值只用来演示。实际配置要同时符合模型的上下文窗口和输出上限，并用自己的样本验证。

输入要在请求拼好之后再数。系统指令、历史消息、检索片段、工具定义都会占空间。Responses API 可以用 `POST /v1/responses/input_tokens` 统计准备发送的输入。超出 3,000 时，我会先删重复的检索片段，再删相关性低的片段。用户的问题、系统约束和答案要引用的出处得保住。删完重新计数，实在放不下就请用户缩小问题范围。[OpenAI Token 计数指南](https://developers.openai.com/api/docs/guides/token-counting/)

推理模型会把一部分输出额度用在内部推理上。即使界面上一句话都还没出现，也可能已经碰到上限。Responses API 里，如果响应的 `status` 是 `incomplete`，且 `incomplete_details.reason` 是 `max_output_tokens`，应用要按未完成处理。比如模型本来要返回一段 JSON，截断后就别拿半段数据继续执行。要重试也得走下一次预算检查。[OpenAI 推理模型指南](https://developers.openai.com/api/docs/guides/reasoning?api-mode=responses)

## Agent 每走一轮都重新算

单次最多 4,000，并不能约束一个会检索、读工具结果、再决定下一步的 Agent。假设整个任务只有 8,000 Token，第一轮用掉 3,200，就剩 4,800。第二轮带上工具结果后，光输入就有 4,300，实际只剩 500 能生成。如果这一步至少需要预留 1,000，就先缩短工具结果，或者停在现在这一步，告诉用户已找到哪些资料。

串行执行时，每轮发出前按「预计输入 + 输出上限」占用预算，收到最终 `usage` 后按实扣除。调用并行时，几个请求要从同一份任务余额里原子预留，避免两次调用同时读到同一个余额。遇到流式断开或超时，先把用量记为待核对。一旦请求已经发给服务商，客户端没收到最终响应也可能已经产生用量。

落到日志里，我会先记任务 ID、轮次、模型、输入、缓存命中、输出、推理用量和停止原因。上线后挑几组典型问题，对照答案质量和 Token 用量的 P95。输入经常顶满就查检索结果和工具回包。输入不变、截断却变多，就回头看当前模型的输出预算够不够用。

> 封面图：[Calculator Office，Anton Ehrola / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Calculator_Office.jpg) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)（缩放并压缩）
