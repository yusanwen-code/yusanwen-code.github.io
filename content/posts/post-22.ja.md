---
title: "Snowflake による分散 ID 生成と高並行処理でのデータ整合性"
slug: "post-22"
date: 2024-07-30T10:30:00+08:00
draft: false
image: /images/post-22-cover.jpg
tags: ["Snowflake", "分散システムID", "高並行処理"]
categories: ["分散システム"]
description: "認証基盤で Snowflake を使い、時計の巻き戻りに対処する。"
---

## 自動採番の主キーが限界に

共通認証基盤は、ユーザー、アプリケーション、チーム、認証記録といった各エンティティに一意のIDを割り当てる必要があります。初期段階では、MySQLの自動増番IDを直接使用していましたが、問題はすぐに明らかになりました。データベースを複数の分片に分割した後、自動増番IDが異なる分片間で衝突することがあります。業務側では、IDに時間情報を含めることを望んでおり、それによりデータの順序付けが可能になります。また、大量のデータの書き込み時には、自動増番ロックが重要な問題となります。

候補となる方法をいくつか調査しました：UUID、号段パターン（Leaf）、Snowflakeです。UUIDは無秩序であり、InnoDBのページ分割も深刻です。号段パターンはデータベースに依存しており、追加のセットを導入する必要があります。Snowflakeはローカルで生成され、傾向は増加しており、64ビットの整数として機能します。これは私たちのシナリオに最適です。

## 64ビットの分割と WorkerID の割り当て

クラシックな位の割り当て：1つの符号 + 41のミリ秒のタイムスタンプ + 10のWorkerID + 12のシリアル番号。単体システムでは、理論上、毎ミリ秒に4096のIDが生成可能です。

注意すべき点は、WorkerIDをどのように割り当てるかです。KubeSphere上で実行する場合、各PodはStatefulSetの番号によってWorkerIDを割り当てられます（0-1023）。さらに、コンフィギレーションセンターを通じて、異なるサービスに予め割り当てられた番号範囲を割り当てることで、異なるインスタンスが衝突することを防ぎます。しかし、それだけでは不安があるため、起動時にWorkerIDをPodのIPや起動時間と共にRedisに保存し、使用状況を確認する必要があります。

## 時計が戻ったら待つか、拒否するか

NTPの同期処理により、時間をミリ秒単位で遅らせることができます。直接生成されたデータは、重複するIDとなります。この点については、何の妥協もありません。私たちの戦略は二段階に分かれています：5ミリ秒以内のわずかな遅延はスピンダイエットで対応します。しかし、閾値を超える場合は、サービスを直接拒否し、警告を発します。汚れたデータを生み出すよりも、この処理を失敗させる方を選びます。

核心の NextID は次のようになります：

```go
const (
    epoch       int64 = 1704067200000 // 2024-01-01 00:00:00 UTC
    workerIDBits uint8 = 10
    seqBits      uint8 = 12
    maxWorkerID  int64 = -1 ^ (-1 << workerIDBits)
    maxSeq       int64 = -1 ^ (-1 << seqBits)
)

type Snowflake struct {
    mu        sync.Mutex
    lastStamp int64
    workerID  int64
    seq       int64
}

func NewSnowflake(workerID int64) (*Snowflake, error) {
    if workerID < 0 || workerID > maxWorkerID {
        return nil, fmt.Errorf("workerID %d out of range", workerID)
    }
    return &Snowflake{workerID: workerID}, nil
}

func (s *Snowflake) NextID() (int64, error) {
    s.mu.Lock()
    defer s.mu.Unlock()

    now := time.Now().UnixMilli()
    if now < s.lastStamp {
        offset := s.lastStamp - now
        if offset > 5 {
            return 0, fmt.Errorf("clock moved backwards %dms, refused", offset)
        }
        time.Sleep(time.Duration(offset) * time.Millisecond)
        now = time.Now().UnixMilli()
        if now < s.lastStamp {
            return 0, errors.New("clock still backwards after wait")
        }
    }

    if now == s.lastStamp {
        s.seq = (s.seq + 1) & maxSeq
        if s.seq == 0 {
            // 当前毫秒序列号耗尽，等到下一毫秒
            for now <= s.lastStamp {
                now = time.Now().UnixMilli()
            }
        }
    } else {
        s.seq = 0
    }

    s.lastStamp = now
    id := ((now - epoch) << (workerIDBits + seqBits)) |
        (s.workerID << seqBits) |
        s.seq
    return id, nil
}
```

ビジネス層は、Wireを通じてシングルモードのクラス `*Snowflake`にデータを注入します。DAOは、BeforeCreateのハookで主キーを設定します。

```go
func (u *User) BeforeCreate(tx *gorm.DB) error {
    if u.ID == 0 {
        id, err := sf.NextID()
        if err != nil {
            return err
        }
        u.ID = id
    }
    return nil
}
```

## 五つの落とし穴

WorkerIDは10桁で十分ですが、当初は複数のサービスを同じIDで管理していました。その結果、テスト中にサービス間でのWorkerIDの衝突が発生しました。その後、サービスプレフィックスによってIDを分割し、設定センターが一元的に管理するようにしました。

時計のリセットの閾値は大きすぎてはいけないし、直接パニックに陥ってもいけない。5ms以内に待機し、それを超えた場合はエラーを返し、上流側のシステムをフォールバックさせる必要がある。例えば、他のインスタンスに再試行するなどだ。

GORMのBeforeCreateメソッドは、一括でデータを作成する際に、各レコードごとに一度ずつ呼び出されます。Snowflakeのシングルモードのロック競合には注意が必要です。実際に、何万件ものデータを一括で書き込む場合、ロックの待ち時間が許容範囲内であることが確認されています。しかし、より大きな量のデータを一括で処理する場合は、シャーディングを考慮する必要があります。

41のタイムスタンプは約69年間使用可能です。エポックを2024年と選ぶのが適切です。システムが2090年以降に使用できるようになるには、再評価が必要です。

もう一つの規則があります：WorkerIDを設定ファイルに固定してはいけません。Podが再構築された後、古いWorkerIDを再利用したり、古いインスタンスがまだ存在している場合、問題が発生します。StatefulSet + サブスクリプトの使用は、現在私たちが最も信頼できる方法です。

## 本番で ID の重複を検査する {#后来}

スノーフラークの原理は複雑ではありません。問題は、実際に処理される際に発生するいくつかの点です：WorkerIDの割り当て、時計のリトライング、バッチ処理におけるロック競合などです。このシステムは共通認証基盤で半年以上稼働しており、数千もの機関の日常的な認証処理において、IDの重複は一切発生しておらず、傾向も乱れていません。自動増加型の主キーに比べて、データベースの分割やソート処理においては、かなり手間がかからないのです。

> カバー写真：[yellowcloud / Flickr](https://www.flickr.com/photos/63794141@N00/3197605452) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
