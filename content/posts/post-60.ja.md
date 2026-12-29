---
title: "複数の金丹を融合する。Promptbreeder 式の変異操作と系譜の追跡"
slug: "post-60"
date: 2026-03-16T10:30:00+08:00
draft: false
image: /images/post-60-cover.jpg
tags: ["Promptbreeder", "Agent", "進化的アルゴリズム"]
categories: ["AI"]
description: "交叉と変異で複数の人格を融合し、すべての系譜を記録する。"
---

## 「まとめてください」ではうまくいかない

単独の金丹は静的な人格ですが、実際に面白いのは「錬」の部分です。複数の金丹を炉に投げ入れることで、様々な特徴を持つ新しい人格が生まれます。私の最初の実装は非常に単純で、いくつかの金丹を「prompt」として組み合わせ、LLMに「総合させる」というものでした。しかし結果は非常に悪かった：モデルは単純な接続に傾いてしまい、「あなたはAであり、Bであり、Cでもある」というような出力になり、人格の動きも不規則でした。また、毎回の結果も異なり、再現もできず、新しい人格がどの特徴をどの人から受け継いだかも明確ではありませんでした。

私が必要なのは、構造化された統合演算子です。単なる「どうぞ統合してください」という言葉では済まされません。Promptbreederが進化アルゴリズムを使ってプロンプトを探索する方法は、私にインスピレーションを与えました。統合を一つの進化過程と見なし、crossoverを使って特性を交換し、mutationを使って変異を生み出し、そして各産物にルーツを記録するのです。

## 三種類の演算子

私は3種類の核心演算子を実装しました：

- クロスオーバー（交叉）：2つの金丹を取り出し、フィールドの次元に応じて交換・混合する。トーンに関しては加重平均を適用する。原則に関しては、優先順位に基づいて重複を排除し、統合する。例えば、各々いくつかを取り出す。硬い矛盾するフィールドに関しては、LLMに判断を委ね、理由を記録する。
- 変異（Mutation）：金丹の基礎の上で小さな変更を行い、ある次元の表現を強化したり、ある原則の表現を変更したり、ある制約を追加または削除する。変異の範囲は`mutation_rate`で制御可能であり、既存の満足のいく人格の周辺で探索を行うために使用される。
- アンサンブル（統合）：単一のプロンプトを合成するのではなく、「委員会」のような人格を生成します。問題に直面した場合、どの専門分野が主導するかを判断した後、対応するサブ人格のスタイルに基づいて回答します。このオペラトorは、専門分野の違いが大きい場合に特に有効です。

各融合タスクの出力には、system promptの他に、`lineage`というファイルも含まれています：

```json
{
  "agent_id": "agt_xxx",
  "operator": "crossover",
  "parents": [
    {"elixir_id": 101, "version": 3, "hash": "a1b2..."},
    {"elixir_id": 205, "version": 1, "hash": "c3d4..."}
  ],
  "resolution_notes": [
    {"field": "max_length", "chose": "来自金丹A，因 priority 更高"},
    {"field": "humor", "chose": "加权平均 0.35"}
  ],
  "params": {"temperature": 0.7, "provider": "deepseek", "op_version": "v2"},
  "lineage_hash": "9f8e..."
}
```

`lineage_hash` とは、parentsのハッシュ値、演算子の名前、パラメータ、演算子のバージョンをSHA256でハッシュ化したもので、この「血統の組み合わせ」を一意に識別するものです。同じ入力で同じパラメータを使用して再実行すると、キャッシュがヒットします（次の記事で詳しく説明します）。また、二つの分身が同じ起源を持っているかを判断するためにも使用されます。

## 交叉で口調に重みを付け、原則の重複を除く

クロスオーバー演算子（Pythonエンジン側）の核心的なロジック：

