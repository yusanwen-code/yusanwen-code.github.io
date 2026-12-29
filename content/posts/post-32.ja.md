---
title: "複数ターンの対話履歴を管理する。スライディングウィンドウとトークン予算"
slug: "post-32"
date: 2025-01-02T10:30:00+08:00
draft: false
image: /images/post-32-cover.jpg
tags: ["対話", "コンテキスト", "Token"]
categories: ["AI"]
description: "トークン上限の範囲内で複数ターンの対話履歴を維持する。"
---

## 対話が長引くと HTTP 400 が返る

ナレッジベースのQ&Aサービスがオンラインになってから、複数回の対話が最も一般的な機能となりました。ユーザーが20〜30回以上対話するのはよくあることですが、各モデルにはコンテキストウィンドウの制限があります（例えば4K、32K、128Kなど）。適切な管理をしなければ、過去のメッセージがいずれトークンの上限を超えてしまい、直接400のエラーコードで返されることになります。また、最も古いメッセージを簡単に取り除くと、重要なコンテキストが失われ、モデルが「記憶を失う」ことになります。

私たちには、限られたトークン予算の中で重要な情報をできるだけ保持するためのメカニズムが必要です。また、異なるモデルに適応できるウィンドウサイズも必要です。

## 3層の対策

プランは優先順位に応じて三段階に分かれています。

第一層はスライドウィンドウです：最近のN回の会話を保持します（1回分＝1回のユーザー発言と1回のアシスタント発言）。デフォルトでは10回です。最も単純ですが、最も効果的な方法です。なぜなら、ほとんどの会話の重要な情報は、最近の数回の会話に集中しているからです。

第二層は Token ベースの予算管理です。ウィンドウ内のメッセージは、Token 数に基づいて計算されます（tiktoken または近似アルゴリズムを用いて）。予算を超える場合は、最も古いメッセージから捨てられ、合計数（システムのヒントや検索結果を含む）が制限内に戻るまで続けられます。

第三層は歴史の要約です。削除された初期の対話は直接捨てず、モデル生成の要約を非同期に小さくし、それをシステムメッセージとして注入し、主要な筋道を保持します。

また、一つ重要なルールがあります：システムが提示する言葉やRAGで検出された内容の優先度が最も高く、そのトークンは先に削除され、残りの予算は歴史的なメッセージに割り当てられます。

## トークンの数え方と履歴の切り詰め方

推定されたコードの長さは以下の通りです：

```go
type Message struct {
    Role    string `json:"role"`
    Content string `json:"content"`
    Tokens  int    `json:"-"`
}

type ContextWindow struct {
    MaxTokens    int
    SystemTokens int
    ReservedForRAG int
}

// EstimateTokens 粗略估算 Token 数（中文约 1.5 字/Token，英文约 4 字符/Token）
func EstimateTokens(text string) int {
    var cnCount, enCount int
    for _, r := range text {
        if unicode.Is(unicode.Han, r) {
            cnCount++
        } else {
            enCount++
        }
        return cnCount + int(math.Ceil(float64(enCount)/4.0)) + 2 // 每条消息额外开销
    }
}

// TrimMessages 滑动窗口裁剪，保证总 Token 不超过预算
func (cw *ContextWindow) TrimMessages(msgs []Message, ragContext string) []Message {
    budget := cw.MaxTokens - cw.SystemTokens - EstimateTokens(ragContext)
    if budget <= 0 {
        // RAG 内容过长，截断 RAG 而非历史（实际会在检索层限制）
        return msgs
    }

    // 从最新的消息往前累加，超预算就停止
    var result []Message
    used := 0
    for i := len(msgs) - 1; i >= 0; i-- {
        t := EstimateTokens(msgs[i].Content) + 4 // role 等开销
        if used+t > budget {
            break
        }
        used += t
        result = append([]Message{msgs[i]}, result...)
    }
    return result
}
```

## 外した部分を要約する

歴史の要約の非同期生成：

```go
func (s *ConversationService) SummarizeOldMessages(ctx context.Context, convID string, cutoff int) {
    oldMsgs, err := s.repo.GetMessagesBefore(ctx, convID, cutoff)
    if err != nil || len(oldMsgs) == 0 {
        return
    }

    prompt := fmt.Sprintf(`请将以下对话历史压缩为一段不超过200字的摘要，保留关键事实和用户偏好：

%s`, formatMessages(oldMsgs))

    // 用便宜模型生成摘要，异步执行不阻塞主流程
    resp, err := s.llm.ChatCompletion(ctx, "gpt-4o-mini", []Message{
        {Role: "system", Content: "你是一个对话摘要助手，输出简洁的摘要。"},
        {Role: "user", Content: prompt},
    })
    if err != nil {
        s.log.Warn("summarize failed", zap.Error(err))
        return
    }
    _ = s.repo.SaveSummary(ctx, convID, resp.Content)
}
```

## 組み立てる順序

最終的なメッセージを組み立てる際に、もし要約があれば、それを system メッセージの後に配置してください。

```go
func (b *PromptBuilder) Build(query string, history []Message, ragContexts []string, systemPrompt string, summary string) []Message {
    var msgs []Message
    msgs = append(msgs, Message{Role: "system", Content: systemPrompt})

    if summary != "" {
        msgs = append(msgs, Message{
            Role:    "system",
            Content: "以下是此前对话的摘要：" + summary,
        })
    }

    if len(ragContexts) > 0 {
        msgs = append(msgs, Message{
            Role:    "system",
            Content: "参考资料：\n" + strings.Join(ragContexts, "\n---\n"),
        })
    }

    msgs = append(msgs, history...)
    msgs = append(msgs, Message{Role: "user", Content: query})
    return msgs
}
```

## 実装の細部

トークンの推定精度とコストをバランスさせる必要があります。実際の運用では、tiktokenのGo版（例えば`tiktoken-go`）を使用することで、文字列の推定よりも精度が高くなりますが、性能にはコストがかかります。私たちの妥協点としては、高負荷の場合は近似アルゴリズムを使用し、実際にモデルに送信する前に再度正確なチェックを行い、限度を超えた場合には再び処理を行います。

要するに、摘要を単に追加するだけでは不十分です。摘要は毎回更新されるものではなく、過去のデータがカットされる時にのみ更新されます。もしユーザーが話題を変えると、古い摘要が誤解を招く可能性があります。私たちは摘要に時間のマークを付けました。一定の回数を超えると、モデルが自動的に判断して、引き続き参照するかどうかを決定します。

システムメッセージの配置には注意が必要です。一部のモデルはシステムメッセージの配置に敏感であり、OpenAIはシステムメッセージを最前列に配置することを推奨しています。要約もシステムメッセージとして表示し、システムの通知の後に配置することで、ユーザー/アシスタントの中に混ぜ込むよりも効果が高いことが実験で確認されています。

RAGの内容は、過去の予算を圧迫する可能性があります。検索で返されるチャンクの数は、対話に割り当てられるスペースを直接決定します。私たちは、topKの数を8から5に減らし、各チャンクの長さを500文字以下に制限しました。

## 長い対話でのトークン上限超過 {#后来}

まずスライディングウィンドウで直近のメッセージを選び、トークン数で履歴を切り詰める。外した部分で後から使いそうな情報は要約に残す。この予算管理を導入後、数十ターンの対話でもトークン上限超過による HTTP 400 は発生していない。

> カバー写真：[graymalkn / Flickr](https://www.flickr.com/photos/22244945@N00/3278868063) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
