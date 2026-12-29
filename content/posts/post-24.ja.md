---
title: "Go の Context 経由でトランザクションを DAO に伝える設計"
slug: "post-24"
date: 2024-08-30T10:30:00+08:00
draft: false
image: /images/post-24-cover.jpg
tags: ["トランザクション", "Context", "DAO"]
categories: ["Go"]
description: "Context で GORM のトランザクションを渡し、Service と DAO の結合を弱める。"
---

## tx を引数にしたら関数の定義が変わってしまった

共通認証基盤のService/DAOの階層構造において、複数のテーブルを一つの原子記述で処理するのは不可能です。アプリケーションを作成する際には、apps、app_credentials、audit_logsの両方を同時に書き込む必要があります。ユーザーの権限を設定する際には、user_rolesとrole_permissionsのスナップショットを作成する必要があります。どのテーブルも少なくとも一つは必要です。

最も直接的な書き方は、「Service層で`db.Transaction(func(tx *gorm.DB) error { ... })`と記述し、txをパラメータとしてDAOに渡すことです。これは可能ですが、DAOのメソッド署名には必ず`tx *gorm.DB`を含める必要があります。普通のクエリと混同すると見にくいです。ネストされた呼び出しが多いほど、コード全体にtxの透過的な使用が多くなります。私が望むのは、DAOの署名がシンプルであり、自分が「現在トランザクション内にいるかどうか」を把握できることです。

## トランザクションを Context に入れる

アプローチとしては、context.Contextがトランザクションのハンドラを適切に処理するようにする。Serviceがトランザクションを開始する際には、txをctxに格納し、DAOはctxからtxを取得する。取得できない場合は、デフォルトのdbを使用する。DAOの署名には`ctx context.Context`のみが必要であり、これは通常のRPCスタイルと一致している。

具体的には、2つの小さな部分に分けています。TxManagerはWithTx(ctx, fn)を提供します。内部的には`db.WithContext(ctx).Transaction`でトランザクションを開始し、txをctxに格納します。fnが成功した場合は実行を完了し、エラーやpanicが発生した場合はトランザクションをロールバックします。DAO側にはGetDB(ctx)という補助関数があり、トランザクションハンドラをctxから優先的に取得します。型の安全性を確保するために、コンテキストキーはカスタム型を使用し、文字列を使用しません。

例えば、アプリケーションの作成について言えば、`CreateApp` では `WithTx` を使ってトランザクションのハンドラをコンテキストに格納し、同じコンテキストをアプリケーションの作成、証明書の作成、監査記録の作成を行うDAOに渡します。これら3つの操作は一緒に実行され、エラーが発生した場合は一緒にロールバックされます。

```go
type ctxKey struct{}
var txKey = ctxKey{}

type TxManager struct {
    db *gorm.DB
}

func (m *TxManager) WithTx(ctx context.Context, fn func(ctx context.Context) error) error {
    return m.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
        txCtx := context.WithValue(ctx, txKey, tx)
        return fn(txCtx)
    })
}

// GetDB 从 ctx 提取事务句柄，没有事务则用默认 db
func GetDB(ctx context.Context, def *gorm.DB) *gorm.DB {
    if tx, ok := ctx.Value(txKey).(*gorm.DB); ok && tx != nil {
        return tx.WithContext(ctx)
    }
    return def.WithContext(ctx)
}
```

DAOの使用法：

```go
type AppDAO struct {
    db *gorm.DB
}

func (d *AppDAO) Create(ctx context.Context, app *App) error {
    return GetDB(ctx, d.db).Create(app).Error
}

func (d *AppDAO) CreateCredential(ctx context.Context, cred *AppCredential) error {
    return GetDB(ctx, d.db).Create(cred).Error
}
```

サービス構成：

```go
func (s *AppService) CreateApp(ctx context.Context, req CreateAppReq) (int64, error) {
    appID, _ := s.sf.NextID()
    err := s.txm.WithTx(ctx, func(ctx context.Context) error {
        if err := s.appDAO.Create(ctx, &App{ID: appID, Name: req.Name}); err != nil {
            return err
        }
        if err := s.appDAO.CreateCredential(ctx, &AppCredential{
            AppID: appID, AppSecret: hashSecret(req.Secret),
        }); err != nil {
            return err
        }
        return s.auditDAO.Log(ctx, "app.create", appID)
    })
    return appID, err
}
```

## トランザクション境界の外に潜む落とし穴

GORMのトランザクションコールバック内で発生したpanicは回復され、ロールバックが実行されます。しかし、回復処理は他のgoroutineには適用されません。fn内で実行されるgoroutineのpanicはロールバックを引き起こさず、また、そのgoroutineが持っているctxは元のtxを指しているため、その時点でトランザクションは既に実行済みであったり、ロールバックされている可能性があります。したがって、トランザクション内ではctxを非同期タスクに渡さないようにし、非同期処理ではcontext.Background()を使用して新しいcontextを生成します。

WithTxでの嵌套トランザクションは可能です。GORMはsavepointに基づいて嵌套トランザクションを実現しています。ただし、内層のロールバックはsavepointまでしか行われず、外層全体のロールバックには影響しません。内層のエラーがキャッシュされる場合でも、外層は正常に実行されます。エラーは正直に返されるだけです。

他にもいくつかの小さな点があります。*GORM.DBでは、構造体内で長期間にわたって同じステートメントを再利用するようなことは避けるべきです。GORMのセッション機能により、ステートメントの状態を再利用することができます。每次からctxから値を取得した後で、WithContext(ctx)を呼び出すのは安全です。

このモデルには代償もあります。トランザクションの境界は ctx内に隠されており、新人がコードを読んでも、どのDAO呼び出しがトランザクション内にあるかを把握できません。私たちはCode Reviewを通じてこの点を確認し、Serviceメソッドの注針にはトランザクションの境界を明記しています。

「コンテキストがリクエストの範囲外のデータを持ち込むべきかどうか」という古くからある議論についてですが、文脈ハンドラは確かにリクエストの範囲内にあり、またレイヤー間でのトランスパースも必要です。この場合、ctxを使用する方が、各メソッドの署名にtxを埋め込むよりも実用的です。私はctxの側に立っています。

## 改修後の DAO のシグネチャ {#后来}

コンテキストを通過してトランザクションを実行すると、DAO層はctxのみに依存する形で、シグネットが保たれます。ServiceはWithTxを使用してビジネスロジックをまとめることで、原子性が確保されます。GORMが備えるセーブポイントを利用したネストされたトランザクションと組み合わせることで、共通認証基盤内のほとんどの複数テーブルを扱う操作がこのパターンで実行され、手動でTXを通過させるよりも、可読性とテスト性が向上します。

> カバー写真：[Accounting book，Øyvind Holmstad / Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Accounting_book.jpg) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)（縮小・圧縮）
