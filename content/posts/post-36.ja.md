---
title: "MCP で異なる提供元のツールを LLM から呼び出す"
slug: "post-36"
date: 2025-03-06T10:30:00+08:00
draft: false
image: /images/post-36-cover.jpg
tags: ["MCP", "ツール呼び出し", "LLM"]
categories: ["AI"]
description: "質問応答サービスに MCP を導入し、仕様の異なるツールを共通の手順で呼び出す。"
---

## ツールを追加するたびに改修

ナレッジベースのQ&Aサービスがオンラインになってから、様々なツールが利用されるようになりました。ナレッジベースの検索、注文の照会、データセットのエクスポート、学術文献の検索（OpenAlex）などです。各ツールは独自のHTTP APIであり、ツールの説明、入力パラメータ、エラー返信などはそれぞれ別々に記述されています。さらに厄介なことに、新しいツールが追加されるたびに、適応するコードを再構築する必要があり、Prompt内のツールリストもそれに合わせて変更する必要があります。ツールが多いほど、メンテナンスがより複雑になります。

2024年末に、Model Context Protocol（MCP）が普及し始めます。このプロトコルは、クライアントとサーバーの間の検出ツールや呼び出しツールのための標準的なJSON-RPCプロトコルを定義しており、「モデルをどのように検出し、どのように呼び出すか」ということを標準化しました。私たちは、ナレッジベースのQ&Aサービスのツール層をMCPクライアントに変換することを決定しました。内部ツールと第三者のツールは、MCPサーバーの形で接続され、ビジネス層は一つのインターフェースにのみ対応しています。

## Transport、Session、ツールアダプターの3層

1. Transport層：stdio（ローカルサブプロセス）とSSE（リモートサーバー）の2種類の伝送方式をサポートしており、様々なソースからのツールとの接続が可能です。
2. セッション層：MCPのinitialize、tools/list、tools/callを封鎖し、セッションの状態を維持し、タイムアウトや再試行を行います。
3. ツール適応層：MCPから返されるtool schemaを、統一されたLLM適応層内の`ToolDef`に変換し、その結果をモデルに再び渡します。

サービス内に`MCPRegistry`を維持し、起動時に設定に従って複数のサーバーを起動または接続します。各サーバーが持つツールをツール表に登録します。

## レジストリとセッション

設定構造とツールの定義は次のようになります：

```go
type MCPServerConfig struct {
    Name      string `json:"name" yaml:"name"`
    Transport string `json:"transport" yaml:"transport"` // stdio | sse
    Command   string `json:"command" yaml:"command"`     // stdio
    Args      []string `json:"args" yaml:"args"`
    URL       string `json:"url" yaml:"url"`             // sse
}

type ToolDef struct {
    Name        string
    Description string
    Parameters  map[string]any
    Server      string // 来自哪个 MCP server
}

type MCPRegistry struct {
    mu       sync.RWMutex
    sessions map[string]MCPSession
    tools    map[string]ToolDef // key: server.tool
}
```

初期化時に設定を一覧します：stdioタイプの場合は`exec.Command`を使用してプロセスを起動し、stdin/stdoutを通じてJSON-RPCメッセージを交換します。SSEタイプの場合は長期接続を開始します。ハンドシェイクが成功した後、`tools/list`を呼び出してツールのリストを取得し、キャッシュに保存します。

ツールの呼び出し時には、まずモデルから返される tool_calls からツール名を解析します（サーバー署名付き）。その後、該当するセッションにルーティングします。

```go
func (r *MCPRegistry) Call(ctx context.Context, server, tool string, args map[string]any) (string, error) {
    r.mu.RLock()
    sess, ok := r.sessions[server]
    r.mu.RUnlock()
    if !ok {
        return "", fmt.Errorf("mcp server %s not found", server)
    }
    req := map[string]any{
        "jsonrpc": "2.0",
        "id":      snowflake.NextID(),
        "method":  "tools/call",
        "params": map[string]any{
            "name":      tool,
            "arguments": args,
        },
    }
    return sess.Request(ctx, req)
}
```

ツールの定義は、統一されたLLM適応層内に`ToolDef`という一つのスライスとして存在します。その下で、OpenAI、Azure、またはVLLMであろうと関係ありません。ツールを選んだ後、モデルは二つのカテゴリーに分けられます：内蔵された関数はローカルな関数表を通じて処理され、MCPツールは`Registry.Call`を通じて処理され、結果は`role=tool`というメッセージとしてまとめられます。

## 四つの落とし穴

最初の問題は、stdio のサブプロセスがゾンビになってしまうことでした。初期段階では、サブプロセスにプロセスグループを設定していませんでした。主サーバーが再起動した後、古い MCPサーバープロセスがまだ残っており、時間が経つとサーバー上にたくさんの nodeやPythonのプロセスが溜まってしまいます。その後、`SysProcAttr{Setpgid: true}`を使って独立したプロセスグループを作成し、セッションを閉じる際にそのグループ全体にSIGTERMを送信することで問題を解決しました。

二つ目の問題は、ツールの説明の長さです。一部のMCPサーバーでは、文全体を説明にまとめて、Promptにトークンを直接追加することで、パフォーマンスが急激に向上しています。現在、登録段階では説明の長さを制限しており、内部サーバーがツールを記述する際にも、「一文で使い方と重要なフィールドを説明する」という形式を守ることが求められています。

第三に、ストリーム呼び出しとMCPの連携があります。主な対話はSSEのストリーム出力ですが、MCPのtools/callはリクエスト-レスポンスモデルであり、両者のリズムが合わないことがあります。私たちの方法としては、モデルがまず`tool_calls`の増量情報を出力し、それをまとめて完全な呼び出しとしてMCPサーバーにリクエストし、結果を得てから処理を続けます。フロントエンドでは、カスタムイベント`tool_call`や`tool_result`を通じて中間状態を表示し、ユーザーはモデルが何を呼び出しているかを確認できます。

最後に、セキュリティの境界についてです。MCPサーバーはファイルシステムやデータベースにアクセスできますが、リモートアドレスを簡単に信頼することはできません。私たちは、内網のSSEやstdioサーバーのみを許可しています。また、ツールのパラメータはスキーマチェックを行い、モデルがユーザーの入力を直接危険なコマンドに変換することを防ぎます。

## 接続後の変化

新しいツールは、コードの変更から、サーバー設定の追加に変わりました。ツールの再利用や独立した進化により、効率が大幅に向上しました。私たちのような、複数のモデルやツールが必要な企業向けのQAシーンにおいて、この抽象化されたシステムの投入効果は、現時点で非常に高いと言えます。

> カバー写真：[qubodup / Flickr](https://www.flickr.com/photos/21051491@N02/23636230004) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
