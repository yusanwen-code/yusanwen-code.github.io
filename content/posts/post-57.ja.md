---
title: "錬丹炉（Alchemy Furnace）で複数の人格を融合するエージェントを設計する"
slug: "post-57"
date: 2026-01-28T10:30:00+08:00
draft: false
image: /images/post-57-cover.jpg
tags: ["Agent", "オープンソース", "alchemy-furnace"]
categories: ["オープンソース"]
description: "金丹を練るように、複数のエージェントの人格から一つの新しい人格を作る。"
---

## システムプロンプトに人物設定を詰め込む限界

ナレッジベースのQ&Aサービスを提供している際に、私はある現象に気づきました。ユーザーは「一般的なアシスタント」との対話だけでは満足できず、より具体的な存在を求めています。例えば、学術的な文章の書き方を理解し、Go言語の書き方もできる、そして少し辛辣な性格を持つ人物が理想です。直接的なアプローチとしては、システムのプロンプトにいくつかのキャラクター設定を追加する方法があります。私も試してみましたが、効果は不安定でした。異なるキャラクターの指示が互いに衝突し、モデルはしばしば最後の一段だけを「記憶」してしまいます。

私が求めているのは、複数の人格を「錬丹」のように一つに融合させることができるシステムです。各人格は構造化されており、再利用可能です。融合プロセスは追跡可能であり、進化可能です。最終的な成果は、独立して呼び出すことができるエージェントでもあります。alchemy-furnaceは、これを実現するためのシステムであり、オープンソースとして`github.com/yusanwen-code/alchemy-furnace`に公開されています。

## 金丹、丹炉、分身の役割

全体を三つの層に分けています。領域オブジェクトは、錬丹の隠喩を直接用いて名付けられています：

- エリクシール：構造化されたスキルパックであり、一人のキャラクターのすべての特徴を封じ込めています。アイデンティティ、トーン、スキル、制約、例示的な対話、禁止用語などが含まれています。これは、融合される際の最小単位です。
- ダン炉（Furnace）：融合エンジンとして機能し、一組の金丹を受け取り、戦略に従って新しい合成人格を生成します。この合成プロセスは、Promptbreederの変異演算子を参考にしており、crossover、mutation、および血統の遡溯機能をサポートしています。
- 金丹分身（エージェント）：融合された存在であり、合成されたシステムプロンプトと一組のツール定義を持っています。OpenAIの互換性プロトコルを通じて、対話を提供します。

私は技術スタックを明確に分離しました：Go（Gin + GORM）を使用してゲートウェイとビジネスロジックを処理し、Python（FastAPI）を使用して合成処理やLLMの呼び出しを行い、Next.jsを使用してフロントエンドを構築しています。なぜこのように分けるのかについては、後ほど別の記事で説明します。

データモデル上では、金丹、融合タスク、合成された製品は独立したエンティティです。融合タスクは、`parent_elixir_ids`、`mutation_operators`、`lineage_hash`を記録します。どの合成された人格も、その「祖先」に遡ることができます。

Goゲートウェイ側の主要な入り口は、大体以下のような構造です：

```go
// FusionController 触发一次炼丹
type FusionController struct {
    fusionSvc FusionService
    furnaceCli FurnaceClient // Python 合成引擎
}

func (c *FusionController) Fuse(ctx *gin.Context) {
    var req FusionRequest
    if err := ctx.ShouldBindJSON(&req); err != nil {
        ctx.JSON(400, gin.H{"error": err.Error()})
        return
    }

    // 1. 加载金丹（技能包）
    elixirs, err := c.fusionSvc.LoadElixirs(ctx, req.ElixirIDs)
    if err != nil {
        ctx.JSON(404, gin.H{"error": "elixir not found"})
        return
    }

    // 2. 提交到 Python 丹炉
    job, err := c.furnaceCli.Submit(ctx, FurnaceJob{
        Elixirs:        elixirs,
        Strategy:       req.Strategy,        // crossover / mutate / ensemble
        Provider:       req.Provider,        // deepseek/qwen/zhipu/kimi/...
        Temperature:    req.Temperature,
        LineageParent:  req.ParentAgentID,
    })
    if err != nil {
        ctx.JSON(502, gin.H{"error": "furnace unreachable"})
        return
    }

    // 3. 异步落库，前端 SSE 订阅进度
    ctx.JSON(202, gin.H{"job_id": job.ID, "status": "queued"})
}
```

## メタ指示でモデルに設計者の役を与える

Python側の合成エンジンが核心です。この融合タスクの構造は以下の通りです（FastAPI + 非同期処理）：

