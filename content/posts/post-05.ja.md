---
title: "Redis と go-cache で多段キャッシュを構築し、DB の負荷を減らす"
slug: "post-05"
date: 2023-11-07T10:30:00+08:00
draft: false
image: /images/post-05-cover.jpg
tags: ["Redis", "go-cache", "多段キャッシュ"]
categories: ["キャッシュ"]
description: "go-cache と Redis を組み合わせ、キャッシュミスの集中を防ぎながら整合性を保つ。"
---

## MySQL への直接問い合わせが限界に

病院の辞書、科の一覧、医師のスケジュールなどの基本データは、多くの人が読み、変更される人は少ないですが、検索量は非常に多いです。最初はすべてのリクエストが直接MySQLに送られていましたが、ピーク時には接続数が上限に近づくことがありました。

最初にRedisを追加しましたが、効果は良かったです。しかし、Redisにはネットワークのオーバーパッカンもあり、ピーク時には自動的にCPU使用率も高くなります。そこで思いました：そうした頻度が低く、サイズも小さいホットスポットデータを、もう一層プロセス内に移動させることができるかどうか。そうすればRedisのステップを省くことができるのではないか？

そうして、go-cache（ローカルメモリキャッシュ）+ Redisという二段階のキャッシュ構造が生まれました。

## 読み込みと書き込みの経路を分ける

読み取りパスは、段階的に下層へと進んでいきます。まずローカルなgo-cacheを検索し、ヒットした場合は直接返信します。ヒットしない場合はRedisを検索し、ヒットした場合はローカルデータを復元します。Redisでもヒットしない場合にのみ、データベースを検索します。その結果、Redisとローカルデータの両方が復元されます。

書き込みパスを逆にする：まずデータベースを更新し、その後でRedisとローカルキャッシュを削除します。つまり、キャッシュを積極的に更新しないようにし、並行処理による不適切なデータの書き込みを防ぎます。

```go
import (
    "context"
    "encoding/json"
    "time"
    "github.com/coocood/freecache"
    "github.com/go-redis/redis/v8"
    "github.com/patrickmn/go-cache"
)

type MultiLevelCache struct {
    local  *cache.Cache
    redis  *redis.Client
    localTTL time.Duration
    redisTTL time.Duration
}

func NewMultiLevelCache(rdb *redis.Client) *MultiLevelCache {
    return &MultiLevelCache{
        local:    cache.New(5*time.Minute, 10*time.Minute),
        redis:    rdb,
        localTTL: 1 * time.Minute,
        redisTTL: 30 * time.Minute,
    }
}

func (m *MultiLevelCache) Get(ctx context.Context, key string, dst interface{}) (bool, error) {
    // L1: 本地缓存
    if v, ok := m.local.Get(key); ok {
        return true, json.Unmarshal(v.([]byte), dst)
    }
    // L2: Redis
    data, err := m.redis.Get(ctx, key).Bytes()
    if err == redis.Nil {
        return false, nil
    }
    if err != nil {
        return false, err
    }
    // 回填本地，TTL 设短一些，防止多实例数据不一致窗口太长
    m.local.Set(key, data, m.localTTL)
    return true, json.Unmarshal(data, dst)
}

func (m *MultiLevelCache) Set(ctx context.Context, key string, val interface{}) error {
    data, err := json.Marshal(val)
    if err != nil {
        return err
    }
    if err := m.redis.Set(ctx, key, data, m.redisTTL).Err(); err != nil {
        return err
    }
    m.local.Set(key, data, m.localTTL)
    return nil
}

func (m *MultiLevelCache) Del(ctx context.Context, key string) error {
    m.local.Delete(key)
    return m.redis.Del(ctx, key).Err()
}
```

特に言及すべき詳細があります。ローカルキャッシュのTTLは、わざとRedisのものよりもずっと短く設定しています。1分対30分です。ローカルキャッシュでは、他のインスタンスからのデータ更新の通知を受け取ることができません。Aインスタンスでデータが変更されても、Bインスタンスはそれに気づかない状態です。TTLが自然に切れるのを待つしかありません。TTLが短いほど、不適切なデータが保存される期間も短くなります。

## 四つの落とし穴

最初の問題は「キャッシュパングループング」です。実際には存在しない辞書キーが何度も検索され、キャッシュやデータベースにはそのキーが存在しないにもかかわらず、毎回データベースに直接アクセスしてしまいます。私はキャッシュ層の前にブロンズフィルターを追加しましたが、実際にはもっと簡単な方法もあります：キャッシュ内の空値を設定し、TTLを短く設定する、例えば30秒などです。

```go
// 数据库未查到时，缓存一个空标记
if errors.Is(err, gorm.ErrRecordNotFound) {
    m.redis.Set(ctx, key, []byte("__null__"), 30*time.Second)
    return false, nil
}
```

二つ目は、キャッシュのクラッシュです。特定のホットなキーが期限切れになる瞬間に、多数のリクエストが同時にデータベースに送信されます。singleflightは並行処理をまとめることができ、同じ時刻にただ一つのgoroutineがデータベースを検索し、他のgoroutineは結果が出るのを待ちます。

```go
var sf singleflight.Group

func (m *MultiLevelCache) GetWithLoad(ctx context.Context, key string,
    dst interface{}, loader func() (interface{}, error)) error {

    if found, _ := m.Get(ctx, key, dst); found {
        return nil
    }
    v, err, _ := sf.Do(key, func() (interface{}, error) {
        // double check，可能其他 goroutine 已经加载完
        if found, _ := m.Get(ctx, key, dst); found {
            return dst, nil
        }
        return loader()
    })
    if err != nil {
        return err
    }
    data, _ := json.Marshal(v)
    m.local.Set(key, data, m.localTTL)
    m.redis.Set(ctx, key, data, m.redisTTL)
    return json.Unmarshal(data, dst)
}
```

第三に、複数のインスタンス間の一貫性があります。ローカルキャッシュがAインスタンスで更新された場合、Bインスタンスでは古い値が保持されることがあります。この問題は最大1分間続きます。辞書データは受け入れられますが、残高や在庫などの強い一貫性が必要なデータについてはそうではありません。このようなデータはローカルキャッシュに保存すべきではなく、必ずRedisやデータベースに直接アクセスする必要があります。その後、キャッシュを一貫性の要求に応じて階層化しました：弱い一貫性の場合は多層キャッシュを使用し、強い一貫性の場合はRedisのみを使用し、さらに分散ロックも導入しました。

第四に、メモリの管理があります。go-cacheには容量の上限がなく、キー数が無限に増え続けるため、いずれOOMになるでしょう。最初はSetの際にキー数をチェックし、閾値を超えた場合はDeleteExpiredを使って自動的にキーを削除していました。その後はfreecacheに変更しました。freecacheには自動的な容量制限やLRUアルゴリズムが搭載されているため、管理が楽になります。

## ローカルに置くのに適したデータ {#后来}

多段階のキャッシュは、読み込みが多く、書き込みが少ない、そして一時的な不一致を許容できるデータにのみ適しています。このシステムでは、実際に決定されるのは、データを一貫性の要求に基づいて階層化し、その後で誰がローカルキャッシュに入るかを決定することです。階層化が確立された後、TTLの設定方法、空値の対策、singleflightの使用法などは、すべて手順通りに行われるべき作業です。

> カバー写真：[rob.wall / Flickr](https://www.flickr.com/photos/49503072941@N01/2262564867) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)
