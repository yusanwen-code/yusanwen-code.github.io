---
title: "MCP の広がり。プロトコルからツール市場へ"
slug: "post-64"
date: 2026-05-17T10:30:00+08:00
draft: false
image: /images/post-64-cover.jpg
tags: ["MCP", "エコシステム", "ツール"]
categories: ["AI"]
description: "質問応答サービスでの MCP 活用を手がかりに、プロトコルの普及とツール市場の変化を考える。"
---

## Function Calling をハードコードした苦労

昨年、私たちはナレッジベースのQ&Aサービスにおいて、企業レベルのナレッジベースのQ&Aを行っていました。初期の段階では、ツールの呼び出しは「Function Calling」という仕組みで、Promptにハードコーディングされていました。各内部システム（チケット、レポート、ナレッジベースの検索）ごとに、アダプター層を変更し、再びプログラムを開発する必要がありました。ツールが増えると、モデルのコンテキスト内に数十個のJSON Schemaが入り乱れてしまい、トークンの無駄遣いが深刻でした。さらに、異なるLLMサプライヤーによるFunction Callingの形式には少し違いがあり、統一されたアダプター層の設計は非常に困難でした。

MCP（Model Context Protocol）が登場した後、私はそれを「ツール呼び出し界のUSB-C」と見なしました。クライアントとツールの間にはもはや一対一の結合がなく、標準化されたサーバーを通じてリソースやツール、プロンプトが提供されるようになりました。私たちはナレッジベースの質問応答サービスにおいて、内部の検索、チケットのクエリ、データのエクスポートをいくつかのMCPサーバーに分けて実行しています。モデルは必要に応じてそれらを発見し、呼び出します。

## 内部機能を MCP Server として公開する

MCPの核心は、3種類のプリミティブです：

- リソース：読み取り専用のデータです。これはファイルのURIのような形式です（例：`knowledge://dataset/123`）
- ツール：実行可能な関数で、モデルがいつ呼び出すべきかを決定します。
- プロンプト：事前に設定されたフレーズのテンプレート。ユーザーが自発的にトリガーするもの

私たちのアーキテクチャは以下の通りです：ナレッジベースのQ&AサービスはMCP Clientとして機能し、stdioまたはSSEを通じて複数のMCP Serverに接続されます。ツールの登録時には、スキーマをハードコーディングするのではなく、`list_tools`コマンドで取得されたデータを、各LLMのFunction Calling形式に変換します。このようにして、新しいツールを追加するということは、新しいサーバーをデプロイすることを意味します。メインのサービスには何も変更を加えません。

ナレッジベースクエスチョンサービスにおけるMCPクライアントの簡易化されたエンクロージュ：

```go
// 知识库问答服务中 MCP Client 的简化封装
type MCPClient struct {
    conn     *client.Client
    tools    []Tool
    toolMap  map[string]Tool
}

type Tool struct {
    Name        string
    Description string
    InputSchema map[string]any
    handler     func(ctx context.Context, args map[string]any) (string, error)
}

func (c *MCPClient) LoadTools(ctx context.Context) error {
    resp, err := c.conn.ListTools(ctx, &mcp.ListToolsRequest{})
    if err != nil {
        return err
    }
    c.tools = make([]Tool, 0, len(resp.Tools))
    c.toolMap = make(map[string]Tool, len(resp.Tools))
    for _, t := range resp.Tools {
        c.tools = append(c.tools, Tool{
            Name:        t.Name,
            Description: t.Description,
            InputSchema: t.InputSchema,
        })
        c.toolMap[t.Name] = c.tools[len(c.tools)-1]
    }
    return nil
}

// 调用时把 MCP 响应转成统一 LLM 适配层的 ToolMessage
func (c *MCPClient) CallTool(ctx context.Context, name string, args map[string]any) (string, error) {
    out, err := c.conn.CallTool(ctx, mcp.CallToolParams{
        Name:      name,
        Arguments: args,
    })
    if err != nil {
        return "", err
    }
    return out.Content[0].Text, nil
}
```

ツールリストが読み込まれた後、現在の対話シナリートに応じて再度カットアップを行います。知識クイズシナリートでは、検索や文献に関するツールのみを使用し、レポートシナリートではSQLクエリやエクスポートに関するツールを使用します。これにより、数十個のスキーマをすべてコンテキストに詰め込むことを防ぎます。

## 気づいた四つの点

まず、最も重要な点について言います。ツールの説明の質は、呼び出しの正確性を直接決定します。初期段階では、私たちが作成した説明は非常に不適切でした（「データのクエリ」といったもの）、モデルはしばしば間違ったツールを選んだり、パラメータを省略してしまいます。その後、各ツールについて「何をするか、いつ使用するか、パラメータの意味、返される内容」を明確に記述するようになり、説明の中に一つか二つの例を挙げるようになりました。その結果、正確性は明らかに向上しました。これは、実際にはPrompt Engineeringがツールレベルで拡張されたものです。

stdioとSSEの二つの方法を併用する必要があります。ローカル開発ではstdioを使用するのが便利ですが、オンラインで複数のインスタンスがある場合、stdioはクライアントプロセスに沿って起動されるため、隔離や拡張に苦労します。私たちの内部ツールでは、SSEを独立したサービスとして構築しています。第三者のツールやローカルスクリプトはstdioを使用します。どちらの方法もサポートする必要があります。

権限と監査は適切に管理される必要があります。MCPにより、ツールの接続が容易になりましたが、同時にモデルによって実行される操作が増えることになります。私たちは、書き込み操作を行うツール（工事の発行、データのエクスポートなど）に対して、二次的な確認と承認プロセスを強制しています。また、ナレッジベースのQAサービスでは、各ツール呼び出しのトレースID、入力パラメータ、結果を記録し、ELKおよびJaegerとの連携も実現しています。

エコシステムは形成されているが、まだ初期段階です。公式の組織やコミュニティには、ファイルシステム、データベース、Git、Slackなどのサーバーが存在しますが、その品質にはばらつきがあり、実際に使用する前にコードを一度確認する必要があります。私の判断では、今後「ツール市場」が登場するでしょう。企業内にはMCPレジストリがあり、各チームは自分の能力をそこに公開し、今日のnpmパッケージのように、その能力が発見され、再利用されることになるでしょう。

## 今後について

MCPは、また別のエージェントフレームワークではなく、モデルとツールを分離するためのプロトコルです。LLMプラットフォームを構築する人々にとって、このプロトコルにより、ツールの導入が「コードの変更とリリース」から「登録すればすぐに使える」ものへと変わります。長期的に見ると、これは企業内のツール資産市場として蓄積されるでしょう。

次に注目すべき問題：ツールの数が百以上になる場合、ルーティング、権限、バージョン管理はどのように行うか。

> カバー写真：[ell brown / Flickr](https://www.flickr.com/photos/39415781@N06/8654687733) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
