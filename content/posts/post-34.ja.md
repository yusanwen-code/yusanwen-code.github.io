---
title: "ナレッジベースの質問応答に light_rag の軽量検索を組み込む"
slug: "post-34"
date: 2025-02-03T10:30:00+08:00
draft: false
image: /images/post-34-cover.jpg
tags: ["RAG", "light_rag", "検索"]
categories: ["AI"]
description: "軽量な RAG フレームワーク light_rag の組み込みと調整。"
---

## 複数文書をまたぐ質問にベクトル検索だけでは答えられない

ナレッジベースのQ&Aサービスにおける最も初期のRAGソリューションは、非常にシンプルでした：ベクトル検索とTopKの連結です。ユーザーの質問をベクトル化し、Milvus内で最も類似したチャンクを選び出し、それをプランタートに組み込んでモデルに送ります。単一文書や短いQ&Aのシナリストでは、この方法で十分です。

文書間の問題は解決できません。例えば、「A社とB社が2023年にどのような協力プロジェクトを行っていたか」という質問について、ベクトル検索ではキーワードが含まれている部分だけを抽出することができます。しかし、二つの文書はそれぞれ別々の内容を語っており、実際の関係性が一致しません。

私たちはGraphRAGについて調査を行いました。その効果は確かに良いですが、負荷が高すぎます。完全な知識グラフを構築し、コミュニティの検出を行い、階層的な要約を生成するには、インデックス作成に何時間もかかり、リソースの消費も大きいです。私たちのナレッジベースは、数百から数千件のドキュメントから成り立っています。GraphRAGを使用する場合、それは大雑把な作業に過ぎません。

light_ragは、その空白をちょうど埋めてくれました。

## GraphRAG の負荷とベクトル検索の限界

その核心的な考え方は、軽量なグラフ強化検索です。以下の3つのことを行います：

1. エンティティと関係の抽出：ドキュメントをデータベースに格納する際に、LLMを使用してエンティティと関係を抽出し、それをグラフ構造に変換します。KVストレージで十分であり、Neo4jに依存することはありません。
2. 二重検索：クエリを行う際に、ベクトル検索（低層、具体的なフラグメントを探す）とグラフ検索（高層、エンティティの関連性を探す）を同時に行い、結果を重複排除して統合します。
3. 増量更新：新しい文書では、新しいエンティティや関係のみを抽出するだけで、全体的なグラフを再構築する必要はありません。

着陸時、サービスを2つに分割します。データセット管理サービスはPython（FastAPI）を使用してlight_ragと統合され、インデックス構築が行われます。ナレッジベースクエンスティングサービス（Go）は、HTTPを通じて検索APIに接続します。インデックスデータはMongoDBに保存され、ベクトルデータはQdrantに保存されます。

## 登録時にエンティティと関係を抽出する

Python側のインデックスサービスは、主にlight_ragのストレージを自分の基盤インフラに接続する役割を担っています。

```python
from lightrag import LightRAG, QueryParam
from lightrag.llm import openai_complete_if_cache, openai_embed
from lightrag.utils import EmbeddingFunc
import numpy as np

async def llm_model_func(prompt, system_prompt=None, history_messages=[], **kwargs):
    return await openai_complete_if_cache(
        "gpt-4o-mini",
        prompt,
        system_prompt=system_prompt,
        history_messages=history_messages,
        api_key=settings.OPENAI_API_KEY,
        base_url=settings.OPENAI_BASE_URL,
        **kwargs,
    )

async def embedding_func(texts):
    resp = await openai_embed(
        texts,
        model="text-embedding-3-small",
        api_key=settings.OPENAI_API_KEY,
        base_url=settings.OPENAI_BASE_URL,
    )
    return np.array(resp)

def get_rag(workspace: str) -> LightRAG:
    return LightRAG(
        working_dir=f"./rag_data/{workspace}",
        llm_model_func=llm_model_func,
        embedding_func=EmbeddingFunc(
            embedding_dim=1536,
            max_token_size=8192,
            func=embedding_func,
        ),
        kv_storage="MongoKVStorage",
        vector_storage="QdrantVectorDBStorage",
        graph_storage="NetworkXStorage",
    )

@app.post("/index/{kb_id}")
async def index_document(kb_id: str, doc: DocumentRequest):
    rag = get_rag(kb_id)
    await rag.ainsert(doc.content)
    return {"status": "ok", "chunks": doc.chunk_count}
```

ナレッジベースのQ&AサービスのGo側での検索呼出し：

