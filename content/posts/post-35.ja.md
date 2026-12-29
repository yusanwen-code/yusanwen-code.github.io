---
title: "検索の再現率を高める。キーワード検索からベクトル併用へ"
slug: "post-35"
date: 2025-02-18T10:30:00+08:00
draft: false
image: /images/post-35-cover.jpg
tags: ["検索", "ベクトル検索", "ハイブリッド検索"]
categories: ["AI"]
description: "BM25 とベクトル検索の結果を統合して再現率を改善する。"
---

## エラーコードがベクトル検索で見つからない

ナレッジベースのQ&Aが導入された初期段階で、純粋なベクトル検索に関する問題がすぐに明らかになりました。ユーザーが製品の番号、エラーコード、人名、専門用語を検索する際、ベクトルモデルはしばしば「理解」が偏り、意味が近いがキーワードが一致しない文書を返すことがあります。逆に、ユーザーが口語的な表現で問題を説明する際、キーワード検索では、文字通りの一致がないために関連する文書が漏れ出してしまいます。

最も典型的な例です：ユーザーが「ERR_CONN_RESET」と検索した場合、ベクトル検索では「ネットワーク接続問題」に関する一般的な文書が多数表示されます。実際にこのエラーコードに関する詳細な解決方法が記載されている文書は、その後ろに位置しています。正確なマッチングについて言えば、ベクトル検索はキーワード検索に比べて明らかに劣ります。

ですから、私たちは混合検索が必要です。BM25のキーワード検索とベクトル検索の結果を融合させ、それぞれの長所を生かしていくのです。

## 二系統の検索、統合、再ランキング

1. 双路呼び戻し：BM25のキーワード検索とベクトル類似度検索を同時に実行し、それぞれTopNを返す。
2. スコアの正規化と統合：2つのスコアの分布が異なる場合、BM25には上限がなく、ベクトルのコサイン値は0から1の間にあります。正規化した後、RRF（Reciprocal Rank Fusion）や加重和を用いて順位付けを行います。
3. 並列順序付け：融合された候補リスト（通常20〜30件）をCross-Encoderの並列順序付けモデルによって精選し、トップ5を最終的なコンテキストとして使用します。

選択に迷うことはありません：BM25はElasticsearchを使用し、私たちは既にESクラスターを持っています。ベクトル処理にはQdrantを使用し、Rerankにはbge-reranker-v2-m3を使用して、ローカルにデプロイします。

## 片方の検索が止まったらもう片方を使う

二系統の検索を互いに独立して並行実行する。どちらかが失敗しても処理を止めず、もう片方の結果を使う。

```go
type RetrievalResult struct {
    DocID    string
    Content  string
    Score    float64
    Source   string // "bm25" or "vector"
    Metadata map[string]interface{}
}

func (s *HybridRetriever) Retrieve(ctx context.Context, query string, topK int) ([]RetrievalResult, error) {
    // 并行执行两路检索
    var (
        bm25Results    []RetrievalResult
        vectorResults  []RetrievalResult
        bm25Err        error
        vecErr         error
    )

    var wg sync.WaitGroup
    wg.Add(2)

    go func() {
        defer wg.Done()
        bm25Results, bm25Err = s.esClient.Search(ctx, query, topK*2)
    }()

    go func() {
        defer wg.Done()
        vectorResults, vecErr = s.qdrantClient.SearchByEmbedding(ctx, query, topK*2)
    }()

    wg.Wait()

    // 任一路失败不阻断，降级用另一路
    if bm25Err != nil {
        s.log.Warn("bm25 failed, using vector only", zap.Error(bm25Err))
        return vectorResults, vecErr
    }
    if vecErr != nil {
        s.log.Warn("vector search failed, using bm25 only", zap.Error(vecErr))
        return bm25Results, nil
    }

    // RRF 融合
    fused := rrfFusion(bm25Results, vectorResults, 60)
    if len(fused) > topK*2 {
        fused = fused[:topK*2]
    }

    // Rerank 精排
    reranked, err := s.reranker.Rerank(ctx, query, fused)
    if err != nil {
        s.log.Warn("rerank failed, using fused order", zap.Error(err))
        if len(fused) > topK {
            fused = fused[:topK]
        }
        return fused, nil
    }
    if len(reranked) > topK {
        reranked = reranked[:topK]
    }
    return reranked, nil
}
```

## RRF で順位だけを使う

融合は、このプログラムの中で最も重要なステップです。重み付けされた融合では、重みを調整する必要があります。RRFは、元のスコアを無視して、各路のランキングのみに注目します。

```go
// rrfFusion 基于倒数排名融合，k 为平滑常数（通常 60）
func rrfFusion(bm25, vector []RetrievalResult, k int) []RetrievalResult {
    scores := make(map[string]float64)
    resultMap := make(map[string]RetrievalResult)

    addRank := func(results []RetrievalResult) {
        for rank, r := range results {
            scores[r.DocID] += 1.0 / float64(k+rank+1)
            if _, exists := resultMap[r.DocID]; !exists {
                resultMap[r.DocID] = r
            }
        }
    }

    addRank(bm25)
    addRank(vector)

    var fused []RetrievalResult
    for docID, score := range scores {
        r := resultMap[docID]
        r.Score = score
        fused = append(fused, r)
    }

    sort.Slice(fused, func(i, j int) bool {
        return fused[i].Score > fused[j].Score
    })
    return fused
}
```

