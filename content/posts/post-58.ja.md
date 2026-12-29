---
title: "Go ゲートウェイ、Python 合成エンジン、Next.js の3層構成"
slug: "post-58"
date: 2026-02-13T10:30:00+08:00
draft: false
image: /images/post-58-cover.jpg
tags: ["Go", "FastAPI", "Next.js"]
categories: ["アーキテクチャ"]
description: "Alchemy Furnace の3層構成を選んだ理由と各層の連携方法。"
---

## 一言語に統一すると両側に無理が出る

アルケミー・ファーネスのプロジェクトを立ち上げた時、私は非常に典型的な矛盾に直面しました。私はGo言語の専門家であり、後端のシステム（Gin、GORM、Wire、並行処理モデル）の開発は非常にスムーズでした。しかし、アルケミーの核心となる部分、つまりヒント文の変異演算子や、複数のサプライヤーを持つLLMの適応、そして将来的に必要になるエージェントのスケジューリングについては、Pythonのエコロジーが明らかに優れていました。フロントエンドでは、Next.jsを使ってインタラクティブ性の高いコンソールを作りたいと思っており、テンプレートを使いたくありませんでした。

同じ言語を使うのか？それとも、Goを使ってプロンプトの実験を行うか、あるいはエンジニアリングの安定性を犠牲にして、Pythonを使ってビジネスゲートウェアや並列処理を行うか。どちらも快適ではないので、最初から私は三段階のアプローチを決意しました：Goでゲートウェアを構築し、Pythonで合成エンジニアを実現し、Next.jsでフロントエンドを構築する。この記事では、それらをどのように切り替え、どのように連携させるか、そしてどのような問題に直面したかについて説明しています。

## 安定した部分は Go、変化の多い部分は Python

職責の分担には一つの原則があります：安定しており、強力な型を持ち、高い並行性が求められるものはGoに分けられます。一方、変動が大きく、AIに関する実験的な機能が強いものはPythonに分けられます。また、インタラクションやレンダリングの処理はNext.jsに任されます。

- ゲートウェイ：ユーザー認証、APIキーの管理、金丹/タスク/製品のCRUD操作、課金ポリシーの管理、リクエストの署名、SSEの進捗通知、Pythonエンジンの呼び出しやフォールバック処理。Gin + GORM + Wireを使用し、MySQLでデータの保存、Redisを使用してタスクキューとキャッシュを管理します。

- Python合成エンジン（furnace-engine）：クロスオーバー演算、多供給者LLM適応層、ヒント辞書のキャッシュ、系譜計算。FastAPI + httpxを使用し、非状態的で、水平拡張にはK8sと複製が必要です。

- Next.jsフロントエンド（コンソール）：金丹エディター、錬丹タスクウォーターリダイナビーガイダンス、分身対話サブスクリプト、血統グラフの可視化。App Router + SSEコンシューマゲートの進捗状況。

三段階の呼び出しチェーン：

```
Browser ──HTTP/SSE──> Go Gateway ──HTTP+签名──> Python Engine
                            │
                            └──> MySQL / Redis / S3
```

Pythonエンジンは、ブラウザに直接公開されておらず、また業務データベースとも直接接続していません。Pythonエンジンは、ゲートウェイによって署名されたタスクリクエストのみを受け取り、必要に応じてS3から大容量のオブジェクトを読み書きします。このようにして、セキュリティの境界は明確です：エンジンが停止しても、ユーザーのログインやデータのクエリは正常に行われ、ゲートウェイはフォールバックされた結果を返すことができます。

## ゲートウェイからエンジンへ。署名、タイムアウト、フォールバック

GoでPythonを利用する際、クライアントを設定しました。これにはタイムアウト機能や再試行機能、署名機能が含まれています。署名にはHMAC-SHA256を使用しており、これはエンジンが内部ネットワーク上の他のサービスによって誤操作されるのを防ぐためです。

