---
title: "Wire で依存性を注入し、Service と DAO をインターフェースで分離する"
slug: "post-21"
date: 2024-07-14T10:30:00+08:00
draft: false
image: /images/post-21-cover.jpg
tags: ["Wire", "依存性の注入", "レイヤードアーキテクチャ"]
categories: ["Go"]
description: "認証基盤などで Wire を使い、Service と DAO の依存関係を整理する。"
---

## 最初に破綻した main 関数

共通認証基盤や共通決済プラットフォームといったプロジェクトが始まった当初、メインファンクスには特に何も必要ありませんでした。まずDBを新しく作成し、次にDAOを新しく作成し、その後Serviceを新しく作成し、さらにControllerを新しく作成します。これらを段階的に進めていくだけでした。手動で初期化を行う方法は直感的で、十分でした。

悪いプロジェクトでは、コンポーネントのサイズが大きくなりすぎます。コンストラクタのパラメータがどんどん増えていき、依存関係が徐々にネットワークのように構成されていきます。基層コンポーネントを変更するには、構造チェーン全体を修正する必要があります。単体テストでDAOをモックするのも大変です。モックを構造チェーンに組み込むことはできません。

私が望んでいるのは実際には二つです：オブジェクトの作成と使用を分離すること；コンパイル時の型安全性を保つことです。実行時の反射やDIは受け入れません。依存関係が間違っている場合、起動するまで待たなければならないのは嫌です。Google Wireはちょうどこれら二つに合致しています。

## 依存関係をコードで宣言し、組み立ては Wire に任せる

階層構造は昔からのものです：HandlerからServiceへ、そしてDAOへと続きます。ルールは一つです：各階層は次の階層のインターフェースに依存し、具体的な実装には依存しません。DAOはインターフェースを定義し、実際の実装はGormDAOです。ServiceはDAOのインターフェースのみを認識し、テスト時には何にでも変更できます。

Wireの分業も簡単です。各種類の構造はProvider関数で宣言されます。依存関係の構築はInjectorに任され、コンパイル時にwire_gen.goが生成されます。実行時の反射は不要であり、依存関係が不足していたり間違っていたりしても、コンパイナが先に判断します。

プロバイダーについては、モジュールごとにまとめて ProviderSetとします。例えば、authモジュールのServiceやDAO、プロバイダーなどを一つのセットにまとめ、最上層にはwire.Buildを含む全てのコンポーネントを集約します。

## コンストラクターから直接インターフェースを返す

コンストラクタが特定の型を返す場合や、上位レベルの依存インターフェースを返す場合は、wire.Bindを使って明示的にバインドする必要があります。これは手順が増えることになります。私たちの方法では、コンストラクタが直接インターフェースの型を返すようにしています。そのため、Bindの使用はほとんど不要になります。

単体テストにおいても、Wireの参加は不要です。手書きのモックをコンストラクタに渡せばよいです：`NewUserService(&mockUserDAO{}, &mockSMS{})`。

```go
// dao/user_dao.go
type UserDAO interface {
    GetByID(ctx context.Context, id int64) (*User, error)
}

type userDAO struct {
    db *gorm.DB
}

func NewUserDAO(db *gorm.DB) UserDAO {
    return &userDAO{db: db}
}

// service/user_service.go
type UserService struct {
    userDAO dao.UserDAO
    sms     SMSProvider
}

func NewUserService(u dao.UserDAO, s SMSProvider) *UserService {
    return &UserService{userDAO: u, sms: s}
}

// wire.go
//go:build wireinject

func InitApp() *App {
    wire.Build(
        NewDB,
        dao.NewUserDAO,
        NewTencentSMSProvider,
        service.NewUserService,
        handler.NewUserHandler,
        NewApp,
    )
    return nil
}
```

## 三つの落とし穴

最初の問題は、依存関係のループです。ServiceAはServiceBに依存しており、ServiceBは間接的にServiceAに戻ります。Wireはこれを自動的に処理することができず、直接エラーが発生します。今、この状況を振り返ってみると、それはむしろ良いことかもしれません。これにより、私たちは階層化の概念を再考する必要があります。共有するロジックを独立した内部パッケージに移し、またはインターフェースを通じて同じ層内でコードを分離する必要があります。

二つ目は、インターフェースのバインドが実装を見つけられないという問題です。先に述べた「コンストラクタが直接インターフェースを返す」という方法は、この問題を回避するために使われています。

第三に、CI環境で実行されるwire_gen.goは必ずリポジトリにアップロードする必要があります。そうでなければ、ある日CI環境にwireコマンドがなくなってしまい、コンパイルが失敗してしまいます。私たちはMakefileに「make wire」というステップを追加しました。これにより、wire.goを手動で実行して生成することができます。

## 導入する価値はあるか

Wireを導入した後、依存関係は暗黙的なものから明示的なものに変わりました。構造は生成されたコードによって管理され、Serviceはインターフェースにのみ依存し、単体テストは簡単にmockでき、コンパイル時のチェックも、実行時のDIよりも安心です。Service/DAOの階層構造やProviderSetのモジュール化により、プロジェクトは数十個のコンポーネントに成長しましたが、main関数は依然としてシンプルでまとまっています。

このフレームワークを導入する価値があるかどうか、私の判断では、数十個のサービスを持つ中規模から大規模のプロジェクトでは、その効果は明らかです。一方、小規模なプロジェクトでは、手動で初期設定を行う方がむしろ効率的かもしれません。そのやり方は、後に私たちのチームのすべてのGoベースのバックエンドプロジェクトの標準的な方法になりました。

> カバー写真：[Unhindered by Talent / Flickr](https://www.flickr.com/photos/26406919@N00/461050192) · [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/)
