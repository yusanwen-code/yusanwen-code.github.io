---
title: "企業向け LLM 質問応答サービスの全体設計"
slug: "post-31"
date: 2024-12-18T10:30:00+08:00
draft: false
image: /images/post-31-cover.jpg
tags: ["LLM", "RAG", "アーキテクチャ設計"]
categories: ["AI"]
description: "ナレッジベースを使った質問応答サービスの各層と主要モジュール。"
---

## 各自で API キーを管理していた頃

2024年初、会社内のいくつかの事業部門が大規模なモデルを導入しようとしています。カスタマーサービスではインテリジェントな質問応答が必要であり、開発部門ではコード補助ツールが必要です。データチームでは自然言語によるデータ検索が求められています。各チームはオープンAIやローカルにデプロイされたモデルを利用していますが、結果としてキーの管理が混乱し、ヒント語やナレッジベースが再利用できず、認証や監査については言うまでもありません。

ですから、私たちは企業レベルのナレッジベースQAサービスを開発しました。上では統一されたAPIを提供し、下では異なるモデル供給者の違いを排除します。RAG検索の強化、複数回の対話、ツールの呼出し、ストリーム出力なども含まれています。

## 6層の役割分担

サービスはGo（Gin）を使用してゲートウェイ層を構築し、上から下にかけて6つの層に分かれています：

1. アクセス層：統一認証（共通認証基盤のJWTの再利用）、レート制限処理、SSEのストリーム出力；
2. セッション層：複数回の対話履歴の管理、トークンの予算制御、対話の要約；
3. 検索層：混合検索（BM25 + ベクトル）、light_rag 軽量検索、知識グラフの強化；
4. モデル層：統一されたLLM適応層であり、OpenAI、Azure、VLLM、HuggingFaceなどを統合し、複数のモデルをルーティングしたり、低レベルのモデルに切り替えることができます。
5. ツール層：MCPツールの呼び出し、関数呼び出し、外部APIの構成；
6. データ層：PostgreSQLはデータとメタデータを保存し、Milvus/Qdrantはベクトルデータを保存します。Redisはキャッシュやセッションの状態を管理します。文書の解析やベクトル化は、このサービスには含まれていません。これはデータセット管理サービスが担当します（eino + pond 高並行）。QAサービスは検索と生成のみを行い、役割は明確です。

## ゲートウェイの入口

ルートの登録とミドルウェアのチェーンは、次のようになります：

```go
func NewRouter(h *Handler, auth *AuthMiddleware) *gin.Engine {
    r := gin.New()
    r.Use(gin.Recovery(), zaplogger.GinLogger(), auth.Verify())

    v1 := r.Group("/api/v1")
    {
        v1.POST("/chat/completions", h.ChatCompletions)      // 类 OpenAI 接口
        v1.POST("/chat/stream", h.ChatStream)               // SSE 流式
        v1.GET("/conversations/:id", h.GetConversation)
        v1.POST("/conversations/:id/messages", h.SendMessage)
        v1.POST("/tools/call", h.CallTool)                  // MCP 工具
    }
    return r
}
```

## 対話処理の流れ

以下はその構造です（疑似コード、主要な流れを示しています）：

```go
func (h *Handler) ChatStream(c *gin.Context) {
    var req ChatRequest
    if err := c.ShouldBindJSON(&req); err != nil {
        respondError(c, 400, err)
        return
    }

    // 1. 加载历史 + 滑动窗口裁剪
    history, err := h.convSvc.LoadHistory(c, req.ConversationID, req.TokenBudget)
    if err != nil {
        respondError(c, 500, err)
        return
    }

    // 2. RAG 检索
    contexts, err := h.retriever.Retrieve(c, req.Query, req.KnowledgeBaseIDs,
        retriever.WithHybrid(true), retriever.WithTopK(5))
    if err != nil {
        // 检索降级：不阻断主流程，用纯对话兜底
        h.log.Warn("retrieve failed, fallback to chat-only", zap.Error(err))
    }

    // 3. 构造消息
    messages := h.promptBuilder.Build(req.Query, history, contexts, req.SystemPrompt)

    // 4. 选择模型 + 流式生成
    model := h.router.Route(req.Model, req.Priority)
    stream, err := h.llm.ChatCompletionStream(c, model, messages)
    if err != nil {
        respondError(c, 502, err)
        return
    }

    // 5. SSE 推流 + 异步落库
    c.Stream(func(w io.Writer) bool {
        chunk, ok := <-stream
        if !ok {
            go h.convSvc.SaveMessage(req.ConversationID, messages, accumulated)
            return false
        }
        accumulated += chunk.Content
        c.SSEvent("message.delta", chunk)
        return true
    })
}
```

## 四つのトレードオフ

SSEのエラー処理には問題があります：ヘッダーが送信された後、もはや標準のJSONエラー形式には戻れません。ですから、モデルの接続が成功したことを確認するために、まず同期処理を行い（最初のチャンクを取得するか、エラーが発生した場合）、その後でSSEストリームに切り替えます。生成中にエラーが発生した場合は、`event: error`イベントを使ってクライアントに通知し、クライアントがイベントに従って処理します。

検索機能はメインのプロセスを中断させることはできません。ベクトルライブラリが時々タイムアウトすることがありますが、それによって全体のQAプロセスが停止するのは避けなければなりません。検索機能では800msのタイムアウト設定があり、タイムアウトが発生した場合は純粋な対話モードに切り替えられ、レスポンスヘッダには`X-Retrieval-Mode: fallback`と記載されます。これにより、ユーザーには「この回答はナレッジベースに登録されていない」と提示できます。

対話の歴史はRedisに完全に保存されていません。長い対話は多くのメモリを消費します。最終的にはPostgreSQLの永続化とRedisのキャッシュを組み合わせた混合戦略を採用しています。ウィンドウの範囲を超える歴史データは、要約形式で圧縮されています。

モデルルーティングは、まずルールに基づき、その後でインテリジェントな処理を行います。簡単な問題には安価なモデルを、複雑な問題には強力なモデルを使用してルーティングします。ルーティング戦略は、初期段階ではルール（キーワード＋長さ）に基づき、その後は小さなモデルを加えて意図を分類します。

## 業務側のアプリを接続してみて {#后来}

振り返ってみると、このサービスの価値は、どれだけ多くのモデルを封じ込めたかではなく、認証、検索、コンテキスト、ツールの呼び出しといった共通の機能をプラットフォームに凝縮させたことにあります。これにより、ビジネスユーザーは自分のナレッジベースやヒント語にのみ注意する必要があります。統一接続後、キーの管理、コストの統計、監査ログなどが明確になり、新しいビジネスがLLMに接続する周期は週単位から日単位に短縮されました。

> カバー写真：[robert.claypool / Flickr](https://www.flickr.com/photos/35106989@N08/6780155266) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