```go
type FurnaceClient struct {
    cli        *http.Client
    baseURL    string
    signSecret string
}

func (c *FurnaceClient) Submit(ctx context.Context, job FurnaceJob) (*FurnaceAck, error) {
    body, _ := json.Marshal(job)
    req, _ := http.NewRequestWithContext(ctx, "POST",
        c.baseURL+"/v1/furnace/fuse", bytes.NewReader(body))
    req.Header.Set("Content-Type", "application/json")
    ts := strconv.FormatInt(time.Now().Unix(), 10)
    req.Header.Set("X-Furnace-Ts", ts)
    req.Header.Set("X-Furnace-Sign",
        c.sign(body, ts)) // HMAC-SHA256(secret, ts+body)

    resp, err := c.cli.Do(req)
    if err != nil {
        return nil, fmt.Errorf("furnace call: %w", err)
    }
    defer resp.Body.Close()
    if resp.StatusCode >= 500 {
        return nil, ErrFurnaceUnavailable // 网关层触发降级
    }
    var ack FurnaceAck
    json.NewDecoder(resp.Body).Decode(&ack)
    return &ack, nil
}
```

Python側では、軽量な依存関係のチェックサインが使用されています：

```python
from fastapi import Request, HTTPException
import hmac, hashlib, time

async def verify_signature(request: Request):
    secret = settings.FURNACE_SIGN_SECRET
    ts = request.headers.get("X-Furnace-Ts", "")
    sign = request.headers.get("X-Furnace-Sign", "")
    body = await request.body()
    expected = hmac.new(
        secret.encode(),
        (ts.encode() + body),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(expected, sign):
        raise HTTPException(status_code=401, detail="bad signature")
    if abs(time.time() - int(ts)) > 300:
        raise HTTPException(status_code=401, detail="stale timestamp")
```

フロントエンドの進捗バーはSSE方式で動作し、ゲートウェアはエンジンのステージイベントを統一された形式で送信します。

```ts
// Next.js 客户端
const evt = new EventSource(`/api/fusion/${jobId}/stream`);
evt.onmessage = (e) => {
  const { stage, message } = JSON.parse(e.data);
  setStages((s) => [...s, { stage, message }]);
  if (stage === "done" || stage === "failed") evt.close();
};
```

## 四つの選択

最初の選択は、同期か非同期かです。統合タスクではLLMを呼び出す必要があり、その時間は数秒から数十秒です。私はゲートウェアがエンジンを待たせることなく、エンジンから`job_id`を返信し、ゲートウェアがタスクテーブルにデータを書き込み、エンジンはコールバックとSSEを通じて進捗を報告します。利点は、ゲートウェアが長い接続によって負担を受けないことです。欠点は、タスクステータスマシンが追加されることです。中間ステージではRedisを使用し、最終ステージではMySQLにデータを保存します。ステータスの転送はGo側で行われ、Pythonはイベントを送るだけで、直接データベースを変更することはありません。

二つ目は、データの保存方法です。エンジンは非状態的である必要があり、スクロール更新や拡張/縮小が安全に実行できるようにするため、合成されたヒントのキャッシュはRedisに保存されます。実際のインスタンスはローカル状態を持ちません。その代わり、ネットワークの通信回数が一度増えることになりますが、LLMの呼び出しに比べれば、このコストは無視できるほどです。

第三に、CORSとCookieの問題がありました。Next.jsの開発時に、Goゲートウェアに直接接続するとクロスオーバーエラーが発生します。私はCORSを許可してブラウザが直接接続できるようにしなかったのです。代わりにNext.js内でRoute Handlerを使ってリバースプロキシを実装しました。これにより、同じドメイン内でのアクセスが可能になり、CookieやSSEも問題なく動作します。実際の運用では、KubeSphereのゲートウェアがルートマッピングを行っています。

第四に、gRPCを導入するかどうかを考えましたが、最終的には導入しませんでした。エンジンのインターフェースの変更が速く、フィールドの追加も頻繁に行われます。HTTP+JSONの場合、デバッグのコストが最も低く、pydanticによるチェックも十分です。インターフェースが安定し、QPSが実際に向上したら、内部で頻繁に呼び出される処理をgRPCに置き換えるのも遅くはありません。私はあるSaaS企業でfasthttpからgo-zeroへの移行を行ったことがあります。複雑なRPCを早急に導入することの代償は、私が実際に経験したことです。

## 3層の間で呼び出せる範囲 {#后来}

最後に、タスクの状態はGoやPythonで管理されていました。ビジネスリポジトリには直接接続せず、内部のリクエストは統一された署名を使用していました。Next.jsはゲートウェアとのみやり取りを行っていました。私がこれら3つの層を管理している際、Pythonのアプリケーションの調整も、ゲートウェアから直接行うだけで済んでいました。

> カバー写真：[Me in ME / Flickr](https://www.flickr.com/photos/12357841@N02/9736647550) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