各路の結果をランキングに応じて逆数にし、それを合計します。k=60の場合は平滑化処理が行われます。両路の上位の文書は、合計されるスコアが自然と最も高くなります。これには特別な調整は必要ありません。

## 最後に再ランキング

融合ソートか、または粗いソートか、最後のステップは Cross-Encoder に任せて、精緻なソートを行います：

```go
type RerankerClient struct {
    baseURL string
    client  *http.Client
}

type RerankRequest struct {
    Query string   `json:"query"`
    Docs  []string `json:"documents"`
    TopN  int      `json:"top_n"`
}

type RerankResponse struct {
    Results []struct {
        Index          int     `json:"index"`
        RelevanceScore float64 `json:"relevance_score"`
    } `json:"results"`
}

func (c *RerankerClient) Rerank(ctx context.Context, query string, docs []RetrievalResult) ([]RetrievalResult, error) {
    var texts []string
    for _, d := range docs {
        texts = append(texts, d.Content)
    }

    body, _ := json.Marshal(RerankRequest{Query: query, Docs: texts, TopN: len(texts)})
    req, _ := http.NewRequestWithContext(ctx, "POST", c.baseURL+"/rerank", bytes.NewReader(body))
    req.Header.Set("Content-Type", "application/json")

    resp, err := c.client.Do(req)
    if err != nil {
        return nil, err
    }
    defer resp.Body.Close()

    var result RerankResponse
    if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
        return nil, err
    }

    reranked := make([]RetrievalResult, len(result.Results))
    for i, item := range result.Results {
        reranked[i] = docs[item.Index]
        reranked[i].Score = item.RelevanceScore
    }
    return reranked, nil
}
```

ES側のBM25クエリでは、titleに重みを与え、IK分詞が使用されます：

```json
{
  "query": {
    "multi_match": {
      "query": "ERR_CONN_RESET",
      "fields": ["title^2", "content"],
      "type": "best_fields",
      "analyzer": "ik_max_word"
    }
  },
  "size": 20
}
```

## 調整時の五つのポイント

中国語の分詞処理は、最初に行うべき作業です。ESの標準的な分詞器は、中国語を単語単位で分けています。例えば「支払い注文」というキーワードを入力すると、「注文支払い」という結果が表示されるかもしれませんが、意味が失われてしまいます。IK分詞器に変更すると、`ik_max_word`を使用して検索し、`ik_smart`を使用してクエリを行うと、リコール率が明らかに向上します。専門用語については、カスタム辞書も必要です。

融合方案については、RRFと加重和を比較しました。加重融合では重みを調整する必要があり、異なるクエリに対する最適な重みも異なります。正確なクエリの場合はBM25の重みを高くするべきであり、意味的なクエリの場合はベクトルの側に傾くべきです。RRFは元のスコアに依存せず、パラメータの調整も不要であり、実際の効果も安定しています。最終的にRRFを選びました。

Rerankは遅延が大きいです。Cross-Encoderはベクトル検索に比べて1桁遅いです。1つのトラフィックに対しては10〜30ミリ秒、30件のバッチ処理には200〜500ミリ秒かかります。候補集を切り捨て、融合後のトップ30のみを精選して表示します。リアルタイムの対話などの遅延に敏感なシーンでは、Rerankのタイムアウト設定は800ミリ秒です。タイムアウトになった場合は、融合ソートで対応します。

エンバイディングモデルも何度か変更されました。以前使っていた英語のプレイントレーニングモデルでは、中国語に対する精度があまり良くありませんでしたが、`bge-large-zh-v1.5`に変更した後、中国語のセマンティック検索の質が大幅に向上しました。次元数は768から1024に増加し、Qdrantのメモリやインデックスの処理時間も改善され、まだ許容範囲内です。

切分の粒度は最も注意すべき点です。チャンクが大きすぎると、検索の粒度が粗くなり、コンテキストのノイズも多くなります。逆に、チャンクが小さすぎると、完全な意味情報が失われます。最終的に、500文字と50文字の重複した切分戦略を採用しました。テーブルやコードブロックは別途保持され、切り離されません。

## 本番導入後

最初のヒット率、つまりユーザーが最初の結果だと認識する割合は、純粋なベクトル検索の約60％から80％以上にまで上昇しました。エラーコード、番号、人名などの検索結果の改善が最も顕著でした。

振り返ってみると、混合検索は単に二つの結果を合わせるだけではありません。重要なのは、融合と精緻なランキングの二つの段階です。BM25は精密なマッチングを行い、ベクトル処理は意味理解を促進します。RRFは二つの結果を公平に統合し、Rerankは最終的な精緻なランキングを行います。

> カバー写真：[luis perez / Flickr](https://www.flickr.com/photos/65092670@N00/3879235872) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
