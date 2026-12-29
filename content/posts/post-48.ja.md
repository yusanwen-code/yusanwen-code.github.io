---
title: "SSE で LLM の応答を一文字ずつ画面に表示する"
slug: "post-48"
date: 2025-09-09T10:30:00+08:00
categories: ["AI"]
tags: ["SSE", "ストリーミング", "LLM"]
description: "SSE を使い、LLM の出力をリアルタイムでフロントエンドへ送る。"
draft: false
image: /images/post-48-cover.jpg
---

## 読み込み表示を7秒も見ていられない

ナレッジベースのQ&Aサービスでは、最初のQ&Aインターフェースでは、完全な回答を一度に返信する仕様でした。複雑な問題に対するLLMの回答には7〜8秒以上かかり、ユーザーは待ち時間を経験することになります。さらに悪いことに、モデルが最後のステップでトークン数の上限を超えるためのエラーを報告した場合、ユーザーは無駄に待たされることになります。

その後、私はその質問応答のインターフェースをSSE（Server-Sent Events）のストリーム形式に変換しました。バックエンドでは、LLMのトークンを受け取りながら、それをフロントエンドに送信します。ユーザーが見るのはタイプライター効果で、最初の文字の遅延（TTFT）は7〜8秒から1秒以内に短縮されました。この記事では、その中間のエンジニアリングの詳細について説明しています。

## バックエンドが中継以外に担う役割

リンクの流れは以下の通りです：ブラウザ → Hertz/Ginのバックエンド → LLM供給者のストリームインターフェース。バックエンドでは、トランスパース処理以外にも、いくつかの処理が必要です：

1. 複数の供給業者が使用するSSE形式（OpenAIスタイルの`data: {...}\n\n`）を統一する。
2. 途中での中断に対するサポート：ユーザーが「停止」を選択した場合、バックエンドはLLMとの接続も切断できるようにする必要があります。
3. 流の中で、ビジネスイベントを織り交ぜる（検索にヒットしたドキュメント、ツールの呼び出し状況、最終的なトレースID）が、単なるトークンにとどまらない。
4. リダイレクトエージェントとゲートウェイのバッファ問題の処理：多くのリダイレクトエージェントはデフォルトで応答をバッファに保存してしまい、結果としてエラーが発生します。

## 書き込むたびに flush する

Ginの側では、SSEの核心はヘッダーの手動設定とそのリフローです：

```go
func (h *ChatHandler) Stream(c *gin.Context) {
    var req ChatRequest
    if err := c.ShouldBindJSON(&req); err != nil { c.JSON(400, err); return }

    c.Writer.Header().Set("Content-Type", "text/event-stream")
    c.Writer.Header().Set("Cache-Control", "no-cache")
    c.Writer.Header().Set("Connection", "keep-alive")
    c.Writer.Header().Set("X-Accel-Buffering", "no") // 关键：禁 Nginx 缓冲

    flusher, ok := c.Writer.(http.Flusher)
    if !ok { c.JSON(500, "stream unsupported"); return }

    // 把 ctx 传给下游，用户断开时会被 cancel
    ctx := c.Request.Context()

    // 先推一帧"检索中"事件，让前端有反馈
    writeEvent(c.Writer, "status", "检索相关文档...")
    flusher.Flush()

    stream, err := h.llm.ChatStream(ctx, req)
    if err != nil {
        writeEvent(c.Writer, "error", err.Error())
        return
    }
    defer stream.Close()

    for {
        chunk, err := stream.Recv()
        if err == io.EOF {
            writeEvent(c.Writer, "done", "")
            flusher.Flush()
            return
        }
        if err != nil {
            // ctx 被取消说明是用户主动断开，不算错误
            if ctx.Err() != nil { return }
            writeEvent(c.Writer, "error", err.Error())
            flusher.Flush()
            return
        }
        // 把 delta 推给前端
        writeEvent(c.Writer, "delta", chunk.Delta)
        flusher.Flush()
    }
}

func writeEvent(w io.Writer, event, data string) {
    fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, data)
}
```

LLMの流れを統一し、OpenAIと互換性のあるサプライヤーは`http`経由で直接アクセスできます。VLLMやOllamaもこのプロトコルと互換性があります。

