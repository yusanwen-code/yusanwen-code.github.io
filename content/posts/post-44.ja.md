---
title: "ナレッジグラフの構築。非構造化文書からエンティティと関係を抽出する"
slug: "post-44"
date: 2025-07-09T10:30:00+08:00
categories: ["AI"]
tags: ["ナレッジグラフ", "NER", "情報抽出"]
draft: false
image: /images/post-44-cover.jpg
description: "データセット管理サービスで LLM にエンティティと関係を抽出させる。"
---

## キーワード検索では関係を問う質問に答えられない

データセット管理サービスが処理する学術文書には、多くの構造化された知識が含まれています。誰がどのような方法を提案したか、どのモデルがどのデータセットでどのような結果を出したか、ある論文がどの既存の研究を引用しているかなどです。これらの情報はPDFの段落に散在しており、従来のキーワード検索では、その文面にのみアクセスできます。「X方法とY方法にはどのような関連があるか」というような質問には答えられません。

したがって、目標は明確です：これらの非構造的なテキストを「主体、関係、客体」の三元組に分類し、それをグラフデータベースに格納します。そして、light_ragのベクトル検索と連携させることで、ナレッジベースのQ&Aサービスが、質問に対して意味的な検索を行うと同時に、関係に基づいて多次元の推論も行えるようにします。

## 4段階のパイプライン

この全体的なプロセスは4つのステップに分かれています：スライシング → エンティティの抽出 → 関係の抽出 → エンティティの同期化。

スライスは固定のトークン数に従って行うのではなく、章や段落の境界に基づいて行います。これにより、意味的な単位が破壊されることを防ぎます。エンティティや関係の抽出はLLMに任せます。その理由は非常に明確です：学術分野の用語（モデル名、データセット名、指標名）はNERモデルでは完全にカバーするのが難しいからです。また、関係のタイプはオープンであり、事前に定められたスキーマに従うのが適していません。

エンティティの対齪は本当に難しい点です。同じエンティティが異なる論文で様々な表記法を使用しています。「BERT」、「BERT-base」、または「Devlinらが提案したBERT」など、一度に規格化を行わないと、グラフ内に重複するノードが多数存在することになります。

## プロンプトからグラフへの登録まで

編集には「eino」を、並行制御には「pond」を使用します。エンティティの抽出に関するプロンプトは、大体このような感じです：

```go
// Entity 抽取节点
type Entity struct {
    ID         string   `json:"id"`          // 规范化后的 ID
    Name       string   `json:"name"`        // 原名
    Type       string   `json:"type"`        // model/dataset/method/metric/...
    Aliases    []string `json:"aliases"`
}

const entityPromptTpl = `你是学术信息抽取助手。请从下面的文本中抽取实体，输出 JSON 数组。
实体类型限定：model, dataset, method, metric, institution, person。
对每个实体，给出一个稳定的 snake_case id（如 "bert_base"），并列出可能的别名。

文本：
%s

只输出 JSON，不要解释。`
```

LLMが戻った後、エンティティのアイザイアを整列化する：NameとAliasesをすべてEmbeddingモデルに入力し、ベクトルとして処理する。そして、データベースに既に存在するエンティティとの余弦相似度を計算する。閾値を超えた場合は、既存のIDに統合する：

```go
func (s *Aligner) Align(ctx context.Context, candidates []Entity) ([]Entity, error) {
    // 批量算 embedding，减少 LLM/Embedding 调用次数
    texts := make([]string, 0, len(candidates)*2)
    for _, c := range candidates {
        texts = append(texts, c.Name)
        texts = append(texts, c.Aliases...)
    }
    embs, err := s.embedder.Embed(ctx, texts)
    if err != nil { return nil, err }

    aligned := make([]Entity, 0, len(candidates))
    idx := 0
    for _, c := range candidates {
        canonical := c
        // 在已有实体向量索引里找最近邻
        if hit, err := s.store.Search(ctx, embs[idx:idx+1+len(c.Aliases)], 0.92); err == nil && hit != nil {
            canonical.ID = hit.ID
        } else {
            s.store.Upsert(ctx, canonical.ID, embs[idx])
        }
        idx += 1 + len(c.Aliases)
        aligned = append(aligned, canonical)
    }
    return aligned, nil
}
```

関係抽出ノードでは、LLMが三元組を出力することが求められています。また、前のステップで抽出されたエンティティのIDのみを引用することが許され、無闇に架空の情報を使用することは禁止されています。

```go
type Triple struct {
    Subject   string `json:"subject_id"`
    Predicate string `json:"predicate"`   // outperforms / uses / cites / evaluates_on ...
    Object    string `json:"object_id"`
    Evidence  string `json:"evidence"`    // 原文证据句，便于溯源
}
```

全体のデータをNebulaGraphに書き込みます（ここでは偽コードを使って表現します）：

```text
INSERT VERTEX entity(name, type) VALUES "bert_base":("BERT-base", "model");
INSERT EDGE cites(evidence) VALUES "bert_base"->"attention_is_all_you_need":("...");
```

## ハルシネーション、型の揺れ、コスト、代名詞

最も頭を悩ませるのは、幻想です。モデルは、原文で言及されていない関係を、直感に基づいて補完してしまいます。対策としては、各Tripleには必ずEvidenceの原文が含まれるようにし、後処理時に文字列の包含チェックを行い、Evidenceが原文のスライス内に見つからない場合は、その部分を直接省略します。これにより、多くのノイズが排除されました。

二つ目の問題は、実体の種類が不安定であることです。同じく「BERT」ですが、ここでは「method」と記載され、そこでは「model」と記載されます。その後、軽量なルール層が追加されました：モデル名は通常、「we use X」や「X model」といった文脈で表され、さらに高頻度の実体辞書が用意され、種類が固定化されました。

コストも計算する必要があります。全量の抽出にはPDFが必要であり、LLMのトークン消費もかなりの量です。私たちは二つのレベルに分けています：構造化抽出には安価なモデルを使用し、実体の曖昧性解決には意味解析が必要な場合にのみ強力なモデルを使用します。これにより、全体のコストは強力なモデルを使用する場合の約三分の一に抑えられます。

最後の判断は、これらの表現を解消するかどうかです。学術論文では、「it」、「この方法」、「後者の」といった表現が頻繁に使われますが、これらを間違って解消すると、関係が間違った対象に結びついてしまいます。私たちは最終的には段落内で簡単なヒューリスティックな解消を行います。段落間ではこれを行いません。一つでも間違えれば、それは無駄です。グラフの質は、密度よりも重要です。

## 実装で苦労したこと

非構造的な文書から知識グラフを構築する際、工学上より難しいのは「ノイズの低減」と「エンティティの整合性の確保」です。LLMは開放的な抽出機能を持っていますが、その精度を保つためには、エビデンスの検証やエンティティの整合性、タイプルールなどが必要です。最終的に、グラフとベクトル検索を補完的に機能させます：ベクトルは関連する段落を探し、グラフは関係性に沿って情報を拡張します。これにより、ナレッジベースのQ&Aサービスの質が明らかに向上します。

> カバー写真：[Neal. / Flickr](https://www.flickr.com/photos/31878512@N06/3839707719) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
