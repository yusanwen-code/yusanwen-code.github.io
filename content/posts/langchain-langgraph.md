---
title: "聊聊 LangChain 和 LangGraph，为什么“链”不好用了？"
slug: "langchain-langgraph"
date: 2026-12-23T19:00:00+08:00
draft: false
image: /images/langchain-langgraph.jpg
tags: ["LangChain", "LangGraph", "Python", "Agent"]
categories: ["AI"]
description: "研报写到一半，审核人说第三段的数据不对。只重查这一段，明天等他确认了再接着跑。这时候，一条链该怎么写？"
---

最近老有人问，LangChain 是不是凉了？

要说凉了，我觉得还早。要说当年那套写法，连官方自己都换了。[LangChain 1.0](https://docs.langchain.com/oss/python/migrate/langchain-v1) 把老的 [`AgentExecutor`](https://reference.langchain.com/python/langchain-classic/agents/agent/AgentExecutor) 放进了 `langchain-classic`。现在用几行代码调个 [`create_agent`](https://docs.langchain.com/oss/python/langchain/agents)，底下跑的也是 LangGraph。

这事挺有意思。你可能已经用上了 LangGraph，自己连一条边都没画过。

## 第三段有问题，前两段还要重写吗？

2023 年那会儿，用 LangChain 写 Demo 确实快。查个向量库，把捞出来的几段话拼进 Prompt，调一次模型，最后解析一下结果。用 LCEL 写出来，读着就跟一条 Shell 管道似的。

```python
chain = prompt | model | parser
```

假设现在要做个研报生成工具。第一版也差不多，查资料、写初稿、交给研究员看。研究员看完回了一句：

> 第三段拿今年上半年的营收跟去年全年的比了。换成去年同期的数据，前两段别动。我明早再看。

就这么一句话，够后端忙一阵了。

去年同期的数据，原来的资料里有没有？有就直接重算，没有就回去补查。要是查了两轮还找不到，总不能让模型自己编一个。还有，研究员刚刚手改过前两段，谁敢把整篇丢回去重新生成？

我这时候最想知道的是，**这份研报现在改到哪儿了，下一步该谁干，哪些东西碰都不能碰。**

## 循环早就能写，麻烦的是谁说了算

老的 `AgentExecutor` 本来就会循环，也能设最大迭代次数。模型决定调哪个工具，拿到结果再想下一步，直到给出答案或者触发停止条件。

可我说的“最多补查两轮”，跟“Agent 最多跑两步”差得有点远。光查一轮资料，可能就得搜公告、下载 PDF、读财报附注，调三次工具。

以前用 `AgentExecutor` 加 LCEL，平时看着挺整齐，模型一抽风，翻着几十层调用栈找地方插逻辑，那股别扭劲儿就上来了。

比如查公告的接口超时了，我想让它隔两秒再试一次。这次算不算用掉一轮补查机会？我觉得不算。那要是接口正常返回，找了半天只找到去年的年报呢？这才算白查了一轮。

一个是接口重试，一个是业务返工。把这俩都塞进一个最大迭代次数里，回头连为什么停下来都说不清。

## 用 LangGraph，我会把“打回去”写明白

从后端的角度看，把 LangGraph 当状态机理解就挺顺。共享的 `State` 里记着各段正文、引用来源、审核意见和补查轮数。查资料、改第三段、校验数据，各写成一个 `Node`。校验完去哪儿，用条件边 `Edge` 决定。

拿上面的例子来说，我最关心的几行代码大概长这样：

```python
def after_check(state):
    if state["periods_match"]:
        return "review"
    if state["has_comparable_data"]:
        return "rewrite_section"
    if state["search_rounds"] >= 2:
        return "ask_for_source"
    return "search_again"
```

补查节点每完成一轮就更新计数。找到可比数据以后，只重算、改写第三段，再送回来校验。要是资料齐全，模型却反复写错，那就给改写也单独设个上限，超了交给人看。

这几行条件判断，随便拿个 Python 函数都能写。光为了这个，我还真懒得引个框架。

## 真让我想用它的，是那句“我明早再看”

研究员关电脑下班了。晚上服务发了个版，进程重启。第二天他打开页面，改了一个数字，点确认。

后端拿什么接着跑？

你当然可以自己建表，存草稿、当前步骤、审核意见，再写一套恢复逻辑。做过工作流的都知道，第一版挺快，后面光是处理重复提交、失败重试和中途恢复，就够喝一壶。

LangGraph 里我最看重的就是 [Checkpointer](https://docs.langchain.com/oss/python/langgraph/persistence) 和 [`interrupt()`](https://docs.langchain.com/oss/python/langgraph/interrupts)。

给图配上持久化的 Checkpointer，比如用 PostgreSQL 存检查点，再给这次研报任务分配一个固定的 `thread_id`。跑到审核节点，调用 `interrupt()` 把草稿交给前端，执行就停在这儿。第二天用同一个 `thread_id`，通过 `Command(resume=...)` 把审核意见传回来，流程就能继续。

这里有个坑，上一篇[聊 Go、Python 和 Java 选型]({{< ref "ai-language-choice.md" >}})时也提过。**恢复时，调用 `interrupt()` 的那个节点会从头再跑一遍。**

要是把“调模型写研报”和“等人审批”写在同一个节点里，研究员点了确认，模型可能当场又给他写一份。多花一笔 Token 费用 倒是小事，他刚才批准的到底是哪一版？

所以我会把生成和审核拆成两个节点。生成完，把草稿和版本号存下来。审核节点只负责把这一版交给人看，收回意见。确认时再核对一次版本号，免得有人开着昨天的页面，把今天的新稿给批了。

## 现在我怎么选

单次调用、抽几个结构化字段，我直接用模型厂商的 SDK。

要接好几家模型、复用现成工具，或者让模型自己判断下一步调哪个工具，我会用 LangChain。常规的工具调用循环，`create_agent` 就够了。

等到业务开始规定哪一步能退回、退几次、谁来接手、明天从哪儿继续，我会直接用 LangGraph，把这些规矩写进图里。

至于开头那条 `prompt | model | parser`，我还会留着。把它放进“改写第三段”这个节点里，正合适。

> 封面图：[SunsetTracks，Arne Hückelheim / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:SunsetTracks.JPG) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)（缩放并压缩，沿用原许可）