```python
from fastapi import FastAPI, BackgroundTasks
from pydantic import BaseModel
import asyncio, uuid, hashlib

app = FastAPI()
_jobs: dict[str, "FusionJob"] = {}

class FurnaceJob(BaseModel):
    elixirs: list[dict]
    strategy: str
    provider: str
    temperature: float = 0.8
    lineage_parent: str | None = None

@app.post("/v1/furnace/fuse")
async def submit_fusion(job: FurnaceJob, bg: BackgroundTasks):
    job_id = str(uuid.uuid4())
    _jobs[job_id] = FusionJob(id=job_id, status="queued")
    bg.add_task(run_fusion, job_id, job)
    return {"job_id": job_id}

async def run_fusion(job_id: str, job: FurnaceJob):
    state = _jobs[job_id]
    try:
        state.status = "synthesizing"
        # 根据策略选择算子
        if job.strategy == "crossover":
            prompt = crossover_operator(job.elixirs)
        elif job.strategy == "mutate":
            prompt = mutate_operator(job.elixirs[0])
        else:
            prompt = ensemble_operator(job.elixirs)

        state.status = "calling_llm"
        synthesized = await llm_client.complete(
            provider=job.provider,
            system=FURNACE_META_PROMPT,
            user=prompt,
            temperature=job.temperature,
        )

        lineage = build_lineage(job.elixirs, job.strategy, synthesized)
        state.result = {"system_prompt": synthesized, "lineage": lineage}
        state.status = "done"
    except Exception as e:
        state.status = "failed"
        state.error = str(e)
```

ここでの`FURNACE_META_PROMPT`は、ダン炉自体のメタ指令です。これはLLMに次のように伝えています：「あなたはどの人格も演じていない。これらの人格特性を一つに融合させ、新しい、一貫した人格を作り出しているのです。」このヒントは、システム全体で最も重要な部分です。モデルに「混合体」としての役割を与えると、彼らは精神分裂病になる可能性があります。しかし、人格デザイナーの第三者の視点で合成させると、出力はずっと安定します。

## 三つの落とし穴

最初の問題は、人格の衝突です。ある金丹では「回答は簡潔でなければならない」という要求があり、別の金丹では「完全な推論を提示する」という要求があります。クロスオーバー後、モデルは左右に揺れ動きます。その後、私は金丹の構造に`priority`と`conflicts_with`のフィールドを追加しました。衝突を検出する前に、まず衝突検出を行います：硬い衝突は直接拒否し、ユーザーに提示します。軟い衝突はLLMに任せ、合成段階で明確に裁定されます。その理由は`resolution_notes`に記載されます。

二つ目の問題は、融合結果が再現できないことです。同じコンビネーションを二回実行しても、出現する人格に大きな違いが生じる可能性があります。現在、`temperature`、`provider`、`model_version`、演算子のバージョン、入力金丹の`content_hash`をすべてlineageに記録しています。`lineage_hash = sha256(...)`。再現するには、同じパラメータで再実行する必要があります。満足のいく結果が得られた場合、より良い方法は、それを新しい金丹として固定することであり、毎回再融合する必要はありません。

第三の考慮点：合成ロジックをGoに導入するかどうか。Goを使ってLLMを実装することは完全に可能ですが、Promptbreederのようなオペレータは反復処理が速く、実験性が高いです。また、Pythonのエコロジー（pydantic、各種プランターツール、将来的にはLangGraphなど）の方が使いやすいです。したがって、最終的にはGoを使って安定したビジネスゲートウェアを実装し、Pythonを使って変動性の高いインテリッシブレイヤー層を実装します。そして、両方のサービスは内部ネットワークのHTTP接続と署名付きの呼び出しを利用します。

## この構造を再利用するには {#后来}

振り返ってみると、錬丹炉が解決しようとした核心的な問題は、「人設プロンプト」を、維持管理が困難なテキストから、組み合わせ可能で、進化可能で、追跡可能な構造化資産に昇華させることでした。この抽象化されたアプローチが実現された後、スキルパックの再利用、複数の金丹の融合、キャッシュの再構築に実際に役立つようになりました。以後の記事では、三段式アーキテクチャ、スキルパックの構造、変異演算子、キャッシュ、および複数の供給者へのアクセスについて詳しく説明します。

> カバー写真：[Achemist，Keith Weller / USDA / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Achemist.jpg) · [米国でパブリックドメイン](https://commons.wikimedia.org/wiki/Template:PD-USGov-USDA)（縮小・圧縮）