```go
type LightRAGClient struct {
    baseURL string
    client  *http.Client
}

type RetrieveRequest struct {
    Query       string `json:"query"`
    Mode        string `json:"mode"`         // "hybrid", "local", "global", "naive"
    TopK        int    `json:"top_k"`
    KnowledgeID string `json:"knowledge_base_id"`
}

type RetrieveResult struct {
    Context  string   `json:"context"`
    Sources  []Source `json:"sources"`
}

func (c *LightRAGClient) Retrieve(ctx context.Context, req RetrieveRequest) (*RetrieveResult, error) {
    body, _ := json.Marshal(req)
    httpReq, err := http.NewRequestWithContext(ctx, "POST",
        c.baseURL+"/retrieve", bytes.NewReader(body))
    if err != nil {
        return nil, err
    }
    httpReq.Header.Set("Content-Type", "application/json")

    resp, err := c.client.Do(httpReq)
    if err != nil {
        return nil, err
    }
    defer resp.Body.Close()

    var result RetrieveResult
    if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
        return nil, err
    }
    return &result, nil
}
```

ナレッジベースのQAサービスの主要なプロセスでは、質問の種類に応じて検索モードを選択します：

```go
func (h *Handler) selectRAGMode(query string) string {
    // 简单事实性问题用 local，跨文档关联用 hybrid/global
    if isSimpleFactual(query) {
        return "local"
    }
    if containsMultiEntityQuery(query) {
        return "hybrid"
    }
    return "hybrid"
}

result, err := h.ragClient.Retrieve(ctx, RetrieveRequest{
    Query:       req.Query,
    Mode:        h.selectRAGMode(req.Query),
    TopK:        5,
    KnowledgeID: req.KnowledgeBaseID,
})
```

## 設計上のトレードオフ

エンティティの抽出は、文書に基づいてLLMを使用して行われます。各文書をデータベースに保存する際には、モデルを使ってエンティティを抽出する必要があります。データベースが大きくなると、APIのコストが顕著に増加します。私たちは`gpt-4o-mini`を使用して抽出を行っており、GPT-4oよりも性能が低いですが、十分な品質があります。特に大規模なデータベースの場合は、まず文書のフィルタリングを行い、高価値のコンテンツのみを索引に含めることをお勧めします。

検索モードには違いがあります。`naive`は純粋なベクトル検索、`local`はエンティティの関連性に重点を置き、`global`はコミュニティの関係性の要約に重点を置き、`hybrid`はこれら二つの組み合わせです。実際のテストでは、`hybrid`が最も効果的であり、遅延も最も高く、300〜800ミリ秒の遅延が発生します。遅延に敏感なシーンでは、`local`をデフォルト値とし、`hybrid`はより複雑な問題に適用します。

グラフの保存方法の選択についてですが、light_ragではデフォルトでNetworkXが使用されています。グラフはメモリ内に保存され、再起動後はKVストレージから復元されます。1万件以下のエンティティでは問題ありませんが、10万件以上の場合はNeo4jに変更することをお勧めします。私たちの規模は1万件以下ですので、NetworkXで十分です。別のグラフデータベースを追加する必要はありません。

並行インデックスは競合する可能性があります。複数の文書が同時に `ainsert` を行うと、書き込みの衝突が発生します。light_rag 内部ではファイルロックを使用してこの問題を解決しています。データセット管理サービスでは、pond プールを使用して、同じナレッジベースの並行インデックス数を制御し、ロック競合を避けています。

また、それが既存のRAGとの関係についてです：light_ragは、既存のベクトル検索を代替するのではなく、選択可能な検索器として機能します。グラフの簡単なナレッジベースは不要であり、「純粋なベクトルモード」を設定すれば、この追加のインデックスコストは発生しません。

## どこで折り合いをつけるか

light_rag は選ぶ価値があります。なぜかというと、その位置が適切に選ばれているからです。伝統的なベクトルRAGと重いGraphRAGの間に位置しています。グラフの強化により、文書間の関連性が補われています。また、増量更新や軽量なストレージの仕組みにより、インデックス処理が負担になることはありません。数百から数千の文書を持つ企業のナレッジベースにおいて、その投資対効果は適切です。効果と遅延のバランスをどう取るかは、検索モードを切り替えることで、具体的なシーンに応じて選ぶことができます。

> カバー写真：[archer10 (Dennis) / Flickr](https://www.flickr.com/photos/22490717@N02/21543878609) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