```python
import random, statistics

def crossover_operator(elixirs: list[dict], rate: float = 0.5) -> str:
    assert len(elixirs) >= 2
    a, b = elixirs[0], elixirs[1]

    # 语气：加权平均（priority 高的权重大）
    wa = a.get("priority", 100)
    wb = b.get("priority", 100)
    total = wa + wb
    tone = {}
    for k in ("formality", "conciseness", "humor", "empathy"):
        va = a.get("tone", {}).get(k, 0.5)
        vb = b.get("tone", {}).get(k, 0.5)
        tone[k] = round((va * wa + vb * wb) / total, 2)

    # 原则：按 priority 排序去重合并
    principles = dedup_merge(
        a.get("principles", []),
        b.get("principles", []),
    )

    # 示例：各取一半
    few_shots = (a.get("few_shots", [])[:2] +
                 b.get("few_shots", [])[:2])

    # 硬冲突：交给 LLM 裁决（这里简化为取 priority 高者）
    constraints, notes = resolve_constraints(a, b)

    child = {
        "identity": synthesize_identity(a, b),  # LLM 生成新身份句
        "expertise": list({*a["expertise"], *b["expertise"]}),
        "tone": tone,
        "principles": principles,
        "constraints": constraints,
        "few_shots": few_shots,
        "tools": list({*a.get("tools", []), *b.get("tools", [])}),
    }
    return render_elixir(child)
```

## 変異で小さな変化を加える

変異演算子は、ただ一つの「金丹」を動かすだけです：

```python
def mutate_operator(elixir: dict, rate: float = 0.3) -> str:
    child = copy.deepcopy(elixir)
    # 随机扰动一个语气维度
    if random.random() < rate and child.get("tone"):
        key = random.choice(list(child["tone"].keys()))
        delta = random.uniform(-0.2, 0.2)
        child["tone"][key] = round(
            min(1.0, max(0.0, child["tone"][key] + delta)), 2)

    # 随机替换一条 principle 的措辞（交给 LLM 改写）
    if random.random() < rate and child.get("principles"):
        idx = random.randrange(len(child["principles"]))
        child["principles"][idx] = llm_rewrite_principle(
            child["principles"][idx])

    child["version"] = child.get("version", 1) + 1
    return render_elixir(child)
```

## タスク完了時に系譜を記録する

血統の記録は、タスクが完了した時に一括で構築されます：

```python
def build_lineage(elixirs, operator, params, notes):
    parents = [{"elixir_id": e["id"], "version": e["version"],
                "hash": e["content_hash"]} for e in elixirs]
    payload = {
        "parents": parents, "operator": operator,
        "params": params, "op_version": OP_VERSION,
    }
    lineage_hash = hashlib.sha256(
        json.dumps(payload, sort_keys=True).encode()).hexdigest()
    return {**payload, "resolution_notes": notes,
            "lineage_hash": lineage_hash}
```

## 四つの落とし穴

交差するというのは、単純な接続ではありません。最初のバージョンでは、二つの金丹の原則のリストを直接連結しました。その結果、プロンプトに矛盾する二つの原則が表示されました。その後、`dedup_merge`を追加しました：まず、エンバイディングの類似度を使って重複する原則を削除します（データセット管理サービス内で行うベクトル化処理を直接再利用します）。その後、LLMが残りの矛盾する原則を一つずつ判断します。この重複削除のステップは非常に重要です。同じ意味を持つが、表現が異なる二つの原則が、このステップによって統合されます。

変異が大きすぎると方向がずれる。`mutation_rate` を 0.5 以上にしたら、元の人格の面影がほとんどなくなった。そこで既定値を 0.2〜0.3 とし、一度に一つか二つのフィールドだけを変えて、連続性が分かるようにした。遺伝的アルゴリズムにおける探索と活用のトレードオフと同じだ。

アンサンブルにはコストがかかります。委員会の人格が各回答を行う際には、まずルーティング判断を行います（「この問題を誰が主導すべきか」）。これにより、LLMの呼び出し回数が増え、遅延やコストも高くなります。そのため、金丹の専門分野の差異度（エキスパンジのJaccard距離）が一定の閾値を超える場合にのみ、アンサンブルがデフォルトとして使用されます。そうでない場合は、crossoverが使用されます。

系譜は改ざんから守る必要がある。ユーザーは lineage を手がかりに分身を信頼できるか判断する。そこで成果物と一緒に `lineage_hash` を保存し、Go ゲートウェイが読み出す際にハッシュを確認する。parents を手で書き換えて系譜を偽ることを防ぐためだ。

## 融合結果の再現方法 {#后来}

多金丹の融合の鍵は、構造化された演算子を使って組み合わせのプロセスを制御し、血統の記録を通じて、その解釈可能性や再現可能性を保証することです。このメカニズムがあれば、錬丹は「盲ボックス」を開けるのではなく、反復可能で追跡可能な工程プロセスになります。次の記事では、血統に基づいて合成ヒントのキャッシュをどのように行うかについて説明します。

> カバー写真：[Flocci Nivis / Wikimedia Commons](https://commons.wikimedia.org/w/index.php?curid=178341781) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