```go
func (c *OpenAIClient) ChatStream(ctx context.Context, req ChatRequest) (Stream, error) {
    body, _ := json.Marshal(adaptRequest(req, true)) // stream=true
    httpReq, _ := http.NewRequestWithContext(ctx, "POST", c.baseURL+"/chat/completions", bytes.NewReader(body))
    httpReq.Header.Set("Authorization", "Bearer "+c.apiKey)
    httpReq.Header.Set("Content-Type", "application/json")
    httpReq.Header.Set("Accept", "text/event-stream")

    resp, err := c.http.Do(httpReq)
    if err != nil { return nil, err }
    return &openAIStream{reader: bufio.NewReader(resp.Body), body: resp.Body}, nil
}

func (s *openAIStream) Recv() (*Chunk, error) {
    for {
        line, err := s.reader.ReadBytes('\n')
        if err != nil { return nil, err }
        line = bytes.TrimSpace(line)
        if len(line) == 0 { continue }
        if !bytes.HasPrefix(line, []byte("data:")) { continue }
        payload := bytes.TrimSpace(line[5:])
        if bytes.Equal(payload, []byte("[DONE]")) { return nil, io.EOF }
        var chunk openAIChunk
        if err := json.Unmarshal(payload, &chunk); err != nil { continue }
        if len(chunk.Choices) == 0 { continue }
        return &Chunk{Delta: chunk.Choices[0].Delta.Content}, nil
    }
}
```

フロントエンドでは、標準の EventSource や fetch + ReadableStream を使用します。POST + ボディの場合は、EventSource は使用できません。その場合は fetch を使用します。

```js
const resp = await fetch('/api/chat/stream', {
  method: 'POST',
  headers: {'Content-Type': 'application/json'},
  body: JSON.stringify(req),
});
const reader = resp.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
while (true) {
  const {value, done} = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, {stream: true});
  const frames = buffer.split('\n\n');
  buffer = frames.pop();
  for (const frame of frames) {
    const event = /event: (.+)/.exec(frame)?.[1];
    const data  = /data: (.+)/.exec(frame)?.[1];
    if (event === 'delta') appendToken(data);
    else if (event === 'done') finish();
    else if (event === 'error') showError(data);
  }
}
```

## 五つの落とし穴

最も典型的な問題は、エージェントバッファリングです。NginxやAPIゲートウェア、CDNはデフォルトでレスポンスをキャッシュし、一定のサイズに達した後にのみ転送します。SSEの「リアルタイム」機能はそこで失われてしまいます。私たちはレスポンスに`X-Accel-Buffering: no`（Nginxがこのヘッダを認識する）を追加し、またKubeSphereのIngressのアノテーションでエージェントバッファリングを明示的に無効にすることで、文字通りの「リアルタイム」を実現しました。

二つ目はハートビートだ。LLM が考えている間、特にツールを呼んでいる間は数十秒もデータが流れず、途中のプロキシやロードバランサーに接続を切られることがある。そこで15秒ごとにコメントフレーム `": keepalive\n\n"` を送る。SSE ではコロンで始まる行はコメントなので、フロントエンドに表示せず接続を維持できる。

第三の問題は、ユーザーが自発的にキャンセルする場合です。ブラウザがページを閉じたり、停止ボタンをクリックすると、`ctx.Done()`がトリガーされますが、多くの人がこのキャンセル処理を downstreamのLLMリクエストに渡すことを忘れています。その結果、バックエンドは依然としてトークンを受け取っており、無駄にリソースが使われています。`http.NewRequestWithContext`を使って、ctxチェーン全体をスムーズに伝送し、ユーザーが切断されるとすぐにLLMとの接続も閉じられます。

四つ目はエラーからの復旧だ。途中でネットワークが切れても、既に表示した文字は取り消せない。私たちは最後の `done` フレームにメッセージ全体の ID を入れた。done が届く前に接続が切れた場合は画面に「出力が中断されました」と表示し、ユーザーが「再生成」を押せるようにする。黙って途中で切れるより親切だ。

第五点は、選択肢の選定です。gRPC streamingかSSEか。内部サービス間ではgRPC streamingを使用し、ブラウザに公開するインターフェースはSSEを選びます。SSEは純粋なHTTP、ブラウザのネイティブサポート、パートナーエージェントとの互換性が高く、WebSocketよりも遥かに軽量です。

## ストリーミング導入後 {#后来}

SSEは見た目には簡単に思えるかもしれません。ただ少し書き込み、少しフラッシュするだけです。しかし、実際に安定して機能するためには、エージェントのバッファリング、ハートビートの保活、キャンセル伝播、エラーフレーム、複数のプロバイダー形式の統一など、すべてが必要です。改造後、ユーザーの主観的体験の向上は、私たちが投じた労力よりもはるかに大きくなりました。ストリーミング処理も、その後すべてのLLMのインターフェースでデフォルトの出力形式となりました。

> カバー写真：[talaakso / Flickr](https://www.flickr.com/photos/23807585@N07/37797004762) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
